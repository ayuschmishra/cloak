import type { Policy } from './policy.js';

/**
 * Session lifecycle.
 *
 *   idle ──configure──▶ configuring ──commit──▶ committed ──arm──▶ locked
 *     ▲                      │                      │                │
 *     │                   cancel                 cancel         expire, stop-code
 *     │                      │                      │            or master-reset
 *     │                      ▼                      ▼                │
 *     │                    idle                   idle               ▼
 *     └──────────── idle ◀──restored── completing ◀─────────────────┘
 *                                          │           ▲
 *                                    restore-failed    │ retry, or master-reset
 *                                          ▼           │
 *                                        failed ───────┘
 *
 * `locked → configuring` is not an edge. That is design rule R5 expressed in the
 * transition table rather than checked by the UI.
 *
 * **There is no `unlocking` state any more.** It sat beside `locked`, reached by
 * `REQUEST_UNLOCK` while the emergency hold ran, and it went with the unlock in
 * parity plan phase 8.4. The 48-hour reset that replaced it needs no state of its
 * own: the countdown lives in its own file, outside the session entirely, and
 * only touches this table at the moment it completes — the single `MASTER_RESET`
 * edge above, out of `locked` and out of `failed`. Having no state is the
 * property that matters: there is nothing about a session that a reset has to be
 * compatible with, so no session can make the reset unavailable. Design rule R9.
 */
export const SESSION_STATES = [
  'idle',
  'configuring',
  'committed',
  'locked',
  'completing',
  'failed',
] as const;

export type SessionState = (typeof SESSION_STATES)[number];

/** States in which OS restrictions are applied and must stay applied. */
export const ENFORCING_STATES: ReadonlySet<SessionState> = new Set<SessionState>([
  'locked',
  'failed',
]);

export function isEnforcing(state: SessionState): boolean {
  return ENFORCING_STATES.has(state);
}

/** States in which the policy may still be edited. */
export function isMutable(state: SessionState): boolean {
  return state === 'idle' || state === 'configuring';
}

export const SESSION_EVENTS = [
  'CONFIGURE',
  'COMMIT',
  'CANCEL',
  'ARM',
  'ARM_FAILED',
  'EXPIRE',
  'STOP_CODE',
  /**
   * The 48-hour reset finished its countdown and is ending the session.
   *
   * Its own event rather than a reuse of `EXPIRE` or `STOP_CODE`, because the
   * three are different facts about what happened and the history says so: a
   * session that ran its course, one ended with the code, and one the user waited
   * two days to be let out of. Folding it into either would make the record lie.
   */
  'MASTER_RESET',
  'RESTORED',
  'RESTORE_FAILED',
  'RETRY_RESTORE',
] as const;

export type SessionEvent = (typeof SESSION_EVENTS)[number];

/**
 * An outcome a session can still end with.
 *
 * `stopped` and the retired `emergency-unlocked` are kept apart on purpose. Both
 * are early exits, but they say different things when you look back at a month
 * of them: one is "I had my code and used it", the other is "I sat through the
 * hold". A single bucket would hide the distinction the two doors existed to
 * create — and collapsing history into one after the fact would rewrite what the
 * user actually did.
 *
 * `cancelled` is the master reset's outcome, and until phase 8.4 nothing wrote
 * it. It reads as "this session was ended by something other than the user's own
 * code", which is exactly what waiting out 48 hours is — and it aggregates into
 * `endedEarly`, where a reset belongs.
 */
export type WritableSessionOutcome = 'completed' | 'stopped' | 'cancelled' | 'failed';

/**
 * An outcome no new session can produce, kept because old ones did.
 *
 * `emergency-unlocked` was the outcome of the emergency unlock, retired in parity
 * plan phase 8. Deleting it from the union would be the easy move and the wrong
 * one: a history file written before the update still contains
 * `session-emergency-unlocked` lines, and a build that cannot name that outcome
 * reads them as unparseable. The user's weekly totals would quietly shrink, and
 * the sessions they sat a twenty-minute hold to leave would vanish as though they
 * had never happened.
 *
 * So it stays readable forever, and unwritable from phase 8.4 — see
 * `RETIRED_SESSION_OUTCOMES` for how that is enforced.
 */
export type RetiredSessionOutcome = 'emergency-unlocked';

/**
 * How a session that is no longer running came to an end.
 *
 * The full set, writable and retired together. This is the type for *reading*
 * history: statistics, the history screen, anything parsing the journal. Code
 * that ends a session wants `WritableSessionOutcome`, which the compiler can use
 * to prove no new record carries a retired value.
 */
export type SessionOutcome = WritableSessionOutcome | RetiredSessionOutcome;

/**
 * The retired outcomes, at runtime.
 *
 * Exists so a validator or a test can ask the question rather than hard-coding
 * the string in a third place.
 */
export const RETIRED_SESSION_OUTCOMES: readonly RetiredSessionOutcome[] = Object.freeze([
  'emergency-unlocked',
]);

export function isRetiredOutcome(
  outcome: SessionOutcome,
): outcome is RetiredSessionOutcome {
  return (RETIRED_SESSION_OUTCOMES as readonly string[]).includes(outcome);
}

/** Confidence that the OS restrictions described by the policy are actually in force. */
export type ProtectionHealth = 'healthy' | 'degraded' | 'unknown';

/**
 * How a session was scheduled to start.
 */
export type SessionOrigin =
  | { readonly kind: 'instant'; readonly durationMs: number }
  | { readonly kind: 'until'; readonly endWallClock: number }
  | { readonly kind: 'scheduled'; readonly scheduleId: string };

/**
 * The frozen record of one session.
 *
 * Created at commit time and never modified again. Settings changed afterwards
 * apply to future sessions; they cannot reach into this object (blueprint §5).
 */
export interface SessionSnapshot {
  readonly id: string;
  readonly profileId: string | null;
  readonly profileName: string;
  readonly origin: SessionOrigin;
  /** Wall-clock timestamps, for display and history only — never for elapsed time. */
  readonly createdAtWallClock: number;
  readonly startedAtWallClock: number;
  readonly plannedEndWallClock: number;
  /** The authoritative duration. Elapsed progress is measured monotonically. */
  readonly durationMs: number;
  readonly policy: Policy;
  /** SHA-256 over the canonical serialisation of `policy`. */
  readonly policyHash: string;
  readonly frozen: true;
}

/** A session that has ended, kept for history and statistics. */
export interface SessionRecord {
  readonly snapshot: SessionSnapshot;
  readonly outcome: SessionOutcome;
  readonly endedAtWallClock: number;
  /** Measured monotonically, so clock tampering cannot inflate it. */
  readonly actualFocusedMs: number;
  readonly blockedAttempts: number;
  readonly clockAnomalies: number;
}
