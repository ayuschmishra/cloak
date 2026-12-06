import { describe, expect, it } from 'vitest';
import type {
  BreakStatus,
  CoreEvent,
  CoreState,
  ScheduleRule,
  SessionRecord,
} from '@cloak/shared';
import { block } from '@cloak/shared';
import { FakeCore } from '../renderer/core/FakeCore.js';
import {
  DEFAULT_NOTIFICATIONS,
  type NotificationSettings,
} from '../shell/app-settings.js';
import {
  APP_NOTICE_COOLDOWN_MS,
  Notifier,
  autostartNotice,
  minutesText,
  scheduleWarnings,
  sessionEndedNotice,
  stateNotices,
  type Notice,
} from './notices.js';

const MIN = 60_000;
const at = (w: number): string => `t${String(w)}`;

/** A real, complete locked state from the fake core, to vary one field at a time. */
const locked: CoreState = new FakeCore({ startLocked: true }).state();
const idle: CoreState = new FakeCore().state();

const withBreaks = (base: CoreState, over: Partial<BreakStatus>): CoreState => ({
  ...base,
  breaks: { ...base.breaks, ...over },
});

const withRelief = (base: CoreState, relief: 'none' | 'full'): CoreState => {
  const snap = base.snapshot!;
  return {
    ...base,
    snapshot: {
      ...snap,
      policy: { ...snap.policy, breaks: { ...snap.policy.breaks, relief } },
    },
  };
};

const notices = (
  prev: CoreState,
  next: CoreState,
  s: NotificationSettings = DEFAULT_NOTIFICATIONS,
): readonly Notice[] => stateNotices(prev, next, s, at);

describe('a session starting by itself', () => {
  /*
   * Batch 3 read this from the snapshot's origin and could never fire: the
   * service starts every session — scheduled or not — with an `instant`
   * origin, and a test that built a `scheduled` origin by hand passed anyway.
   * The service now says so with an event, which is what these test.
   */
  const started = (
    trigger: 'schedule' | 'sign-in' | 'wake',
    label = '',
  ): Extract<CoreEvent, { type: 'autostarted' }> => ({
    type: 'autostarted',
    trigger,
    sessionId: 'sess-auto',
    profileName: 'Study',
    label,
    endsAtWallClock: 12_345,
  });

  it('names a schedule by its own name, and says when the session ends', () => {
    const n = autostartNotice(started('schedule', 'Morning focus'), at);
    expect(n.title).toBe('Scheduled session started');
    expect(n.body).toBe('Morning focus — Study runs until t12345.');
  });

  it('says why a session started at sign-in or on waking', () => {
    expect(autostartNotice(started('sign-in'), at).title).toBe(
      'Session started when you signed in',
    );
    expect(autostartNotice(started('wake'), at).title).toBe(
      'Session started when the computer woke',
    );
  });

  it('is never inferred from a state change, which cannot tell', () => {
    expect(notices(idle, locked)).toEqual([]);
  });
});

