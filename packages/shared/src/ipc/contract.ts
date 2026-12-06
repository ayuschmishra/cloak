import type { BreakStatus } from '../types/breaks.js';
import type { Decision } from '../types/decision.js';
import type { ScheduleRule } from '../types/schedule.js';
import type { Policy } from '../types/policy.js';
import type {
  FirstDayOfWeek,
  HistoryEntry,
  RangeTotals,
  WeeklyTotals,
} from '../types/stats.js';
import type { ActivityEntry, TargetTotal } from '../types/activity.js';
import type { AutostartTrigger, SignInAutostart } from '../types/autostart.js';
import type { PreviewResult } from '../policy/preview.js';
import type { StopCodeKind, StopCodeStatus } from '../types/stop-code.js';
import type { ResetStatus } from '../types/reset.js';
import type { Profile } from '../types/profile.js';
import type {
  ProtectionHealth,
  SessionOrigin,
  SessionRecord,
  SessionSnapshot,
  SessionState,
} from '../types/session.js';

/**
 * The core↔UI contract.
 *
 * The shape of this file encodes design rule R8: the UI has no authority. It can
 * *read* everything and *ask* for changes, and the core decides. Notice what is
 * missing — there is no `endSession`, no `setRemainingTime`, no `applyPolicy`.
 * A locked session is ended by running out, by the stop code, or by the 48-hour
 * reset, and nothing else, so no other route exists to call.
 */

// ───────────────────────────────────────────────────────────── read models ──

/** Everything the UI needs to render, pushed on every change. */
export interface CoreState {
  readonly protocolVersion: number;
  readonly sessionState: SessionState;
  readonly snapshot: SessionSnapshot | null;
  readonly progress: {
    readonly elapsedMs: number;
    readonly remainingMs: number;
    readonly durationMs: number;
    readonly fraction: number;
  } | null;
  readonly protection: ProtectionHealth;
  /** Populated while `protection` is not healthy, so the UI can be specific. */
  readonly protectionDetail: string | null;
  readonly blockedAttempts: number;
  readonly clockAnomalies: number;
  /**
   * The 48-hour reset. Present in every state, including `idle`.
   *
   * This replaced `unlock`, which was null unless an emergency hold was running,
   * and the difference is the point rather than an accident of refactoring: the
   * reset is not a mode the session enters, so there is no state in which the
   * interface has nothing to say about it. A countdown started before a session
   * keeps running through it, and the screens can always show where it is.
   */
  readonly reset: ResetStatus;
  /** Break budget and whether one is running. Never null; disabled reads as off. */
  readonly breaks: BreakStatus;
  /**
   * Whether a stop code exists and whether an attempt is currently accepted.
   *
   * Never the code, never the hash. The interface needs to know which doors to
   * offer, and nothing more than that.
   */
  readonly stopCode: StopCodeStatus;
  /**
   * A `delay` lock's armed countdown, or null for every other lock type and
   * whenever nothing has been armed. See `types/lock.ts` and
   * `SessionEngine.endWithStopCode` — a correct code arms this once, and it
   * counts down to the session ending on its own, with no second submission
   * needed.
   */
  readonly pendingStop: { readonly remainingMs: number } | null;
  /**
   * The core's idea of the current time.
   *
   * Sent rather than read in the renderer for two reasons: the `Date.now()` ban
   * applies to the interface too, and — more usefully — a schedule fires against
   * the *service's* clock, so "next fires at 09:00" should be computed from the
   * same reading the scheduler will use rather than from the window's own.
   */
  readonly nowWallClock: number;
  /**
   * Whether the YouTube filter is actually running.
   *
   * Reported rather than assumed. The extension can be switched off mid-session,
   * and the interface claiming a Fortress that is not there would be the worst
   * lie it could tell — so this says what is really happening, including when the
   * answer is "the filter is gone and YouTube is now blocked outright".
   */
  readonly youtubeFilter: {
    readonly required: boolean;
    readonly running: boolean;
    readonly blockOutright: boolean;
    readonly lastSeenAgoMs: number | null;
    /** Null when there is nothing worth saying. */
    readonly detail: string | null;
  };
  /**
   * The browser extension, as the service last heard it — session or not.
   *
   * `youtubeFilter` above only speaks during a session that needs the Fortress,
   * so outside one nothing said whether the extension was there at all. This is
   * what lets the dashboard say so, the way Cold Turkey's "fix extensions" hint
   * does.
   *
   * Optional because a window can be newer than the service it talks to: a
   * service built before this field sends nothing, and "no answer" must read as
   * "unknown" — never as "not connected", which would be a false alarm.
   */
  readonly extension?: {
    /** Since the extension's last authorised request to the service. Null when never. */
    readonly lastSeenAgoMs: number | null;
    /**
     * Why the running session is treating website filtering as absent, or null.
     * Only ever set during a session whose lockdown level depends on the
     * extension (Strict and up); see `websiteFilterStatus` in core.
     */
    readonly gap: 'unheard' | 'unsupported-browser' | 'incognito-not-covered' | null;
  };
  readonly serviceUptimeMs: number;
}

