import type { StopCodeKind, StopCodeStatus } from '@cloak/shared';
import { CloakError, backoffForAttempt, validateStopCode } from '@cloak/shared';
import type { MonotonicClock } from '../clock/monotonic-clock.js';
import { hashPassword, verifyPassword, type PasswordHash } from './password.js';

/**
 * The stop code, on the core side.
 *
 * The rules it enforces are short:
 *
 *  - The code is never stored, only its scrypt hash.
 *  - Wrong codes cost time, on the monotonic clock, so the wait cannot be skipped
 *    by opening the date and time settings.
 *  - The wait tops out at a minute and never becomes a lockout. Even if it did,
 *    the 48-hour reset would still be there — but a rule that needs a second rule
 *    to stay safe is not a rule worth writing (design rule R1).
 *  - Clearing the code requires the code. Otherwise anyone who walks up to an
 *    unlocked machine could remove the owner's easy way out of their own session.
 *    {@link forget} is the one exception, and it is the reset's — see there.
 *
 * What it deliberately does not do is defend against an Administrator. Someone
 * with those rights can stop the service, which Cloak documents as a recovery
 * path rather than treating as an attack (design rule R6).
 */

export interface StoredStopCode {
  readonly hash: PasswordHash;
  readonly kind: StopCodeKind;
  readonly setAtWallClock: number;
}

export interface StopCodeGuardOptions {
  readonly clock: MonotonicClock;
  readonly stored?: StoredStopCode | null | undefined;
}

export class StopCodeGuard {
  readonly #clock: MonotonicClock;
  #stored: StoredStopCode | null;
  #failedAttempts = 0;
  #lockedUntilMonotonic = 0;

  constructor(options: StopCodeGuardOptions) {
    this.#clock = options.clock;
    this.#stored = options.stored ?? null;
  }

  get configured(): boolean {
    return this.#stored !== null;
  }

  get stored(): StoredStopCode | null {
    return this.#stored;
  }

  get lockoutRemainingMs(): number {
    return Math.max(0, this.#lockedUntilMonotonic - this.#clock.nowMs());
  }

  status(): StopCodeStatus {
    return {
      configured: this.#stored !== null,
      kind: this.#stored?.kind ?? null,
      setAtWallClock: this.#stored?.setAtWallClock ?? null,
      failedAttempts: this.#failedAttempts,
      lockoutRemainingMs: this.lockoutRemainingMs,
    };
  }

  /**
   * Sets or replaces the code.
   *
   * Hashing is the caller's cost to pay — scrypt takes roughly 100ms — and it
   * happens here rather than in the RPC layer so there is exactly one place that
   * knows a stop code is hashed at all.
   */
  set(code: string, kind: StopCodeKind, nowWallClock: number): StoredStopCode {
    const problem = validateStopCode(code, kind);
    if (problem !== null) throw new CloakError('E_BAD_STOP_CODE', problem);
    const stored: StoredStopCode = {
      hash: hashPassword(code),
      kind,
      setAtWallClock: nowWallClock,
    };
    this.#stored = stored;
    this.#reset();
    return stored;
  }

  /** Removes the code. Requires the current one. */
  clear(code: string): void {
    this.#requireAccepted(code);
    this.#stored = null;
    this.#reset();
  }

  /**
   * Removes the code without it. The 48-hour reset's, and nothing else's.
   *
   * This is the one hole in "clearing the code requires the code", and it is
   * there because the reset exists for the user who no longer has it. A reset
   * that ended the session but left an unknown code in place would hand them a
   * machine they still could not start a session on without going through
   * another two days — so it would not have reset anything.
   *
   * What makes it safe is not a check in here but the two days in front of it.
   * Anyone who can call this has waited out the full 48 hours of credited time in
   * plain view of the interface, which is a worse attack than walking up to the
   * unlocked machine and using it.
   */
  forget(): void {
    this.#stored = null;
    this.#reset();
  }

  /**
   * Checks a code, charging for a wrong one.
   *
   * Throws rather than returning false, because every caller has to distinguish
   * "wrong" from "too soon, wait 30 seconds" and a boolean cannot carry that.
   */
  verify(code: string): void {
    this.#requireAccepted(code);
    this.#reset();
  }

  #requireAccepted(code: string): void {
    const stored = this.#stored;
    if (stored === null) {
      throw new CloakError(
        'E_NO_STOP_CODE',
        'No stop code is set. Use the 48-hour reset to end this session.',
      );
    }
    const wait = this.lockoutRemainingMs;
    if (wait > 0) {
      throw new CloakError(
        'E_STOP_CODE_LOCKED_OUT',
        `Too many wrong attempts. Try again in ${String(Math.ceil(wait / 1000))}s, ` +
          `or start the 48-hour reset.`,
      );
    }
    if (!verifyPassword(code, stored.hash)) {
      this.#failedAttempts++;
      this.#lockedUntilMonotonic =
        this.#clock.nowMs() + backoffForAttempt(this.#failedAttempts);
      throw new CloakError(
        'E_WRONG_STOP_CODE',
        stored.kind === 'pin'
          ? 'That PIN is not correct.'
          : 'That passphrase is not correct.',
      );
    }
  }

  #reset(): void {
    this.#failedAttempts = 0;
    this.#lockedUntilMonotonic = 0;
  }
}
