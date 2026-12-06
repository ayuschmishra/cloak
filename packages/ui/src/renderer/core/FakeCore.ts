import {
  type ActivityEntry,
  type BlockedAttempt,
  type CoreEvent,
  type CoreState,
  type Policy,
  type Profile,
  type RequestName,
  type RequestPayload,
  type ResetProgress,
  type ResetStatus,
  type ResponsePayload,
  type ScheduleRule,
  type HistoryEntry,
  type SessionSnapshot,
  type SessionState,
  type BreakStatus,
  type StopCodeKind,
  type StopCodeStatus,
  type FirstDayOfWeek,
  type SignInAutostart,
  type WeeklyStats,
  DEFAULT_BREAK_POLICY,
  DEFAULT_SIGN_IN_AUTOSTART,
  DEFAULT_LOCK,
  IPC_PROTOCOL_VERSION,
  aggregateRange,
  availableBreakMs,
  backoffForAttempt,
  decideBreak,
  earnedBreakMs,
  isFirstDayOfWeek,
  isFrozenWhileLocked,
  parseSignInAutostart,
  searchActivity,
  topTargets,
  validateSchedule,
  validateSignInAutostart,
  validateStopCode,
  weekStartOf,
} from '@cloak/shared';
import type { CoreClient } from './CoreClient.js';

/**
 * An in-memory stand-in for the real service.
 *
 * It exists for two reasons. During development it lets the whole interface be
 * built and looked at before the Windows service exists. In tests it is the
 * fixture: because it enforces the same refusals the real core does — notably
 * `E_SESSION_FROZEN` on every weakening request while locked — a UI test that
 * passes against it is testing real behaviour, not a permissive mock.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;

/*
 * The reset's two numbers, written out rather than imported.
 *
 * `RESET_DURATION_MS` and `OFFLINE_CAP_MS` live in `@cloak/core`, which the
 * renderer deliberately does not depend on — enforcement code has no business in
 * a window. Copying two constants is the smaller evil, and a copy that drifts is
 * caught: `reset-completes.test.ts` asserts the fake counts down from the same
 * 48 hours the service does.
 */
const RESET_DURATION_MS = 48 * HOUR;
const RESET_OFFLINE_CAP_MS = 24 * HOUR;

function makePolicy(over: Partial<Policy> = {}): Policy {
  return {
    lockdown: 'strict',
    websites: {
      allow: ['github.com', 'arxiv.org', 'docs.google.com'],
      deny: [],
      allowCategories: ['documentation', 'academic'],
      denyCategories: [],
      allowDependencies: true,
      allowLoopback: true,
      allowPrivateNetwork: true,
      defaultAction: 'block',
      urlRules: [],
    },
    apps: {
      allow: ['code.exe', 'chrome.exe', 'windowsterminal.exe', 'obsidian.exe'],
      deny: [],
      defaultAction: 'block',
      terminateOnLaunch: true,
      blockAction: 'force-close',
      windowTitles: [],
      allowedBrowsers: [],
    },
    youtube: {
      enabled: true,
      allowedChannels: ['@3blue1brown', '@mitocw', '@statquest'],
      allowedVideos: [],
      allowedPlaylists: ['PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab'],
      surfaces: {
        shorts: false,
        homeFeed: false,
        recommendations: false,
        trending: false,
        comments: false,
        search: true,
        subscriptions: false,
        liveChat: false,
      },
      blockIfUnfiltered: true,
    },
    // No `emergency` block: since phase 8.4 the way out is not a policy setting.
    // A profile could once make its own exit slower, longer-held or
    // password-protected, which is precisely the configurability design rule R9
    // forbids — so the fake has nothing to fake here. `lock` (phase 10) is a
    // different thing: it governs the everyday stop code, never the reset, so
    // it is back to being an ordinary per-policy choice.
    breaks: DEFAULT_BREAK_POLICY,
    lock: DEFAULT_LOCK,
    ...over,
  };
}

/** Mirrors the core's break bookkeeping closely enough to refuse the same things. */
interface FakeBreaks {
  usedMs: number;
  breaksTaken: number;
  lastEndedAtWorkedMs: number;
  active: { plannedMs: number; takenMs: number; startedAtWallClock: number } | null;
}

const NOW = Date.UTC(2026, 8, 6, 9, 14, 0);

const PROFILES: Profile[] = [
  {
    id: 'builtin-study',
    name: 'Study',
    icon: 'graduation',
    accent: 'green',
    description: 'Coursework, papers and approved lectures. Everything else is closed.',
    policy: makePolicy(),
    createdAtWallClock: NOW - 30 * 24 * HOUR,
    updatedAtWallClock: NOW - 2 * 24 * HOUR,
    builtIn: true,
  },
  {
    id: 'builtin-deep-work',
    name: 'Deep Work',
    icon: 'brain',
    accent: 'violet',
    description:
      'Maximum lockdown, no exceptions. For work that needs no internet at all.',
    policy: makePolicy({
      lockdown: 'maximum',
      websites: {
        allow: [],
        deny: [],
        allowCategories: ['documentation'],
        denyCategories: [],
        allowDependencies: true,
        allowLoopback: true,
        allowPrivateNetwork: true,
        defaultAction: 'block',
        urlRules: [],
      },
    }),
    createdAtWallClock: NOW - 30 * 24 * HOUR,
    updatedAtWallClock: NOW - 9 * 24 * HOUR,
    builtIn: true,
  },
  {
    id: 'builtin-coding',
    name: 'Coding',
    icon: 'terminal',
    accent: 'blue',
    description: 'Repos, docs, package registries and your editor. No feeds.',
    policy: makePolicy({
      youtube: { ...makePolicy().youtube, enabled: false },
    }),
    createdAtWallClock: NOW - 30 * 24 * HOUR,
    updatedAtWallClock: NOW - 4 * HOUR,
    builtIn: true,
  },
  {
    id: 'builtin-light',
    name: 'Light Focus',
    icon: 'sliders',
    accent: 'amber',
    description:
      'A gentle denylist. Blocks the obvious distractions, leaves the rest alone.',
    policy: makePolicy({
      lockdown: 'light',
      websites: {
        allow: [],
        deny: [],
        allowCategories: [],
        denyCategories: ['social-media', 'video', 'gaming', 'shopping'],
        allowDependencies: true,
        allowLoopback: true,
        allowPrivateNetwork: true,
        defaultAction: 'allow',
        urlRules: [],
      },
    }),
    createdAtWallClock: NOW - 30 * 24 * HOUR,
    updatedAtWallClock: NOW - 11 * 24 * HOUR,
    builtIn: true,
  },
];