export interface BlockedAttempt {
  readonly atWallClock: number;
  readonly kind: 'website' | 'application' | 'youtube';
  readonly target: string;
  readonly decision: Decision;
}

/**
 * The wire shape of a week's totals.
 *
 * An alias rather than a second declaration: when this was its own interface it
 * was a copy of the aggregation's output, and a copy is a thing that drifts.
 */
export type WeeklyStats = WeeklyTotals;

// ──────────────────────────────────────────────────────────────── requests ──

export interface StartSessionRequest {
  readonly profileId: string | null;
  /** Overrides the profile's policy for this session only. */
  readonly policy: Policy;
  readonly origin: SessionOrigin;
}

/**
 * The full request surface.
 *
 * Everything in `frozenWhileLocked` is rejected server-side with `E_SESSION_FROZEN`
 * whenever a session is locked. That list is asserted against the core's own
 * refusal list in the tests, so the two cannot drift apart.
 */
export interface CoreRequests {
  // reads — always available
  'state.get': { req: void; res: CoreState };
  'profiles.list': { req: void; res: readonly Profile[] };
  /**
   * Sessions, most recently ended first. `sinceWallClock`/`untilWallClock`
   * narrow it to sessions that *started* in `[since, until)` before the limit
   * is applied, so a range is never cut short by sessions outside it.
   */
  'history.list': {
    req: { limit?: number; sinceWallClock?: number; untilWallClock?: number };
    res: readonly HistoryEntry[];
  };
  /** The week containing `weekStartWallClock`, starting on `firstDayOfWeek` (Monday by default). */
  'stats.weekly': {
    req: { weekStartWallClock: number; firstDayOfWeek?: FirstDayOfWeek };
    res: WeeklyStats;
  };
  /** Totals for any range of days — "last month", "these dates" (`aggregateRange`). */
  'stats.range': {
    req: { fromWallClock: number; untilWallClock: number };
    res: RangeTotals;
  };
  'blocked.recent': { req: { limit?: number }; res: readonly BlockedAttempt[] };
  /**
   * Per-site or per-app time, sorted by total time descending (parity plan
   * phase 13). `sinceWallClock` filters by when a dwell *started*, the same
   * "count it once, on the side it belongs to" rule `stats.weekly` already
   * uses for a session crossing midnight. `untilWallClock` is the matching
   * exclusive end.
   */
  'activity.topTargets': {
    req: {
      kind: 'site' | 'app';
      sinceWallClock?: number;
      untilWallClock?: number;
      limit?: number;
    };
    res: readonly TargetTotal[];
  };
  /** Entries whose target contains `keyword`, most recent first. */
  'activity.search': {
    req: { keyword: string; limit?: number };
    res: readonly ActivityEntry[];
  };
  /** The whole activity log as a `.json` file's contents — mirrors `profiles.export`. */
  'activity.export': { req: void; res: { filename: string; contents: string } };
  /**
   * Deletes activity entries, permanently. Omitting `beforeWallClock` clears
   * everything; otherwise every entry that *ended* before it. Not frozen
   * while locked — clearing your own local history weakens nothing R5
   * protects.
   */
  'activity.clear': { req: { beforeWallClock?: number }; res: { deleted: number } };
  'schedules.list': { req: void; res: readonly ScheduleRule[] };
  /** Starting a session at sign-in or wake — see `types/autostart.ts`. */
  'autostart.get': { req: void; res: SignInAutostart };
  'settings.stopCode': { req: void; res: StopCodeStatus };
  /** Serialises a profile to the text of a `.cloak.json` file. */
  'profiles.export': {
    req: { id: string };
    res: { filename: string; contents: string };
  };
  /**
   * Asks what the policy would do to each sample, without starting a session.
   *
   * Answered by the same compiled policy the enforcer uses, so the preview and
   * the enforcement cannot disagree.
   */
  'policy.preview': {
    req: { policy: Policy; samples: readonly string[] };
    res: readonly PreviewResult[];
  };