describe('breaks', () => {
  const off = withBreaks(locked, {
    active: false,
    blockedReason: 'Work 10 more minutes first.',
    startedAtWallClock: null,
  });
  const on = withBreaks(locked, {
    active: true,
    plannedMs: 10 * MIN,
    remainingMs: 10 * MIN,
    startedAtWallClock: 123,
    blockedReason: 'A break is already running.',
  });

  it('says a pausing break pauses, and a relieving break lifts the blocks', () => {
    expect(notices(off, on)[0]?.body).toMatch(/countdown is paused/);
    const [lifted] = notices(withRelief(off, 'full'), withRelief(on, 'full'));
    expect(lifted?.title).toBe('Break started — 10 minutes');
    expect(lifted?.body).toMatch(/blocks are lifted/);
    expect(lifted?.urgent).toBe(true);
  });

  it('says when it is over', () => {
    expect(notices(on, off).map((n) => n.title)).toEqual(['Break over']);
  });

  it('says when a break becomes available — the Pomodoro moment', () => {
    const ready = withBreaks(off, { blockedReason: null, availableMs: 5 * MIN });
    expect(notices(off, ready).map((n) => n.title)).toEqual(['A break is available']);
    // Less than a minute is not worth interrupting anyone for.
    expect(notices(off, withBreaks(ready, { availableMs: 20_000 }))).toEqual([]);
  });

  it('warns once, at the nearest threshold crossed', () => {
    const s = { ...DEFAULT_NOTIFICATIONS, breakEndingWarningMinutes: [5, 1] };
    const before = withBreaks(on, { remainingMs: 6 * MIN });
    const after = withBreaks(on, { remainingMs: 30_000 });
    // One step crossing both 5 and 1: only "1 minute" is true by then.
    expect(notices(before, after, s).map((n) => n.title)).toEqual([
      'Break ends in 1 minute',
    ]);
  });

  it('never reads a new session as a break starting or ending', () => {
    const otherSession = {
      ...on,
      snapshot: { ...on.snapshot!, id: 'another-session' },
    };
    expect(notices(off, otherSession)).toEqual([]);
  });

  it('respects the switches', () => {
    const none = {
      ...DEFAULT_NOTIFICATIONS,
      breakStartEnd: false,
      breakAvailable: false,
      breakEndingWarning: false,
    };
    expect(notices(off, on, none)).toEqual([]);
    expect(notices(on, off, none)).toEqual([]);
  });
});

describe('a time-range lock opening and closing the stop code', () => {
  // The code works only 17:00–18:00, every day. Local time on both sides.
  const lockAt = (base: CoreState, nowWallClock: number): CoreState => {
    const snap = base.snapshot!;
    return {
      ...base,
      nowWallClock,
      snapshot: {
        ...snap,
        policy: {
          ...snap.policy,
          lock: {
            kind: 'timeRange',
            daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
            startMinuteOfDay: 17 * 60,
            endMinuteOfDay: 18 * 60,
          },
        },
      },
    };
  };
  const t = (h: number, m: number): number => new Date(2026, 9, 19, h, m).getTime();

  it('says when the window opens and when it closes, once each', () => {
    expect(
      notices(lockAt(locked, t(16, 59)), lockAt(locked, t(17, 0))).map((n) => n.title),
    ).toEqual(['Your stop code works now']);
    const [closed] = notices(lockAt(locked, t(17, 59)), lockAt(locked, t(18, 0)));
    expect(closed?.title).toBe('Your stop code is locked');
    expect(closed?.body).toMatch(/only works during/);
    expect(notices(lockAt(locked, t(17, 10)), lockAt(locked, t(17, 11)))).toEqual([]);
  });

  it('respects the switch', () => {
    const s = { ...DEFAULT_NOTIFICATIONS, lockWindow: false };
    expect(notices(lockAt(locked, t(16, 59)), lockAt(locked, t(17, 0)), s)).toEqual([]);
  });
});

describe('the last of a finite break pool', () => {
  it('is said when the break that spent it ends', () => {
    const on = withBreaks(locked, {
      active: true,
      startedAtWallClock: 1,
      availableMs: 0,
    });
    const off = withBreaks(locked, { active: false, availableMs: 0 });
    expect(notices(on, off)[0]?.body).toMatch(/last of your break time/);
    expect(notices(on, withBreaks(off, { availableMs: 5 * MIN }))[0]?.body).not.toMatch(
      /last of/,
    );
  });
});

describe('the 48-hour reset finishing', () => {
  const progress = { creditedMs: 48 * 60 * MIN } as never;
  const running: CoreState = { ...idle, reset: { kind: 'running', progress } };
  const done: CoreState = { ...idle, reset: { kind: 'complete', progress } };

  it('is announced when nothing is running', () => {
    expect(notices(running, done).map((n) => n.title)).toEqual([
      'The 48-hour reset has finished',
    ]);
  });

  it('is left to the session-ended notice when it ends a session', () => {
    expect(
      notices({ ...locked, reset: running.reset }, { ...locked, reset: done.reset }),
    ).toEqual([]);
  });
});