function snapshot(
  profile: Profile,
  durationMs: number,
  startedAt: number,
): SessionSnapshot {
  return {
    id: 'sess-1842',
    profileId: profile.id,
    profileName: profile.name,
    origin: { kind: 'instant', durationMs },
    createdAtWallClock: startedAt,
    startedAtWallClock: startedAt,
    plannedEndWallClock: startedAt + durationMs,
    durationMs,
    policy: profile.policy,
    policyHash: 'b7f3a1c9e2d4'.repeat(5).slice(0, 64),
    frozen: true,
  };
}

/**
 * Realistic block traffic: a handful of targets, hit repeatedly, at the times of
 * day people actually reach for them. Uniform counts would make every bar in
 * "Most blocked" full width and hide whether the chart works.
 */
const BLOCKED: BlockedAttempt[] = (
  [
    // Minutes ago, all inside the two sessions that ran this morning.
    ['reddit.com', 'website', [4, 9, 22, 31, 38, 44, 51, 58]],
    ['youtube.com/shorts', 'youtube', [7, 19, 33, 47, 61]],
    ['instagram.com', 'website', [13, 27, 41, 55]],
    ['discord.exe', 'application', [11, 36, 63]],
    ['x.com', 'website', [16, 49]],
    ['news.ycombinator.com', 'website', [24, 57]],
    ['steam.exe', 'application', [42]],
    ['youtube.com/feed/trending', 'youtube', [29]],
  ] as const
)
  .flatMap(([target, kind, minutesAgo]) =>
    minutesAgo.map((m) => ({
      atWallClock: NOW - m * MIN,
      kind: kind,
      target,
      decision: {
        verdict: 'block' as const,
        reason: 'default-block' as const,
        rule: null,
      },
    })),
  )
  .sort((a, b) => b.atWallClock - a.atWallClock);

/*
 * The fake's session history — and every statistic is computed from it.
 *
 * This week (the week containing `NOW`, a Sunday) is built to add up to exactly
 * the figures the dashboard has always shown: 21h 40m over 14 sessions, 11 run
 * to the end and 3 ended early, 127 blocked attempts, and per day 4h10 · 3h25 ·
 * 5h · 2h15 · 4h30 · 1h10 · 1h10. Before batch 4 those were typed in by hand —
 * the days summed to 21h 50m against a 21h 40m total — and the history rows
 * said something else again, so a date range in the preview
 * would have disagreed with the dashboard about the same week. Now the weekly
 * totals, every range and the history list are three views of one list, the
 * way they are in the real service.
 *
 * Both early-exit outcomes appear on purpose. `cancelled` is what a session
 * ended by the 48-hour reset is journalled as, and `emergency-unlocked` is what
 * the retired unlock wrote. The second is not dead data to be cleaned up: an
 * install that has been running since before phase 8.4 has rows exactly like
 * it, and the history screen has to render them for as long as the user keeps
 * their journal.
 *
 * Sessions start a set number of hours before `NOW`'s time of day on their
 * day, which keeps each on its intended local date anywhere from UTC to UTC+14.
 */
type FakeRow = readonly [
  profileName: string,
  outcome: HistoryEntry['outcome'],
  focusedMs: number,
  daysAgo: number,
  hoursBeforeNowOfDay: number,
  blockedAttempts: number,
];

const THIS_WEEK: readonly FakeRow[] = [
  // Monday — 4h10
  ['Study', 'completed', 2 * HOUR, 6, 8, 9],
  ['Coding', 'completed', 2 * HOUR + 10 * MIN, 6, 5, 12],
  // Tuesday — 3h25
  ['Deep Work', 'completed', 2 * HOUR, 5, 8, 6],
  ['Study', 'completed', 85 * MIN, 5, 5, 8],
  // Wednesday — 5h
  ['Coding', 'completed', 3 * HOUR, 4, 8, 31],
  ['Study', 'emergency-unlocked', 25 * MIN, 4, 4.5, 2],
  ['Study', 'completed', 95 * MIN, 4, 3, 7],
  // Thursday — 2h15
  ['Study', 'completed', 45 * MIN, 3, 8, 5],
  ['Coding', 'completed', 90 * MIN, 3, 5, 10],
  // Friday — 4h30
  ['Deep Work', 'cancelled', 47 * MIN, 2, 8, 8],
  ['Coding', 'completed', 3 * HOUR + 43 * MIN, 2, 6, 14],
  // Saturday — 1h10
  ['Study', 'completed', 50 * MIN, 1, 8, 4],
  ['Light Focus', 'stopped', 20 * MIN, 1, 5, 3],
  // Sunday, today — 1h10
  ['Study', 'completed', 70 * MIN, 0, 8, 8],
];