  // session control
  'session.start': { req: StartSessionRequest; res: { sessionId: string } };
  // There is no `session.cancelBeforeArm`. It was declared here for a `committed`
  // state that no client can ever observe: `session.start` runs configure →
  // commit → apply enforcement → arm inside one call and returns only once the
  // session is locked or has failed. A request that can never be sent in time is
  // not a way out, and leaving it in the contract implied one existed.
  /**
   * Undoes whatever the last run left on the machine, from the `failed` state.
   *
   * Deliberately absent from FROZEN_WHILE_LOCKED: this is the way out of a
   * failed restore, and freezing the way out is the one thing design rule R1
   * does not permit.
   */
  'session.recover': { req: void; res: void };

  /*
   * The guaranteed exit — the 48-hour reset (design rules R1 and R9).
   *
   * These four replaced the eight `unlock.*` methods in parity plan phase 8.4.
   * All four are deliberately **absent from `FROZEN_WHILE_LOCKED`**, and that
   * absence is asserted against the list itself in
   * `tests/phase8/emergency-retired.test.ts` rather than inferred from a call
   * that happened to succeed — a passing call proves the handler works, not that
   * the freeze list will still be missing these names after the next edit.
   *
   * No credentials, no reason to type, no hold to sit through: the countdown is
   * fixed at 48 hours of *credited* time, of which at most 24 may be credited
   * while the service is not running. `master-reset.ts` explains why that cap is
   * cumulative and what it is defending against.
   */

  /** Where the countdown is. Cheap, side-effect free, safe to poll. */
  'reset.status': { req: void; res: ResetStatus };
  /**
   * Begins a countdown, or returns the one already running.
   *
   * Idempotent, and that is load-bearing rather than tidy: restarting the clock
   * because a button was double-clicked would throw away progress and delay the
   * exit, which R9 forbids outright.
   */
  'reset.start': { req: void; res: ResetStatus };
  /** Abandons the countdown. A later `reset.start` begins again at zero. */
  'reset.cancel': { req: void; res: ResetStatus };
  /**
   * Cashes in a finished countdown: ends the session, undoes every restriction,
   * clears the stop code, returns to `idle`.
   *
   * Refused with `E_RESET_NOT_READY` while time remains — the wait is the whole
   * mechanism, so this is the one place the core is strict rather than generous.
   * `ended` says whether there was in fact a session to end; the rest of the
   * work happens either way, because a reset that left the stop code in place
   * would not have reset anything.
   */
  'reset.complete': { req: void; res: { ended: boolean } };

  /**
   * The everyday door out — the stop code (see `types/stop-code.ts`).
   *
   * Not frozen while locked, for the same reason the reset is not: a door you
   * can only use when you do not need it is not a door. What *is* frozen is
   * `settings.setStopCode` below, so the code cannot be changed from inside a
   * session it would end.
   *
   * A wrong code is refused with `E_WRONG_STOP_CODE`; too many in a row with
   * `E_STOP_CODE_LOCKED_OUT` and the wait in `lockoutRemainingMs`. Neither is
   * ever permanent, and the reset stays available throughout.
   */
  'stop.submitCode': {
    req: { code: string };
    res: {
      ended: boolean;
      /**
       * Set only when a `delay` lock accepted the code and armed its
       * countdown instead of ending the session outright — `ended` is
       * `false` in exactly that case. See `types/lock.ts`.
       */
      pendingRemainingMs: number | null;
      failedAttempts: number;
      lockoutRemainingMs: number;
    };
  };

