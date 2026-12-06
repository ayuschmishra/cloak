/** Base class for every error Cloak raises deliberately. */
export class CloakError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

/** An event was dispatched that the session state machine has no edge for. */
export class IllegalTransitionError extends CloakError {
  constructor(
    readonly from: string,
    readonly event: string,
  ) {
    super(
      'E_ILLEGAL_TRANSITION',
      `Cannot apply "${event}" while the session is "${from}".`,
    );
  }
}

/**
 * An RPC tried to weaken a session that is already locked.
 * This is refused server-side, unconditionally — see design rule R5.
 */
export class SessionFrozenError extends CloakError {
  constructor(readonly operation: string) {
    super(
      'E_SESSION_FROZEN',
      `"${operation}" is not permitted while a session is locked. ` +
        `Changes apply to future sessions; to end this one, use your stop code ` +
        `or the 48-hour reset.`,
    );
  }
}

/** A stored record's integrity seal did not verify. */
export class TamperedStateError extends CloakError {
  constructor(readonly detail: string) {
    super('E_TAMPERED', `Stored session state failed its integrity check: ${detail}`);
  }
}

/** A policy failed validation before it could be committed. */
export class PolicyValidationError extends CloakError {
  constructor(readonly issues: readonly string[]) {
    super('E_INVALID_POLICY', `Policy is not valid:\n  • ${issues.join('\n  • ')}`);
  }
}