describe('a session ending', () => {
  const record = (outcome: SessionRecord['outcome']): SessionRecord => ({
    snapshot: locked.snapshot!,
    outcome,
    endedAtWallClock: 0,
    actualFocusedMs: 0,
    blockedAttempts: 0,
    clockAnomalies: 0,
  });

  it('says how it ended, in words', () => {
    expect(sessionEndedNotice(record('completed')).body).toMatch(/ran its full 2 hours/);
    expect(sessionEndedNotice(record('stopped')).body).toMatch(/stop code/);
    expect(sessionEndedNotice(record('cancelled')).title).toMatch(/48-hour reset/);
    expect(sessionEndedNotice(record('failed')).title).toMatch(/did not end cleanly/);
  });
});

describe('the notifier', () => {
  const harness = (settings: NotificationSettings = DEFAULT_NOTIFICATIONS) => {
    const shown: Notice[] = [];
    let now = 0;
    const notifier = new Notifier({
      settings: () => settings,
      show: (n) => shown.push(n),
      monotonic: () => now,
      timeOfDay: at,
    });
    return { notifier, shown, advance: (ms: number) => (now += ms) };
  };
  const blockedApp = (target: string): Extract<CoreEvent, { type: 'blocked' }> => ({
    type: 'blocked',
    attempt: {
      atWallClock: 0,
      kind: 'application',
      target,
      decision: block('default-block', null),
    },
  });

  it('announces nothing about the first state it sees', () => {
    const { notifier, shown } = harness();
    notifier.prime(null);
    notifier.onEvent({ type: 'state', state: locked });
    expect(shown).toEqual([]);
  });

  it('says each fact once, even when the same event arrives twice', () => {
    const { notifier, shown } = harness();
    const event = {
      type: 'autostarted',
      trigger: 'schedule',
      sessionId: 'sess-auto',
      profileName: 'Study',
      label: 'Morning focus',
      endsAtWallClock: 0,
    } as const;
    notifier.onEvent(event);
    notifier.onEvent(event);
    expect(shown).toHaveLength(1);
  });

  it('announces a session that started by itself only when switched on', () => {
    const event = {
      type: 'autostarted',
      trigger: 'sign-in',
      sessionId: 'sess-auto',
      profileName: 'Study',
      label: '',
      endsAtWallClock: 0,
    } as const;
    const on = harness();
    on.notifier.onEvent(event);
    expect(on.shown.map((n) => n.title)).toEqual(['Session started when you signed in']);

    const off = harness({ ...DEFAULT_NOTIFICATIONS, scheduledStart: false });
    off.notifier.onEvent(event);
    expect(off.shown).toEqual([]);
  });

  it('rate-limits a blocked app per app, not across apps', () => {
    const { notifier, shown, advance } = harness();
    notifier.onEvent(blockedApp('discord.exe'));
    notifier.onEvent(blockedApp('Discord.exe'));
    notifier.onEvent(blockedApp('steam.exe'));
    expect(shown.map((n) => n.body)).toEqual([
      expect.stringContaining('discord.exe'),
      expect.stringContaining('steam.exe'),
    ]);
    advance(APP_NOTICE_COOLDOWN_MS);
    notifier.onEvent(blockedApp('discord.exe'));
    expect(shown).toHaveLength(3);
  });

  it('does not announce blocked websites, which already get a block page', () => {
    const { notifier, shown } = harness();
    notifier.onEvent({
      type: 'blocked',
      attempt: { ...blockedApp('x').attempt, kind: 'website', target: 'reddit.com' },
    });
    expect(shown).toEqual([]);
  });

  it('stays quiet when every switch is off', () => {
    const quiet = Object.fromEntries(
      Object.entries(DEFAULT_NOTIFICATIONS).map(([k, v]) => [
        k,
        typeof v === 'boolean' ? false : v,
      ]),
    ) as unknown as NotificationSettings;
    const { notifier, shown } = harness(quiet);
    notifier.onEvent(blockedApp('discord.exe'));
    notifier.onEvent({
      type: 'session-ended',
      record: {
        snapshot: locked.snapshot!,
        outcome: 'completed',
        endedAtWallClock: 0,
        actualFocusedMs: 0,
        blockedAttempts: 0,
        clockAnomalies: 0,
      },
    });
    expect(shown).toEqual([]);
  });
});