  /**
   * Breaks. Not frozen, and starting or ending one is still not a weakening —
   * but as of parity plan phase 12 that is no longer true unconditionally.
   *
   * A `'none'`-relief break only ever paused the countdown, so calling either
   * method could not make a session end sooner or open anything the policy had
   * shut. A `'full'`-relief break genuinely opens websites, application
   * termination, the firewall and DNS layers for its duration — a real
   * weakening of the machine's state, by design. What keeps these methods out
   * of `FROZEN_WHILE_LOCKED` regardless is *where* the weakening was decided:
   * `breaks.relief` is a policy field, frozen into the snapshot at commit like
   * every other field, and cannot be changed once locked. `break.start` and
   * `break.end` only ever exercise a capability the frozen policy already
   * granted — they cannot grant themselves one. See `shared/src/types/breaks.ts`
   * and `session-machine.ts`'s `WEAKENING_OPERATIONS` for the rest of that
   * argument.
   */
  'break.start': { req: { durationMs: number }; res: BreakStatus };
  'break.end': { req: void; res: BreakStatus };
  /**
   * Clears a `randomText` start gate (parity plan phase 12b) and starts the
   * break it was guarding. A `delay` gate never needs this — it clears
   * itself on schedule — so calling it while one is pending, or when
   * nothing is pending at all, is refused with `E_NO_PENDING_BREAK`, and a
   * wrong `text` is refused with `E_BREAK_GATE_WRONG_TEXT` without
   * disarming the gate, so a mistyped attempt costs only a retry. Not
   * frozen, for the same reason `break.start` is not: it can only exercise
   * a gate the frozen policy already chose.
   */
  'break.confirmGate': { req: { text?: string }; res: BreakStatus };

  // configuration — refused while locked
  'profiles.save': { req: { profile: Profile }; res: void };
  'profiles.delete': { req: { id: string }; res: void };
  /**
   * Reads a profile file back in.
   *
   * The core parses and validates rather than the renderer, which is design rule
   * R8 applied to a file: an import is arbitrary text that will be used to lock
   * down a machine, and the interface has no authority to decide it is safe.
   * Collisions are resolved here too — the imported profile arrives under a fresh
   * id and an unused name rather than silently replacing one.
   */
  'profiles.import': { req: { contents: string }; res: { profile: Profile } };
  'schedules.save': { req: { rule: ScheduleRule }; res: void };
  'schedules.delete': { req: { id: string }; res: void };
  /**
   * Replaces the sign-in/wake autostart. Frozen while locked for the same
   * reason `schedules.save` is: what a future session will be is decided
   * between sessions, not from inside one.
   */
  'autostart.save': { req: { autostart: SignInAutostart }; res: void };
  /**
   * Sets or replaces the stop code.
   *
   * Frozen while locked, which is the whole reason the stop code means anything:
   * the decision to have an easy way out is made before the session, not during
   * the twenty minutes when you most want one.
   */
  'settings.setStopCode': { req: { code: string; kind: StopCodeKind }; res: void };
  /** Removes it. Requires the current code, so a passer-by cannot clear it. */
  'settings.clearStopCode': { req: { code: string }; res: void };
}

export type { ScheduleRule };

export type RequestName = keyof CoreRequests;
export type RequestPayload<K extends RequestName> = CoreRequests[K]['req'];
export type ResponsePayload<K extends RequestName> = CoreRequests[K]['res'];