/** Five earlier weeks, so "last week", "this month" and "last 30 days" have something to show. */
const EARLIER: readonly FakeRow[] = Array.from({ length: 35 }, (_, i) => i + 7).flatMap(
  (daysAgo): FakeRow[] => {
    const weekday = (7 - (daysAgo % 7)) % 7; // 0 = Sunday, as NOW is a Sunday
    if (weekday === 0 || weekday === 6) {
      return daysAgo % 3 === 0
        ? [['Light Focus', 'completed', 40 * MIN, daysAgo, 6, 2]]
        : [];
    }
    const profiles = ['Study', 'Coding', 'Deep Work'] as const;
    const first = profiles[daysAgo % 3] ?? 'Study';
    const second = profiles[(daysAgo + 1) % 3] ?? 'Coding';
    return [
      [first, 'completed', (60 + ((daysAgo * 17) % 90)) * MIN, daysAgo, 8, daysAgo % 9],
      [
        second,
        daysAgo % 5 === 0 ? 'stopped' : 'completed',
        (45 + ((daysAgo * 11) % 75)) * MIN,
        daysAgo,
        4,
        (daysAgo * 3) % 11,
      ],
    ];
  },
);

const HISTORY: HistoryEntry[] = [...THIS_WEEK, ...EARLIER]
  .map(([profileName, outcome, focusedMs, daysAgo, hoursBefore, blockedAttempts], i) => {
    const startedAt = NOW - daysAgo * 24 * HOUR - hoursBefore * HOUR;
    return {
      sessionId: `sess-${String(1841 - i)}`,
      profileName,
      outcome,
      startedAtWallClock: startedAt,
      endedAtWallClock: startedAt + focusedMs,
      focusedMs,
      plannedMs: focusedMs,
      blockedAttempts,
    } satisfies HistoryEntry;
  })
  .sort((a, b) => b.endedAtWallClock - a.endedAtWallClock);

/**
 * Where the time inside those sessions went, for the website and app cards —
 * a few dwells per session, on targets someone studying or coding would visit.
 */
const ACTIVITY_SITES = [
  'github.com',
  'docs.python.org',
  'stackoverflow.com',
  'arxiv.org',
  'developer.mozilla.org',
  'youtube.com',
  'docs.google.com',
  'en.wikipedia.org',
] as const;
const ACTIVITY_APPS = [
  'code.exe',
  'chrome.exe',
  'windowsterminal.exe',
  'obsidian.exe',
  'notepad.exe',
] as const;

const ACTIVITY: ActivityEntry[] = HISTORY.flatMap((h, i) => {
  const out: ActivityEntry[] = [];
  let at = h.startedAtWallClock;
  const share = Math.floor(h.focusedMs / 6);
  for (let k = 0; k < 3; k++) {
    const site = ACTIVITY_SITES[(i + k * 3) % ACTIVITY_SITES.length] ?? 'github.com';
    const ms = Math.floor(share * (1.4 - k * 0.3));
    out.push({
      kind: 'site',
      sessionId: h.sessionId,
      target: site,
      startedAtWallClock: at,
      endedAtWallClock: at + ms,
      incognito: false,
    });
    at += ms;
    const app = ACTIVITY_APPS[(i + k) % ACTIVITY_APPS.length] ?? 'code.exe';
    out.push({
      kind: 'app',
      sessionId: h.sessionId,
      target: app,
      startedAtWallClock: at,
      endedAtWallClock: at + share,
      incognito: false,
    });
    at += share;
  }
  return out;
});

/** The week containing `now`, shaped as `stats.weekly` answers — from the same rows. */
function weekOf(now: number, firstDay: FirstDayOfWeek): WeeklyStats {
  const start = weekStartOf(now, firstDay);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const r = aggregateRange(HISTORY, start, end.getTime());
  return {
    focusedMs: r.focusedMs,
    sessions: r.sessions,
    completed: r.completed,
    endedEarly: r.endedEarly,
    emergencyUnlocks: r.emergencyUnlocks,
    blockedAttempts: r.blockedAttempts,
    byDay: r.byDay.map((d) => d.focusedMs),
  };
}

const SCHEDULES: ScheduleRule[] = [
  {
    id: 'sch-1',
    enabled: true,
    profileId: 'builtin-study',
    daysOfWeek: [1, 2, 3, 4, 5],
    startMinuteOfDay: 9 * 60,
    endMinuteOfDay: 12 * 60,
    date: null,
    label: 'Morning study block',
  },
  {
    id: 'sch-2',
    enabled: true,
    profileId: 'builtin-coding',
    daysOfWeek: [6, 0],
    startMinuteOfDay: 14 * 60,
    endMinuteOfDay: 18 * 60,
    date: null,
    label: 'Weekend project time',
  },
  {
    id: 'sch-3',
    enabled: false,
    profileId: 'builtin-deep-work',
    daysOfWeek: [2, 4],
    startMinuteOfDay: 20 * 60,
    endMinuteOfDay: 22 * 60,
    date: null,
    label: 'Evening deep work',
  },
];

