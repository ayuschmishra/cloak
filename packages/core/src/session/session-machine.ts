import {
  IllegalTransitionError,
  SessionFrozenError,
  isEnforcing,
  isMutable,
  type ProtectionHealth,
  type SessionEvent,
  type SessionSnapshot,
  type SessionState,
} from '@cloak/shared';

/**
 * The session lifecycle, as a table.
 *
 * The important property is a negative one: there is no edge from `locked` back
 * to `configuring`. Design rule R5 — "a locked session cannot be weakened" — is
 * therefore a property of this table rather than a check the UI is trusted to
 * perform. A session can only become editable again by genuinely ending, via
 * `completing`.
 *
 * The `unlocking` row was deleted in parity plan phase 8.4 along with the
 * emergency unlock. What replaced it is not another row: the 48-hour reset runs
 * outside the session (`reset/master-reset.ts`) and appears here only as
 * `MASTER_RESET`, the edge it takes on the way out. A countdown therefore has no
 * effect on what a session may do, which is the property design rule R9 needs —
 * a reset in progress cannot be a state the session has to be compatible with,
 * because it is not a state at all.
 */
const TRANSITIONS: Readonly<
  Record<SessionState, Readonly<Partial<Record<SessionEvent, SessionState>>>>
> = Object.freeze({
  idle: { CONFIGURE: 'configuring' },
  configuring: { COMMIT: 'committed', CANCEL: 'idle' },
  committed: { ARM: 'locked', CANCEL: 'idle', ARM_FAILED: 'failed' },
  // Three ways out, and the table is where that promise is kept. EXPIRE is the
  // session running its course; STOP_CODE is the everyday door (see
  // shared/types/stop-code.ts); MASTER_RESET is the guaranteed one, for the user
  // who no longer has the code. All three land in `completing`, because however a
  // session ends, the restrictions come off the same way.
  locked: { EXPIRE: 'completing', STOP_CODE: 'completing', MASTER_RESET: 'completing' },
  completing: { RESTORED: 'idle', RESTORE_FAILED: 'failed' },
  // `MASTER_RESET` out of `failed` as well, and this is the edge that matters
  // most. `failed` is where a session lands when restore did not work — the state
  // a user is in when something has genuinely gone wrong — so it is exactly the
  // state from which the guaranteed exit must still be reachable. A reset that
  // worked everywhere except where it was needed would not be a guarantee.
  failed: { RETRY_RESTORE: 'completing', MASTER_RESET: 'completing' },
});

/** Operations the core refuses outright while a session is locked. */
/**
 * Operations the core refuses outright while a session is locked.
 *
 * `pauseSession` here means pausing *enforcement*, and it is still refused —
 * unconditionally, including during a relieving break, which is not the same
 * thing (see below).
 *
 * Starting or ending a break is deliberately not in this list, and that
 * conclusion had to be revisited once relief (parity plan phase 12) made a
 * break able to open real restrictions rather than only pause the countdown.
 * It survived the reconsideration, for a reason worth stating rather than
 * assuming: everything else in this list is refused because it would let the
 * machine be changed **while locked**, by someone standing in front of it
 * deciding in the moment. `breaks.relief` is not decided in the moment — it is
 * a policy field, frozen into the snapshot at commit exactly like the
 * lockdown level `setLockdownLevel` above refuses to change mid-session.
 * `break.start` cannot open anything the frozen policy did not already commit
 * to opening; it can only exercise a capability granted before the lock, the
 * same way `stop.submitCode` can only exercise the exit the policy already
 * requires be configured. A weakening operation is one that lets a locked
 * session become a different, easier session than the one that was committed
 * to; a relieving break is the committed session, running exactly as
 * configured. See `shared/types/breaks.ts` and `ipc/contract.ts`'s doc
 * comment on `break.start`/`break.end` for the rest of this argument.
 */
export const WEAKENING_OPERATIONS = [
  'endSession',
  'modifyPolicy',
  'extendSession',
  'shortenSession',
  'pauseSession',
  'setLockdownLevel',
] as const;