describe('the notifier’s warning tick', () => {
  const nine = new Date(2026, 9, 19, 9, 0, 0).getTime();
  const daily: ScheduleRule = {
    id: 'daily',
    enabled: true,
    profileId: 'builtin-study',
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    startMinuteOfDay: 9 * 60,
    endMinuteOfDay: 10 * 60,
    date: null,
    label: 'Morning focus',
  };
  const tickHarness = (settings: NotificationSettings = DEFAULT_NOTIFICATIONS) => {
    const shown: Notice[] = [];
    const notifier = new Notifier({
      settings: () => settings,
      show: (n) => shown.push(n),
      monotonic: () => 0,
      timeOfDay: at,
    });
    const tick = (nowWallClock: number, enforcing = false) =>
      notifier.onScheduleTick({
        rules: [daily],
        profiles: [{ id: 'builtin-study', name: 'Study' }],
        nowWallClock,
        enforcing,
      });
    return { shown, tick };
  };

  it('says each warning once however often it ticks inside the window', () => {
    const { shown, tick } = tickHarness({
      ...DEFAULT_NOTIFICATIONS,
      scheduleWarningMinutes: [15, 5],
    });
    for (const minutesBefore of [14, 13.5, 13, 4.5, 4]) tick(nine - minutesBefore * MIN);
    expect(shown.map((n) => n.key.split(':').at(-1))).toEqual(['15', '5']);
  });

  it('says nothing while restrictions are applied, or when switched off', () => {
    const busy = tickHarness();
    busy.tick(nine - 4 * MIN, true);
    expect(busy.shown).toEqual([]);

    const off = tickHarness({ ...DEFAULT_NOTIFICATIONS, scheduleWarning: false });
    off.tick(nine - 4 * MIN);
    expect(off.shown).toEqual([]);
  });
});

describe('warnings before a scheduled session', () => {
  // Local time on both sides, so this holds in any timezone.
  const now = new Date(2026, 9, 19, 8, 56, 0).getTime();
  const rule: ScheduleRule = {
    id: 'r1',
    enabled: true,
    profileId: 'builtin-study',
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    startMinuteOfDay: 9 * 60,
    endMinuteOfDay: 10 * 60,
    date: null,
    label: '',
  };
  const warn = (over: Partial<Parameters<typeof scheduleWarnings>[0]> = {}) =>
    scheduleWarnings({
      rules: [rule],
      profiles: [{ id: 'builtin-study', name: 'Study' }],
      nowWallClock: now,
      minutes: [15, 5],
      locked: false,
      timeOfDay: at,
      ...over,
    });

  it('warns at the nearest threshold, naming the profile and the time', () => {
    const [n] = warn();
    expect(n?.key).toMatch(/:5$/);
    expect(n?.body).toBe(
      `Study starts at ${at(new Date(2026, 9, 19, 9, 0).getTime())} — in 4 minutes.`,
    );
  });

  it('uses the rule’s own label when it has one', () => {
    expect(warn({ rules: [{ ...rule, label: 'Morning focus' }] })[0]?.body).toMatch(
      /^Morning focus starts/,
    );
  });

  it('crossing a further threshold is a new warning, staying inside one is not', () => {
    const early = warn({ nowWallClock: now - 8 * MIN })[0];
    const later = warn({ nowWallClock: now - 7 * MIN })[0];
    expect(early?.key).toBe(later?.key);
    expect(early?.key).toMatch(/:15$/);
    expect(warn()[0]?.key).not.toBe(early?.key);
  });

  it('says nothing too far ahead, while locked, or once the window is open', () => {
    expect(warn({ nowWallClock: now - 60 * MIN })).toEqual([]);
    expect(warn({ locked: true })).toEqual([]);
    expect(warn({ nowWallClock: now + 10 * MIN })).toEqual([]);
    expect(warn({ minutes: [] })).toEqual([]);
  });
});

describe('minutesText', () => {
  it('reads like a person would say it', () => {
    expect(minutesText(MIN)).toBe('1 minute');
    expect(minutesText(25 * MIN)).toBe('25 minutes');
    expect(minutesText(60 * MIN)).toBe('1 hour');
    expect(minutesText(90 * MIN)).toBe('1h 30m');
  });
});