export interface FakeCoreOptions {
  /** Start already locked, so the active-session interface can be worked on. */
  readonly startLocked?: boolean;
  /** Drive the countdown from a real timer. Off in tests. */
  readonly live?: boolean;
  /**
   * Come up in `failed`, as the service does after an unreadable state file.
   *
   * The interface had no way to reach this state, which is why it had no screen
   * for it for three phases.
   */
  readonly startFailed?: boolean;
  /** Make `session.recover` reject, to exercise the manual-steps path. */
  readonly recoveryFails?: string;
  /**
   * Reject every request, as an unreachable service does.
   *
   * The interface spent seven phases unable to reach this state, because there
   * was no service to be unreachable from — every build ran against this fake.
   */
  readonly unreachable?: string;
  /**
   * Start with a stop code already set, as a real install has after the first
   * time. `null` is a fresh install that has never had one — the state the
   * "set a stop code first" screen exists for.
   */
  readonly stopCode?: string | null;
  /**
   * Start with a reset countdown already part-way through.
   *
   * Given in milliseconds already credited: `RESET_DURATION_MS` is a countdown
   * that has finished. Sitting through 48 hours is not a thing a test can do, and
   * a fake that could only ever show a full countdown would leave the two screens
   * that matter — nearly done, and done — reachable by nobody.
   */
  readonly resetCreditedMs?: number;
}

