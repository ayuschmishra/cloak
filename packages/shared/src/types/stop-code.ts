/**
 * The stop code — the everyday door out of a session.
 *
 * ## Why there are two doors
 *
 * A session has two exits, and both are always open:
 *
 *   1. **The stop code.** A PIN or passphrase the user sets in advance. Enter it
 *      and the session ends. Short, but it can only be *set* between sessions
 *      (`settings.setStopCode` is frozen while locked), so the commitment is made
 *      while calm rather than at the moment of temptation. This is the door
 *      almost everybody uses almost always.
 *
 *   2. **The 48-hour master reset.** The floor under the first door, for anyone
 *      who cannot remember their code. Not friction to be endured in the moment:
 *      48 hours of credited time, at most 24 of it while the machine is off, with
 *      every restriction still applied throughout.
 *
 * The user chooses their own friction, and only within the first door: set a code
 * and keep it somewhere inconvenient — written down in another room, or held by a
 * friend — and you get the classic pattern this category of tool has used for
 * years. What the user cannot choose is the second door's size, which is why
 * `SessionEngine.start` refuses to begin a session with no stop code set. A
 * session whose only exit is the two-day wait is not an exit a user consented to.
 *
 * The staged emergency unlock — a reason, an exactly-typed phrase and a hold of
 * up to two hours — was the second door until parity plan phase 8.4. It was
 * retired because it was friction that could be waited out in one sitting, which
 * made it the wrong shape for the thing it was load-bearing for.
 *
 * ## What the stop code is not
 *
 * It is not a security boundary. Anyone with Administrator on the machine can
 * stop the service, which is a documented recovery path rather than a bypass
 * (design rule R6). What the code defends against is the user's own impulse
 * twenty minutes into a session, and against a curious flatmate. Rate limiting,
 * hashing and sealing are all sized for that threat and no larger.
 */

export const STOP_CODE_KINDS = ['pin', 'passphrase'] as const;
export type StopCodeKind = (typeof STOP_CODE_KINDS)[number];

/** Digits only, so it can be typed on a numpad without looking. */
export const STOP_PIN_MIN_DIGITS = 4;
export const STOP_PIN_MAX_DIGITS = 12;
/** Anything at all, but long enough that it is not typed by accident. */
export const STOP_PASSPHRASE_MIN_LENGTH = 8;
export const STOP_CODE_MAX_LENGTH = 128;

/**
 * How long a wrong code costs, by how many wrong codes came before it.
 *
 * The first two are free: fat fingers on a numpad are not an attack, and
 * punishing them would cost somebody two days for a typo. After that it climbs,
 * and stops climbing at a minute — long enough to break a guessing rhythm, short
 * enough that it never becomes the lockout design rule R1 forbids. The 48-hour
 * reset stays available throughout, so even a permanent backoff could not trap
 * anyone; the ceiling is there because a good rule should not depend on a second
 * rule to stay safe, and because the second rule here costs 48 hours.
 */
export const STOP_CODE_BACKOFF_MS: readonly number[] = Object.freeze([
  0, 0, 5_000, 15_000, 30_000, 60_000,
]);

export function backoffForAttempt(failedAttempts: number): number {
  if (failedAttempts <= 0) return 0;
  const index = Math.min(failedAttempts, STOP_CODE_BACKOFF_MS.length) - 1;
  return STOP_CODE_BACKOFF_MS[index] ?? 0;
}

/** What the interface may know about the stop code. Never the code itself. */
export interface StopCodeStatus {
  readonly configured: boolean;
  readonly kind: StopCodeKind | null;
  readonly setAtWallClock: number | null;
  readonly failedAttempts: number;
  /** Milliseconds until another attempt is accepted. Zero when ready. */
  readonly lockoutRemainingMs: number;
}

export const NO_STOP_CODE: StopCodeStatus = Object.freeze({
  configured: false,
  kind: null,
  setAtWallClock: null,
  failedAttempts: 0,
  lockoutRemainingMs: 0,
});

/**
 * Checks a proposed code. Returns the problem in the user's words, or null.
 *
 * Pure and in `@cloak/shared` on purpose: the interface can say "four digits
 * minimum" as you type without a round trip, and the core re-checks the same
 * function before storing, so the two can never disagree about what is valid.
 */
export function validateStopCode(code: string, kind: StopCodeKind): string | null {
  if (code.length > STOP_CODE_MAX_LENGTH) {
    return `A stop code cannot be longer than ${String(STOP_CODE_MAX_LENGTH)} characters.`;
  }
  if (kind === 'pin') {
    if (!/^\d+$/.test(code)) return 'A PIN must be digits only.';
    if (code.length < STOP_PIN_MIN_DIGITS) {
      return `A PIN must be at least ${String(STOP_PIN_MIN_DIGITS)} digits.`;
    }
    if (code.length > STOP_PIN_MAX_DIGITS) {
      return `A PIN cannot be longer than ${String(STOP_PIN_MAX_DIGITS)} digits.`;
    }
    return null;
  }
  // A passphrase is trimmed before length is judged, because "        " is not a
  // passphrase, and stored untrimmed, because interior spaces are the whole point
  // of using words.
  if (code.trim().length < STOP_PASSPHRASE_MIN_LENGTH) {
    return `A passphrase must be at least ${String(STOP_PASSPHRASE_MIN_LENGTH)} characters.`;
  }
  return null;
}