export type WeakeningOperation = (typeof WEAKENING_OPERATIONS)[number];

export interface SessionMachineListener {
  (next: SessionState, previous: SessionState, event: SessionEvent): void;
}

/**
 * Holds the current session state and the snapshot it is enforcing.
 *
 * Deliberately has no timers, no I/O and no knowledge of enforcement — it is the
 * part of the system that must be obviously correct, so everything else is pushed out.
 */
export class SessionMachine {
  #state: SessionState = 'idle';
  #snapshot: SessionSnapshot | null = null;
  #protection: ProtectionHealth = 'healthy';
  readonly #listeners = new Set<SessionMachineListener>();

  get state(): SessionState {
    return this.#state;
  }

  get snapshot(): SessionSnapshot | null {
    return this.#snapshot;
  }

  get protection(): ProtectionHealth {
    return this.#protection;
  }

  /** True while OS restrictions are applied and must remain applied. */
  get enforcing(): boolean {
    return isEnforcing(this.#state);
  }

  onTransition(listener: SessionMachineListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Applies an event.
   *
   * Throws `IllegalTransitionError` for any edge the table does not contain, rather
   * than ignoring it. A silently-dropped event here would be a session that thinks
   * it is locked while nothing is enforced.
   */
  dispatch(event: SessionEvent): SessionState {
    const next = TRANSITIONS[this.#state][event];
    if (next === undefined) {
      throw new IllegalTransitionError(this.#state, event);
    }

    // Validate before mutating: entering `committed` with no snapshot would mean
    // a session that believes it is armed with nothing to enforce.
    if (event === 'COMMIT' && this.#snapshot === null) {
      throw new IllegalTransitionError(
        this.#state,
        'COMMIT (no snapshot attached — call attachSnapshot first)',
      );
    }

    const previous = this.#state;
    this.#state = next;

    if (next === 'idle') {
      this.#snapshot = null;
      this.#protection = 'healthy';
    }

    for (const listener of this.#listeners) listener(next, previous, event);
    return next;
  }

  /** True if the event would be accepted right now. */
  can(event: SessionEvent): boolean {
    return TRANSITIONS[this.#state][event] !== undefined;
  }

  /** Every event legal from the current state — used by the UI to enable controls. */
  legalEvents(): readonly SessionEvent[] {
    return Object.keys(TRANSITIONS[this.#state]) as SessionEvent[];
  }

  /**
   * Attaches the frozen snapshot the session will enforce.
   * Only possible while the policy is still mutable — see design rule R5.
   */
  attachSnapshot(snapshot: SessionSnapshot): void {
    if (!isMutable(this.#state)) {
      throw new SessionFrozenError('attachSnapshot');
    }
    this.#snapshot = snapshot;
  }

  /**
   * The authority check that every weakening RPC passes through.
   *
   * Unconditional: there is no administrator flag, no debug mode and no override
   * parameter. If the user needs out, the stop code and the 48-hour reset are the
   * ways, and neither of them is one of these operations — which is why a strict
   * check here does not conflict with design rules R1 and R9.
   */
  assertOperationPermitted(operation: WeakeningOperation): void {
    if (this.#state === 'locked') {
      throw new SessionFrozenError(operation);
    }
  }

  /** Records enforcement health. Never changes state — degradation is not an exit. */
  setProtection(health: ProtectionHealth): void {
    this.#protection = health;
  }

  /**
   * Rebuilds a machine from persisted state after a crash or reboot.
   * Restoring straight into `locked` is what stops a reboot being an escape hatch.
   */
  static restore(
    state: SessionState,
    snapshot: SessionSnapshot | null,
    protection: ProtectionHealth = 'unknown',
  ): SessionMachine {
    const m = new SessionMachine();
    m.#state = state;
    m.#snapshot = snapshot;
    m.#protection = protection;
    return m;
  }
}