export class FakeCore implements CoreClient {
  #sessionState: SessionState = 'idle';
  #snapshot: SessionSnapshot | null = null;
  #elapsedMs = 0;
  #blockedAttempts = 0;
  #breaks: FakeBreaks = {
    usedMs: 0,
    breaksTaken: 0,
    lastEndedAtWorkedMs: 0,
    active: null,
  };
  #protectionDetail: string | null = null;
  #recoveryFails: string | null = null;
  #unreachable: string | null = null;
  #stopCode: { code: string; kind: StopCodeKind; setAt: number } | null = null;
  #failedStopAttempts = 0;
  #stopLockoutMs = 0;
  /**
   * The reset countdown, or null when none is running.
   *
   * Deliberately not part of the session: it outlives one, survives there never
   * having been one, and is the reason `CoreState.reset` is present in every
   * state rather than only while locked.
   */
  #reset: { startedWall: number; creditedMs: number; offlineCreditedMs: number } | null =
    null;
  /** Test/dev helper: pretend the browser extension has been switched off. */
  #filterRunning = true;
  #profiles = [...PROFILES];
  #schedules = [...SCHEDULES];
  #activity: ActivityEntry[] = [...ACTIVITY];
  #autostart: SignInAutostart = DEFAULT_SIGN_IN_AUTOSTART;
  #timer: ReturnType<typeof setInterval> | null = null;
  readonly #listeners = new Set<(e: CoreEvent) => void>();

  readonly connected = true;

  constructor(options: FakeCoreOptions = {}) {
    if (options.startLocked === true) {
      // Started 70 minutes ago on a two-hour session: a little under half left.
      // A demo sitting at 88% remaining looks like a full ring that never moves,
      // which tells you nothing about which way it is going.
      this.#snapshot = snapshot(this.#profiles[0]!, 2 * HOUR, NOW - 70 * MIN);
      this.#sessionState = 'locked';
      this.#elapsedMs = 70 * MIN;
      this.#blockedAttempts = BLOCKED.length;
    }
    if (options.startFailed === true) {
      this.#sessionState = 'failed';
      this.#protectionDetail =
        'hosts: could not write C:\\Windows\\System32\\drivers\\etc\\hosts (EPERM)';
    }
    this.#recoveryFails = options.recoveryFails ?? null;
    this.#unreachable = options.unreachable ?? null;
    // Set by default: a code persists once set, so "already has one" is the
    // ordinary state and the one most tests should be exercising.
    const code = options.stopCode === undefined ? '2468' : options.stopCode;
    if (code !== null) {
      this.#stopCode = { code, kind: 'pin', setAt: NOW - 7 * 24 * HOUR };
    }
    if (options.resetCreditedMs !== undefined) {
      const credited = Math.max(0, Math.min(options.resetCreditedMs, RESET_DURATION_MS));
      this.#reset = {
        startedWall: NOW - credited,
        creditedMs: credited,
        // Half of it off-computer, so the two offline lines on the countdown
        // screen have something to say. A fake that always credits everything
        // online never renders the sentence people will actually query.
        offlineCreditedMs: Math.min(Math.floor(credited / 2), RESET_OFFLINE_CAP_MS),
      };
    }
    if (options.live === true) this.#startTicking();
  }

  dispose(): void {
    if (this.#timer !== null) clearInterval(this.#timer);
    this.#timer = null;
    this.#listeners.clear();
  }

  subscribe(listener: (e: CoreEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Elapsed time with break credit removed — the same subtraction the core makes. */
  get #workedMs(): number {
    return Math.max(0, this.#elapsedMs - this.#creditedMs);
  }

  get #creditedMs(): number {
    return this.#breaks.usedMs + (this.#breaks.active?.takenMs ?? 0);
  }

  #breakStatus(): BreakStatus {
    const policy = this.#snapshot?.policy.breaks ?? DEFAULT_BREAK_POLICY;
    const active = this.#breaks.active;
    if (this.#snapshot === null) {
      return {
        enabled: false,
        active: false,
        plannedMs: 0,
        remainingMs: 0,
        startedAtWallClock: null,
        usedMs: 0,
        earnedMs: 0,
        availableMs: 0,
        breaksTaken: 0,
        sinceLastBreakMs: 0,
        workedMs: 0,
        blockedReason: null,
        pendingGate: null,
      };
    }
    const workedMs = this.#workedMs;
    const usedMs = this.#creditedMs;
    const sinceLastBreakMs =
      this.#breaks.breaksTaken === 0
        ? workedMs
        : Math.max(0, workedMs - this.#breaks.lastEndedAtWorkedMs);
    const decision = decideBreak(
      policy,
      {
        active: active !== null,
        workedMs,
        usedMs,
        sinceLastBreakMs,
        breaksTaken: this.#breaks.breaksTaken,
        // The fake only ever exercises the `'accrual'` type, so there is
        // nothing an allowance/reward window would need to read here.
        usageLog: [],
      },
      policy.minBreakMs,
    );
    return {
      enabled: policy.enabled,
      active: active !== null,
      plannedMs: active?.plannedMs ?? 0,
      remainingMs: active === null ? 0 : Math.max(0, active.plannedMs - active.takenMs),
      startedAtWallClock: active?.startedAtWallClock ?? null,
      usedMs,
      earnedMs: earnedBreakMs(policy, workedMs),
      availableMs: availableBreakMs(policy, {
        workedMs,
        usedMs,
        sinceLastBreakMs,
        breaksTaken: this.#breaks.breaksTaken,
        usageLog: [],
      }),
      breaksTaken: this.#breaks.breaksTaken,
      sinceLastBreakMs,
      workedMs,
      blockedReason: decision.ok ? null : decision.reason,
      pendingGate: null,
    };
  }

  /**
   * The same three-way answer the service gives, from the same arithmetic.
   *
   * `complete` is a state of the countdown, not an action: reaching it changes
   * nothing by itself. What happens next depends on whether anything is being
   * enforced, and that decision is made in `#creditReset`, not here.
   */
  #resetStatus(): ResetStatus {
    const r = this.#reset;
    if (r === null) {
      return { kind: 'not-started', reason: 'No reset countdown has been started.' };
    }
    const creditedMs = Math.min(r.creditedMs, RESET_DURATION_MS);
    const remainingMs = RESET_DURATION_MS - creditedMs;
    const progress: ResetProgress = {
      startedWall: r.startedWall,
      creditedMs,
      remainingMs,
      durationMs: RESET_DURATION_MS,
      fraction: creditedMs / RESET_DURATION_MS,
      complete: remainingMs === 0,
      offlineCreditedMs: r.offlineCreditedMs,
      offlineRemainingMs: Math.max(0, RESET_OFFLINE_CAP_MS - r.offlineCreditedMs),
    };
    return progress.complete
      ? { kind: 'complete', progress }
      : { kind: 'running', progress };
  }

  #stopCodeStatus(): StopCodeStatus {
    return {
      configured: this.#stopCode !== null,
      kind: this.#stopCode?.kind ?? null,
      setAtWallClock: this.#stopCode?.setAt ?? null,
      failedAttempts: this.#failedStopAttempts,
      lockoutRemainingMs: this.#stopLockoutMs,
    };
  }

  state(): CoreState {
    const durationMs = this.#snapshot?.durationMs ?? 0;
    const worked = this.#workedMs;
    return {
      protocolVersion: IPC_PROTOCOL_VERSION,
      sessionState: this.#sessionState,
      snapshot: this.#snapshot,
      progress:
        this.#snapshot === null
          ? null
          : {
              elapsedMs: worked,
              remainingMs: Math.max(0, durationMs - worked),
              durationMs,
              fraction: durationMs === 0 ? 1 : Math.min(1, worked / durationMs),
            },
      protection: 'healthy',
      protectionDetail: this.#protectionDetail,
      blockedAttempts: this.#blockedAttempts,
      clockAnomalies: 0,
      reset: this.#resetStatus(),
      breaks: this.#breakStatus(),
      stopCode: this.#stopCodeStatus(),
      // The fake always builds a `password`-lock policy (see `makePolicy`), and
      // there is no lock-type picker in the interface yet for it to fake a
      // choice for, so this never has anything to report. Revisit once phase
      // 10's lock types get a settings surface.
      pendingStop: null,
      nowWallClock: NOW + this.#elapsedMs,
      youtubeFilter: {
        required: this.#snapshot?.policy.youtube.enabled ?? false,
        running: this.#filterRunning,
        blockOutright:
          (this.#snapshot?.policy.youtube.enabled ?? false) && !this.#filterRunning,
        lastSeenAgoMs: this.#filterRunning ? 2_000 : null,
        detail: this.#filterRunning
          ? null
          : 'The YouTube filter is not running, so YouTube is blocked entirely.',
      },
      extension: {
        lastSeenAgoMs: this.#filterRunning ? 2_000 : null,
        gap:
          this.#filterRunning ||
          this.#snapshot === null ||
          this.#snapshot.policy.lockdown === 'light'
            ? null
            : 'unheard',
      },
      serviceUptimeMs: 4 * HOUR,
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async request<K extends RequestName>(
    method: K,
    params: RequestPayload<K>,
  ): Promise<ResponsePayload<K>> {
    if (this.#unreachable !== null) throw fail('E_NO_SERVICE', this.#unreachable);
    // The same refusal the real core makes, so UI tests exercise real behaviour.
    // One state, not two: `unlocking` went with the emergency unlock in phase
    // 8.4, and the reset needs no session state of its own — it runs beside the
    // session rather than inside it.
    if (isFrozenWhileLocked(method) && this.#sessionState === 'locked') {
      throw Object.assign(
        new Error(
          `"${method}" is not permitted while a session is locked. ` +
            'Changes apply to future sessions; to end this one, use your stop code ' +
            'or the 48-hour reset.',
        ),
        { code: 'E_SESSION_FROZEN' },
      );
    }

    switch (method) {
      case 'state.get':
        return this.state();
      case 'profiles.list':
        return this.#profiles;
      case 'history.list': {
        // The service's rules: filter to the range first, then the limit
        // (50 unless asked, never more than 500).
        const p = (params ?? {}) as RequestPayload<'history.list'>;
        const since = p.sinceWallClock ?? Number.NEGATIVE_INFINITY;
        const until = p.untilWallClock ?? Number.POSITIVE_INFINITY;
        const limit = Math.max(1, Math.min(500, Math.floor(p.limit ?? 50)));
        return HISTORY.filter(
          (h) => h.startedAtWallClock >= since && h.startedAtWallClock < until,
        ).slice(0, limit);
      }
      case 'stats.range': {
        const p = params as RequestPayload<'stats.range'>;
        if (!(p.untilWallClock > p.fromWallClock)) {
          throw fail('E_BAD_REQUEST', '"untilWallClock" must be after "fromWallClock".');
        }
        return aggregateRange(HISTORY, p.fromWallClock, p.untilWallClock);
      }
      case 'activity.topTargets': {
        const p = params as RequestPayload<'activity.topTargets'>;
        return topTargets(this.#activity, p.kind, {
          ...(p.sinceWallClock === undefined ? {} : { sinceWallClock: p.sinceWallClock }),
          ...(p.untilWallClock === undefined ? {} : { untilWallClock: p.untilWallClock }),
          limit: Math.max(1, Math.min(500, Math.floor(p.limit ?? 50))),
        });
      }
      case 'activity.search': {
        const p = params as RequestPayload<'activity.search'>;
        return searchActivity(this.#activity, p.keyword, {
          limit: Math.max(1, Math.min(500, Math.floor(p.limit ?? 50))),
        });
      }
      case 'activity.export':
        return {
          filename: `cloak-activity-${new Date(NOW).toISOString().slice(0, 10)}.json`,
          contents: `${JSON.stringify({ exportedAtWallClock: NOW, entries: this.#activity }, null, 2)}\n`,
        } as ResponsePayload<K>;
      case 'activity.clear': {
        const p = (params ?? {}) as RequestPayload<'activity.clear'>;
        const before = this.#activity.length;
        this.#activity =
          p.beforeWallClock === undefined
            ? []
            : this.#activity.filter(
                (e) => e.endedAtWallClock >= (p.beforeWallClock ?? 0),
              );
        return { deleted: before - this.#activity.length } as ResponsePayload<K>;
      }
      case 'autostart.get':
        return this.#autostart;
      case 'autostart.save': {
        const autostart = parseSignInAutostart(
          (params as { autostart?: unknown } | undefined)?.autostart,
        );
        if (autostart === null) {
          throw fail('E_BAD_REQUEST', 'An autostart setting is required.');
        }
        const issues = [...validateSignInAutostart(autostart)];
        if (
          autostart.enabled &&
          !this.#profiles.some((x) => x.id === autostart.profileId)
        ) {
          issues.push({ field: 'profileId', message: 'That profile does not exist.' });
        }
        if (issues.length > 0) {
          throw fail('E_INVALID_AUTOSTART', issues.map((i) => i.message).join(' '));
        }
        this.#autostart = autostart;
        return undefined;
      }
      case 'blocked.recent':
        return BLOCKED;
      case 'schedules.list':
        return this.#schedules;
      case 'session.recover': {
        if (this.#recoveryFails !== null) {
          throw fail('E_RESTORE_FAILED', this.#recoveryFails);
        }
        this.#sessionState = 'idle';
        this.#snapshot = null;
        this.#protectionDetail = null;
        this.#emitState();
        return undefined;
      }
      case 'stats.weekly': {
        // Computed from the history, like the service: the dashboard's numbers
        // and every range on the statistics screen then agree about the week.
        const p = params as RequestPayload<'stats.weekly'>;
        const first: FirstDayOfWeek = isFirstDayOfWeek(p.firstDayOfWeek)
          ? p.firstDayOfWeek
          : 1;
        const at =
          p.weekStartWallClock > 0 ? p.weekStartWallClock : NOW + this.#elapsedMs;
        return weekOf(at, first);
      }
      case 'session.start': {
        // The same refusal the real core makes. A fake that starts sessions the
        // product would refuse is how the interface ends up built against rules
        // that do not exist — this file has done that before.
        if (this.#stopCode === null) {
          throw fail(
            'E_STOP_CODE_REQUIRED',
            'Set a stop code or PIN in Settings before starting a session.',
          );
        }
        const p = params as RequestPayload<'session.start'>;
        const profile =
          this.#profiles.find((x) => x.id === p.profileId) ?? this.#profiles[0]!;
        const durationMs = p.origin.kind === 'instant' ? p.origin.durationMs : 2 * HOUR;
        this.#snapshot = snapshot(profile, durationMs, NOW);
        this.#sessionState = 'locked';
        this.#elapsedMs = 0;
        this.#blockedAttempts = 0;
        this.#emitState();
        return { sessionId: this.#snapshot.id } as ResponsePayload<K>;
      }
      case 'profiles.save': {
        const { profile } = params as RequestPayload<'profiles.save'>;
        const idx = this.#profiles.findIndex((x) => x.id === profile.id);
        // The same rule the core applies: `builtIn` comes from what is stored,
        // never from the request, so nothing can make itself undeletable.
        const builtIn = idx === -1 ? false : (this.#profiles[idx]?.builtIn ?? false);
        const saved = { ...profile, builtIn };
        if (idx === -1) this.#profiles.push(saved);
        else this.#profiles[idx] = saved;
        return undefined;
      }
      case 'profiles.delete': {
        const { id } = params as RequestPayload<'profiles.delete'>;
        const profile = this.#profiles.find((x) => x.id === id);
        if (profile === undefined) return undefined;
        if (profile.builtIn) {
          throw fail(
            'E_BUILTIN_PROFILE',
            `"${profile.name}" is a built-in profile. It can be edited, but not deleted.`,
          );
        }
        this.#profiles = this.#profiles.filter((x) => x.id !== id);
        this.#schedules = this.#schedules.map((r) =>
          r.profileId === id ? { ...r, enabled: false } : r,
        );
        return undefined;
      }
      case 'profiles.export': {
        const { id } = params as RequestPayload<'profiles.export'>;
        const profile = this.#profiles.find((x) => x.id === id);
        if (profile === undefined) throw fail('E_NO_PROFILE', 'That profile is gone.');
        return {
          filename: `${profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.cloak.json`,
          contents: `${JSON.stringify(
            {
              kind: 'cloak.profile',
              version: 1,
              exportedAtWallClock: NOW,
              profile: { ...profile, builtIn: false },
            },
            null,
            2,
          )}\n`,
        };
      }
      case 'profiles.import': {
        const { contents } = params as RequestPayload<'profiles.import'>;
        let parsed: unknown;
        try {
          parsed = JSON.parse(contents);
        } catch {
          throw fail('E_BAD_PROFILE_FILE', 'That file is not valid JSON.');
        }
        const file = parsed as { kind?: unknown; profile?: Profile };
        if (file.kind !== 'cloak.profile' || file.profile === undefined) {
          throw fail('E_BAD_PROFILE_FILE', 'That file is not a Cloak profile export.');
        }
        const names = new Set(this.#profiles.map((p) => p.name));
        let name = file.profile.name;
        for (let n = 2; names.has(name); n++)
          name = `${file.profile.name} (${String(n)})`;
        const profile: Profile = {
          ...file.profile,
          id: `imported-${String(this.#profiles.length)}`,
          name,
          builtIn: false,
        };
        this.#profiles.push(profile);
        return { profile };
      }
      case 'schedules.save': {
        const { rule } = params as RequestPayload<'schedules.save'>;
        const issues = validateSchedule(rule);
        if (issues.length > 0) {
          throw fail('E_INVALID_SCHEDULE', issues.map((i) => i.message).join('; '));
        }
        const idx = this.#schedules.findIndex((x) => x.id === rule.id);
        if (idx === -1) this.#schedules.push(rule);
        else this.#schedules[idx] = rule;
        return undefined;
      }
      case 'schedules.delete': {
        const { id } = params as RequestPayload<'schedules.delete'>;
        this.#schedules = this.#schedules.filter((x) => x.id !== id);
        return undefined;
      }
      case 'settings.stopCode':
        return this.#stopCodeStatus();
      case 'settings.setStopCode': {
        const { code, kind } = params as RequestPayload<'settings.setStopCode'>;
        const problem = validateStopCode(code, kind);
        if (problem !== null) throw fail('E_BAD_STOP_CODE', problem);
        this.#stopCode = { code, kind, setAt: NOW };
        this.#failedStopAttempts = 0;
        this.#stopLockoutMs = 0;
        this.#emitState();
        return undefined;
      }
      case 'settings.clearStopCode': {
        const { code } = params as RequestPayload<'settings.clearStopCode'>;
        this.#checkStopCode(code);
        this.#stopCode = null;
        this.#emitState();
        return undefined;
      }
      case 'reset.status':
        return this.#resetStatus();
      case 'reset.start': {
        // Idempotent, exactly as the service's handler is. A second click on a
        // countdown that is already running must return the countdown that is
        // already running: restarting it would discard time the user has waited,
        // and design rule R9 does not permit delaying the exit even by accident.
        this.#reset ??= {
          startedWall: NOW + this.#elapsedMs,
          creditedMs: 0,
          offlineCreditedMs: 0,
        };
        this.#emitState();
        return this.#resetStatus();
      }
      case 'reset.cancel': {
        this.#reset = null;
        this.#emitState();
        return this.#resetStatus();
      }
      case 'reset.complete': {
        const status = this.#resetStatus();
        if (status.kind !== 'complete') {
          throw fail(
            'E_RESET_NOT_READY',
            status.kind === 'not-started'
              ? 'No reset countdown is running. Start one first.'
              : 'The reset is not finished. The wait is the mechanism — it cannot ' +
                  'be shortened, by you or by anything else.',
          );
        }
        return { ended: this.#cashInReset() } as ResponsePayload<K>;
      }
      case 'stop.submitCode': {
        const { code } = params as RequestPayload<'stop.submitCode'>;
        if (this.#snapshot === null) {
          throw fail('E_NO_SESSION', 'There is no session to stop.');
        }
        this.#checkStopCode(code);
        this.finishSession();
        return {
          ended: true,
          // The fake never builds a `delay`-locked policy — see `makePolicy`
          // — so a stop code here always ends the session outright.
          pendingRemainingMs: null,
          failedAttempts: 0,
          lockoutRemainingMs: 0,
        } as ResponsePayload<K>;
      }
      case 'break.start': {
        const { durationMs } = params as RequestPayload<'break.start'>;
        const policy = this.#snapshot?.policy.breaks ?? DEFAULT_BREAK_POLICY;
        const status = this.#breakStatus();
        const decision = decideBreak(
          policy,
          {
            active: status.active,
            workedMs: status.workedMs,
            usedMs: status.usedMs,
            sinceLastBreakMs: status.sinceLastBreakMs,
            breaksTaken: status.breaksTaken,
            usageLog: [],
          },
          durationMs,
        );
        if (!decision.ok) throw fail('E_BREAK_REFUSED', decision.reason);
        this.#breaks.active = {
          plannedMs: decision.durationMs,
          takenMs: 0,
          startedAtWallClock: NOW,
        };
        this.#emitState();
        return this.#breakStatus();
      }
      case 'break.end': {
        this.#endBreak();
        this.#emitState();
        return this.#breakStatus();
      }
      default:
        return undefined;
    }
  }

  /**
   * Test/dev helper: move the session clock forward.
   *
   * While a break is running the extra time goes to the break rather than to
   * worked time, which is the same subtraction the real engine makes — so a UI
   * test can watch the countdown sit still without a fake clock.
   */
  advance(ms: number): void {
    // Before the session guard, and outside it. The reset runs whether or not a
    // session does — that is the whole reason it is the exit of last resort — so
    // a test advancing the clock with nothing running must still move it.
    this.#creditReset(ms);
    if (this.#snapshot === null) {
      this.#emitState();
      return;
    }
    this.#stopLockoutMs = Math.max(0, this.#stopLockoutMs - ms);
    const active = this.#breaks.active;
    if (active !== null) {
      const spent = Math.min(ms, active.plannedMs - active.takenMs);
      active.takenMs += spent;
      this.#elapsedMs += ms;
      if (active.takenMs >= active.plannedMs) this.#endBreak();
      this.#emitState();
      return;
    }
    this.#elapsedMs = Math.min(
      this.#elapsedMs + ms,
      this.#snapshot.durationMs + this.#creditedMs,
    );
    this.#emitState();
  }

  /** Test/dev helper: switch the YouTube filter off, as a user could. */
  setFilterRunning(running: boolean): void {
    this.#filterRunning = running;
    this.#emitState();
  }

  /** Test/dev helper: end the session the way expiry would. */
  finishSession(): void {
    this.#sessionState = 'idle';
    this.#snapshot = null;
    this.#elapsedMs = 0;
    this.#breaks = {
      usedMs: 0,
      breaksTaken: 0,
      lastEndedAtWorkedMs: 0,
      active: null,
    };
    this.#emitState();
  }

  /**
   * Credits time to a running countdown, and cashes it in if it finishes.
   *
   * The auto-completion is the part worth copying from the service rather than
   * leaving to the button: while anything is still enforced, a countdown that
   * reaches zero releases the machine by itself. A user who waited two days is
   * not required to be at the keyboard at the end of them — and the one state
   * where that matters most, `failed`, is the state where they may not be able to
   * press anything at all.
   */
  #creditReset(ms: number): void {
    const r = this.#reset;
    if (r === null || r.creditedMs >= RESET_DURATION_MS) return;
    r.creditedMs = Math.min(r.creditedMs + ms, RESET_DURATION_MS);
    if (r.creditedMs < RESET_DURATION_MS) return;
    const enforcing = this.#sessionState === 'locked' || this.#sessionState === 'failed';
    if (enforcing) this.#cashInReset();
  }

  /**
   * Ends the session, drops the stop code, and clears the countdown.
   *
   * Returns whether there was in fact a session to end — false for the case the
   * reset most exists for, a `failed` state with nothing left to end. It is a
   * reset, not an uninstall: profiles, schedules and history all survive.
   */
  #cashInReset(): boolean {
    const ended = this.#snapshot !== null;
    this.#reset = null;
    // The whole point of the mechanism: it exists because the code was
    // forgotten, so it cannot ask for it and must not hand the machine back
    // locked behind it.
    this.#stopCode = null;
    this.#failedStopAttempts = 0;
    this.#stopLockoutMs = 0;
    this.#protectionDetail = null;
    this.finishSession();
    return ended;
  }

  #endBreak(): void {
    const active = this.#breaks.active;
    if (active === null) return;
    this.#breaks.usedMs += active.takenMs;
    this.#breaks.breaksTaken++;
    this.#breaks.active = null;
    this.#breaks.lastEndedAtWorkedMs = this.#workedMs;
  }

  /**
   * The same refusals the core makes: no code set, still waiting, or wrong —
   * never a silent false, because the interface has to tell them apart.
   */
  #checkStopCode(code: string): void {
    const stored = this.#stopCode;
    if (stored === null) {
      throw fail(
        'E_NO_STOP_CODE',
        'No stop code is set. Use the 48-hour reset to end this session.',
      );
    }
    if (this.#stopLockoutMs > 0) {
      throw fail(
        'E_STOP_CODE_LOCKED_OUT',
        `Too many wrong attempts. Try again in ${String(
          Math.ceil(this.#stopLockoutMs / 1000),
        )}s, or start the 48-hour reset.`,
      );
    }
    if (code !== stored.code) {
      this.#failedStopAttempts++;
      this.#stopLockoutMs = backoffForAttempt(this.#failedStopAttempts);
      throw fail(
        'E_WRONG_STOP_CODE',
        stored.kind === 'pin'
          ? 'That PIN is not correct.'
          : 'That passphrase is not correct.',
      );
    }
    this.#failedStopAttempts = 0;
    this.#stopLockoutMs = 0;
  }

  #startTicking(): void {
    this.#timer = setInterval(() => {
      this.#creditReset(1000);
      if (this.#sessionState !== 'locked' || this.#snapshot === null) {
        this.#emitState();
        return;
      }
      this.#elapsedMs = Math.min(this.#elapsedMs + 1000, this.#snapshot.durationMs);
      this.#emitState();
    }, 1000);
  }

  #emitState(): void {
    const event: CoreEvent = { type: 'state', state: this.state() };
    for (const l of this.#listeners) l(event);
  }
}

/** The shape the real client throws, so callers can read `code` either way. */
function fail(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export const FAKE_PROFILES = PROFILES;
export const FAKE_BLOCKED = BLOCKED;
export const FAKE_HISTORY = HISTORY;
export const FAKE_NOW = NOW;