/**
 * Requests the core refuses while a session is locked.
 *
 * Editing a profile mid-session is refused rather than deferred, because a
 * half-applied edit is worse than none: the user would not know whether the change
 * had taken effect. Changes are made between sessions.
 *
 * Read this list for what it does **not** contain. `session.recover`,
 * `stop.submitCode`, `break.start`, `break.end` and all four `reset.*` methods
 * are absent, and each absence is a decision: every one of them is a way out, or
 * a way to make a session end later, and freezing those is the one thing design
 * rules R1 and R9 do not permit. A test walks this array and asserts the reset
 * methods are missing from it, because the failure mode being guarded against is
 * somebody adding them here in good faith while tidying up.
 */
export const FROZEN_WHILE_LOCKED: readonly RequestName[] = Object.freeze([
  'session.start',
  'profiles.save',
  'profiles.delete',
  'schedules.save',
  'schedules.delete',
  'autostart.save',
  'settings.setStopCode',
  'settings.clearStopCode',
  'profiles.import',
]);

export function isFrozenWhileLocked(name: RequestName): boolean {
  return FROZEN_WHILE_LOCKED.includes(name);
}

/**
 * Every request the core promises to answer.
 *
 * The `Record<RequestName, true>` type is the point: a method added to
 * `CoreRequests` and not to this object is a compile error, and a name here that
 * is not a real method is one too. That makes the list provably complete, which
 * lets `daemon.test.ts` walk it and assert the service has a handler for each —
 * the guard that was missing when `stats.weekly`, `policy.preview` and
 * `session.cancelBeforeArm` were declared here, used by the interface, and
 * answered by nothing but the in-memory fake.
 */
const ALL_METHODS: Record<RequestName, true> = {
  'state.get': true,
  'profiles.list': true,
  'history.list': true,
  'stats.weekly': true,
  'stats.range': true,
  'blocked.recent': true,
  'activity.topTargets': true,
  'activity.search': true,
  'activity.export': true,
  'activity.clear': true,
  'schedules.list': true,
  'autostart.get': true,
  'settings.stopCode': true,
  'profiles.export': true,
  'policy.preview': true,
  'session.start': true,
  'session.recover': true,
  'reset.status': true,
  'reset.start': true,
  'reset.cancel': true,
  'reset.complete': true,
  'stop.submitCode': true,
  'break.start': true,
  'break.end': true,
  'break.confirmGate': true,
  'profiles.save': true,
  'profiles.delete': true,
  'profiles.import': true,
  'schedules.save': true,
  'schedules.delete': true,
  'autostart.save': true,
  'settings.setStopCode': true,
  'settings.clearStopCode': true,
};

export const CORE_METHODS: readonly RequestName[] = Object.freeze(
  Object.keys(ALL_METHODS) as RequestName[],
);

// ─────────────────────────────────────────────────────────────────── events ──

/** Pushed from core to UI. The UI never polls. */
export type CoreEvent =
  | { readonly type: 'state'; readonly state: CoreState }
  | { readonly type: 'blocked'; readonly attempt: BlockedAttempt }
  | {
      readonly type: 'protection';
      readonly health: ProtectionHealth;
      readonly detail: string | null;
    }
  | { readonly type: 'session-ended'; readonly record: SessionRecord }
  | { readonly type: 'clock-anomaly'; readonly detail: string }
  /**
   * The service started a session itself — a schedule, a sign-in or a wake.
   *
   * Its own event because the snapshot cannot say so: every session the
   * service starts carries an `instant` origin with its length, the same as
   * one started by hand, so nothing in `state` tells the two apart. An older
   * window ignores the type; nothing it needs is here alone.
   */
  | {
      readonly type: 'autostarted';
      readonly trigger: AutostartTrigger;
      readonly sessionId: string;
      readonly profileName: string;
      /** The schedule's name for a schedule; empty for sign-in and wake. */
      readonly label: string;
      readonly endsAtWallClock: number;
    };

// ───────────────────────────────────────────────────────────── wire format ──

export interface RpcRequest {
  readonly id: string;
  readonly method: RequestName;
  readonly params: unknown;
}

export type RpcResponse =
  | { readonly id: string; readonly ok: true; readonly result: unknown }
  | {
      readonly id: string;
      readonly ok: false;
      readonly error: { readonly code: string; readonly message: string };
    };

export interface RpcEventMessage {
  readonly id: null;
  readonly event: CoreEvent;
}
