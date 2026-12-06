import { randomBytes } from 'node:crypto';
import type {
  BreakGate,
  BreakGateChallenge,
  BreakPolicy,
  BreakStatus,
  BreakUsageEntry,
} from '@cloak/shared';
import {
  BREAK_HARD_MAX_MS,
  CloakError,
  availableBreakMs,
  decideBreak,
  earnedBreakMs,
} from '@cloak/shared';
import type { MonotonicClock } from '../clock/monotonic-clock.js';
import type { WallClock } from '../clock/wall-clock.js';

/**
 * The break clock.
 *
 * What this owns is one number: how much of the session's elapsed time was spent
 * on breaks. The engine subtracts it, so the countdown stops while a break runs
 * and picks up exactly where it left off afterwards. Nothing here touches
 * enforcement, deliberately: this class has no reference to an `Enforcer` and
 * never will, the same way `SessionMachine` has no timers or I/O. `start()`
 * returning and `tick()` reporting a break just ended are both the seam a
 * relieving break (parity plan phase 12) re-applies enforcement from — but the
 * re-apply call itself belongs to `SessionEngine`, which is the one place that
 * already holds both this clock and the enforcer. See `startBreak`/`endBreak`/
 * `tick` in `service/session-engine.ts` and `reliefPlanFor` in
 * `service/enforcer.ts`.
 *
 * ## Two clocks, used in opposite directions
 *
 * A break has two jobs that fail in different directions, so it reads two clocks
 * and uses a different one for each:
 *
 *  - **When does the break end?** On `max(monotonic, wall)`. Whichever clock
 *    says more time has passed wins, so winding the system clock forward ends
 *    the break early. Ending early returns the machine to a working session,
 *    which is the fail-closed direction here.
 *
 *  - **How much time is credited back?** On `min(monotonic, wall)`, floored at
 *    zero. The stingier clock wins, so winding forward buys no extra session
 *    time and winding backward buys none either.
 *
 * Put together: a fifteen-minute break plus twenty minutes of clock-winding ends
 * immediately and credits almost nothing. There is no arrangement of the system
 * clock that turns a break into free session time, which is the only thing worth
 * defending here. Compare `ElapsedTracker`, which credits `min(wall, uptime)`
 * across a gap for the same reason.
 *
 * A **pending start gate** (parity plan phase 12b) reads its own elapsed time
 * the *other* way from an active break's progress: `min(monotonic, wall)`, the
 * same polarity break *credit* uses, not the polarity break *progress* uses.
 * The threat a delay gate defends against is someone winding the clock forward
 * to skip the friction — the opposite of an active break, where the failure
 * worth resisting is a break that never ends. So a wound-forward clock buys no
 * faster gate clearance, the same way it buys no extra credit.
 *
 * ## Across a restart
 *
 * A break survives the service being killed. What it does not do is credit the
 * time the service was not running: the live segment is re-anchored on resume and
 * whatever accrued before is kept, so a reboot mid-break credits zero for the gap
 * — the same answer `ElapsedTracker` gives, and for the same reason. A pending
 * gate survives a restart the same way.
 */

/** The break currently running, if any. */
export interface ActiveBreak {
  readonly plannedMs: number;
  /** For display only. Never used to measure anything. */
  readonly startedAtWallClock: number;
  /** Credit finalised by earlier segments of this same break, across restarts. */
  readonly accruedMs: number;
  readonly segmentMonotonicStart: number;
  readonly segmentWallStart: number;
}

/**
 * A break requested but not yet running, waiting on its `BreakGate` — parity
 * plan phase 12b. Mutually exclusive with `ActiveBreak`: a break is either
 * not running, pending a gate, or active, never two of those at once.
 */
export interface PendingBreak {
  /** Already trimmed to what was available at the moment it was requested. */
  readonly requestedMs: number;
  /** Frozen copy of the gate that armed this — always `delay` or `randomText`. */
  readonly gate: BreakGate;
  /** The text to retype, for a `randomText` gate. Null otherwise. */
  readonly challenge: string | null;
  /** Elapsed-since-armed finalised by earlier segments, across restarts. */
  readonly accruedMs: number;
  readonly segmentMonotonicStart: number;
  readonly segmentWallStart: number;
}

/** Everything about breaks that has to survive a restart. */
export interface BreakState {
  /** Credit from breaks that have finished. */
  readonly usedMs: number;
  readonly breaksTaken: number;
  /** Worked time at the moment the last break ended. Drives the cooldown. */
  readonly lastEndedAtWorkedMs: number;
  readonly active: ActiveBreak | null;
  readonly pending: PendingBreak | null;
  /** What `allowance`/`reward` read to answer "how much, how recently". */
  readonly usageLog: readonly BreakUsageEntry[];
}

export const EMPTY_BREAK_STATE: BreakState = Object.freeze({
  usedMs: 0,
  breaksTaken: 0,
  lastEndedAtWorkedMs: 0,
  active: null,
  pending: null,
  usageLog: [],
});

/**
 * The ledger is capped rather than time-windowed, deliberately: the longest
 * window any `BreakSpec` reads is a policy choice with no fixed ceiling, so
 * a length cap that always terminates is the simpler invariant to keep, and
 * `minBreakMs`/`cooldownMs` already bound how fast entries can accumulate in
 * any realistic session.
 */
const MAX_USAGE_LOG_ENTRIES = 500;

export interface BreakTimerOptions {
  readonly policy: BreakPolicy;
  readonly monotonic: MonotonicClock;
  readonly wall: WallClock;
  readonly state?: BreakState | undefined;
}

export class BreakTimer {
  readonly #policy: BreakPolicy;
  readonly #monotonic: MonotonicClock;
  readonly #wall: WallClock;

  #usedMs: number;
  #breaksTaken: number;
  #lastEndedAtWorkedMs: number;
  #active: ActiveBreak | null;
  #pending: PendingBreak | null;
  #usageLog: readonly BreakUsageEntry[];

  constructor(options: BreakTimerOptions) {
    this.#policy = options.policy;
    this.#monotonic = options.monotonic;
    this.#wall = options.wall;
    const state = options.state ?? EMPTY_BREAK_STATE;
    this.#usedMs = Math.max(0, state.usedMs);
    this.#breaksTaken = Math.max(0, state.breaksTaken);
    this.#lastEndedAtWorkedMs = Math.max(0, state.lastEndedAtWorkedMs);
    this.#usageLog = state.usageLog;
    // Re-anchor the live segment(s) on this process's clocks. The previous
    // run's monotonic readings mean nothing here, and its wall reading is not
    // to be trusted, so only `accruedMs` carries over — for whichever of
    // `active`/`pending` is actually set; never both.
    this.#active =
      state.active === null
        ? null
        : {
            plannedMs: state.active.plannedMs,
            startedAtWallClock: state.active.startedAtWallClock,
            accruedMs: Math.max(0, state.active.accruedMs),
            segmentMonotonicStart: this.#monotonic.nowMs(),
            segmentWallStart: this.#wall.now(),
          };
    this.#pending =
      state.pending === null || this.#active !== null
        ? null
        : {
            requestedMs: state.pending.requestedMs,
            gate: state.pending.gate,
            challenge: state.pending.challenge,
            accruedMs: Math.max(0, state.pending.accruedMs),
            segmentMonotonicStart: this.#monotonic.nowMs(),
            segmentWallStart: this.#wall.now(),
          };
  }

  get active(): boolean {
    return this.#active !== null;
  }

  /** A break has been requested and is waiting on its start gate. */
  get pending(): boolean {
    return this.#pending !== null;
  }

  /**
   * Total break time credited so far, including the break in progress.
   *
   * This is the number the engine subtracts from elapsed time, and it is also
   * exactly how far the session's end has moved later.
   */
  get creditedMs(): number {
    return this.#usedMs + (this.#active === null ? 0 : this.#creditOf(this.#active));
  }

  /** The persistable form. */
  state(): BreakState {
    return {
      usedMs: this.#usedMs,
      breaksTaken: this.#breaksTaken,
      lastEndedAtWorkedMs: this.#lastEndedAtWorkedMs,
      usageLog: this.#usageLog,
      active:
        this.#active === null
          ? null
          : {
              ...this.#active,
              // Fold the live segment into `accruedMs` before writing, so a
              // process that never gets to run again does not lose it.
              accruedMs: this.#creditOf(this.#active),
              segmentMonotonicStart: this.#monotonic.nowMs(),
              segmentWallStart: this.#wall.now(),
            },
      pending:
        this.#pending === null
          ? null
          : {
              ...this.#pending,
              accruedMs: this.#pendingElapsedMs(this.#pending),
              segmentMonotonicStart: this.#monotonic.nowMs(),
              segmentWallStart: this.#wall.now(),
            },
    };
  }

  /**
   * Requests a break, or explains why not.
   *
   * The request is trimmed to what has been earned rather than refused for being
   * too long: being handed seven minutes when you asked for ten is a better
   * answer than being told no. `sessions` and `pomodoro` ignore the request
   * entirely and grant their own fixed length — see `decideBreak`.
   *
   * Returns `null` when the break started immediately (`gate: { kind: 'none'
   * }`, true of every break before phase 12b). Otherwise the break is armed as
   * `pending` and the returned challenge is what the caller shows —
   * `confirmGate` or `promotePendingIfDue` is what actually starts it.
   */
  start(requestedMs: number, sessionElapsedMs: number): BreakGateChallenge | null {
    const status = this.status(sessionElapsedMs);
    const decision = decideBreak(
      this.#policy,
      {
        active: status.active,
        workedMs: status.workedMs,
        usedMs: status.usedMs,
        sinceLastBreakMs: status.sinceLastBreakMs,
        breaksTaken: status.breaksTaken,
        usageLog: this.#usageLog,
      },
      requestedMs,
    );
    if (!decision.ok) throw new CloakError('E_BREAK_REFUSED', decision.reason);

    const gate = this.#policy.gate;
    if (gate.kind === 'none') {
      this.#activate(decision.durationMs, sessionElapsedMs);
      return null;
    }

    const challenge = gate.kind === 'randomText' ? randomChallenge(gate.length) : null;
    this.#pending = {
      requestedMs: decision.durationMs,
      gate,
      challenge,
      accruedMs: 0,
      segmentMonotonicStart: this.#monotonic.nowMs(),
      segmentWallStart: this.#wall.now(),
    };
    return {
      kind: gate.kind,
      challenge,
      remainingMs: gate.kind === 'delay' ? gate.delayMs : null,
    };
  }

  /**
   * Clears a `randomText` gate and starts the break it was guarding.
   *
   * Refused with `E_NO_PENDING_BREAK` when nothing is waiting, and with
   * `E_BREAK_GATE_WRONG_TEXT` for a mismatch — the pending gate stays armed
   * either way, so a wrong attempt costs nothing but a retry. Calling this
   * while a `delay` gate is pending is also refused: that gate clears itself,
   * on its own schedule, via `promotePendingIfDue`.
   */
  confirmGate(text: string | undefined, sessionElapsedMs: number): void {
    const pending = this.#pending;
    if (pending === null) {
      throw new CloakError('E_NO_PENDING_BREAK', 'No break is waiting to be confirmed.');
    }
    if (pending.gate.kind !== 'randomText') {
      throw new CloakError(
        'E_NO_PENDING_BREAK',
        'This break is not waiting on a retyped challenge.',
      );
    }
    if (text !== pending.challenge) {
      throw new CloakError(
        'E_BREAK_GATE_WRONG_TEXT',
        'That does not match — try typing it again.',
      );
    }
    this.#pending = null;
    this.#activate(pending.requestedMs, sessionElapsedMs);
  }

  /**
   * Starts a pending `delay`-gated break once its wait has elapsed. Call on
   * the session tick, alongside `tick()`. Returns true only on the tick that
   * started it, the same one-shot shape `tick()` uses for ending a break.
   */
  promotePendingIfDue(sessionElapsedMs: number): boolean {
    const pending = this.#pending;
    if (pending === null || pending.gate.kind !== 'delay') return false;
    if (this.#pendingElapsedMs(pending) < pending.gate.delayMs) return false;
    this.#pending = null;
    this.#activate(pending.requestedMs, sessionElapsedMs);
    return true;
  }

  /**
   * Ends a running break early, or cancels a pending gate. Harmless when
   * neither is happening.
   */
  end(sessionElapsedMs: number): void {
    if (this.#pending !== null) {
      // A gate that was never cleared credits nothing — the break never ran.
      this.#pending = null;
      return;
    }
    const active = this.#active;
    if (active === null) return;
    const credit = this.#creditOf(active);
    this.#usedMs += credit;
    this.#breaksTaken++;
    this.#active = null;
    this.#lastEndedAtWorkedMs = Math.max(0, sessionElapsedMs - this.#usedMs);
    this.#usageLog = appendUsage(this.#usageLog, {
      atWorkedMs: this.#lastEndedAtWorkedMs,
      ms: credit,
    });
  }

  /**
   * Ends the break if its time is up. Call on the session tick.
   *
   * Returns true only on the tick that ended it, so the caller can log or notify
   * once rather than every second afterwards.
   */
  tick(sessionElapsedMs: number): boolean {
    const active = this.#active;
    if (active === null) return false;
    if (this.#progressOf(active) < active.plannedMs) return false;
    this.end(sessionElapsedMs);
    return true;
  }

  /** The read model, derived rather than stored, so it cannot drift. */
  status(sessionElapsedMs: number): BreakStatus {
    const active = this.#active;
    const usedMs = this.creditedMs;
    const workedMs = Math.max(0, sessionElapsedMs - usedMs);
    const sinceLastBreakMs =
      this.#breaksTaken === 0
        ? workedMs
        : Math.max(0, workedMs - this.#lastEndedAtWorkedMs);

    const accounting = {
      workedMs,
      usedMs,
      sinceLastBreakMs,
      breaksTaken: this.#breaksTaken,
      usageLog: this.#usageLog,
    };
    const decision = decideBreak(
      this.#policy,
      { active: active !== null, ...accounting },
      this.#policy.minBreakMs,
    );

    const pending = this.#pending;
    return {
      enabled: this.#policy.enabled,
      active: active !== null,
      plannedMs: active?.plannedMs ?? 0,
      remainingMs:
        active === null ? 0 : Math.max(0, active.plannedMs - this.#progressOf(active)),
      startedAtWallClock: active?.startedAtWallClock ?? null,
      usedMs,
      earnedMs: earnedBreakMs(this.#policy, workedMs),
      availableMs: availableBreakMs(this.#policy, accounting),
      breaksTaken: this.#breaksTaken,
      sinceLastBreakMs,
      workedMs,
      blockedReason: decision.ok ? null : decision.reason,
      pendingGate:
        pending === null
          ? null
          : {
              kind: pending.gate.kind,
              challenge: pending.challenge,
              remainingMs:
                pending.gate.kind === 'delay'
                  ? Math.max(0, pending.gate.delayMs - this.#pendingElapsedMs(pending))
                  : null,
            },
    };
  }

  /** How far through the break we are. `max` of the two clocks — ends earlier. */
  #progressOf(active: ActiveBreak): number {
    const mono = Math.max(0, this.#monotonic.nowMs() - active.segmentMonotonicStart);
    const wall = this.#wall.now() - active.segmentWallStart;
    return active.accruedMs + Math.max(mono, wall);
  }

  /** How much time to give back. `min` of the two clocks — credits less. */
  #creditOf(active: ActiveBreak): number {
    const mono = Math.max(0, this.#monotonic.nowMs() - active.segmentMonotonicStart);
    const wall = this.#wall.now() - active.segmentWallStart;
    const segment = Math.max(0, Math.min(mono, wall));
    return Math.min(active.accruedMs + segment, active.plannedMs);
  }

  /**
   * How long a pending gate has been waiting. `min` of the two clocks — the
   * opposite polarity from `#progressOf`, because the threat here is skipping
   * the friction by winding the clock forward, not a break that never ends.
   * See the module doc comment.
   */
  #pendingElapsedMs(pending: PendingBreak): number {
    const mono = Math.max(0, this.#monotonic.nowMs() - pending.segmentMonotonicStart);
    const wall = this.#wall.now() - pending.segmentWallStart;
    return pending.accruedMs + Math.max(0, Math.min(mono, wall));
  }

  #activate(plannedMs: number, _sessionElapsedMs: number): void {
    this.#active = {
      // The hard ceiling is applied here as well as in the policy validator,
      // because this is the last place the number passes through before it starts
      // counting, and a maximum that only exists in a validator is one
      // unvalidated path away from not existing.
      plannedMs: Math.min(plannedMs, BREAK_HARD_MAX_MS),
      startedAtWallClock: this.#wall.now(),
      accruedMs: 0,
      segmentMonotonicStart: this.#monotonic.nowMs(),
      segmentWallStart: this.#wall.now(),
    };
  }
}

/** Keeps the ledger from growing without bound — see `MAX_USAGE_LOG_ENTRIES`. */
function appendUsage(
  log: readonly BreakUsageEntry[],
  entry: BreakUsageEntry,
): readonly BreakUsageEntry[] {
  const next = [...log, entry];
  return next.length > MAX_USAGE_LOG_ENTRIES ? next.slice(-MAX_USAGE_LOG_ENTRIES) : next;
}

/**
 * A string to retype exactly, for a `randomText` gate.
 *
 * Alphanumeric only, and excludes the characters people most often misread at
 * a glance (`0`/`O`, `1`/`l`/`I`) — the gate is meant to cost a moment of
 * attention, not a squint at the font.
 */
const CHALLENGE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function randomChallenge(length: number): string {
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CHALLENGE_ALPHABET[bytes[i]! % CHALLENGE_ALPHABET.length];
  }
  return out;
}

/** Reads a break state off disk, where it is untrusted until proven otherwise. */
export function parseBreakState(raw: unknown): BreakState | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (typeof o['usedMs'] !== 'number' || typeof o['breaksTaken'] !== 'number') {
    return null;
  }
  const activeRaw = o['active'];
  let active: ActiveBreak | null = null;
  if (activeRaw !== null && typeof activeRaw === 'object') {
    const a = activeRaw as Record<string, unknown>;
    if (typeof a['plannedMs'] === 'number' && typeof a['accruedMs'] === 'number') {
      active = {
        // Clamped on the way in as well as on the way out: a hand-edited state
        // file claiming a four-hour break is the exact thing the seal exists to
        // catch, and the exact thing to survive if the seal ever does not.
        plannedMs: Math.max(0, Math.min(a['plannedMs'], BREAK_HARD_MAX_MS)),
        startedAtWallClock:
          typeof a['startedAtWallClock'] === 'number' ? a['startedAtWallClock'] : 0,
        accruedMs: Math.max(0, a['accruedMs']),
        segmentMonotonicStart: 0,
        segmentWallStart: 0,
      };
    }
  }

  let pending: PendingBreak | null = null;
  // Never trusted alongside an active break — only one may be running, and an
  // `active` block already proved valid above wins.
  const pendingRaw = active === null ? o['pending'] : null;
  if (pendingRaw !== null && typeof pendingRaw === 'object') {
    const p = pendingRaw as Record<string, unknown>;
    const gate = p['gate'];
    if (
      typeof p['requestedMs'] === 'number' &&
      typeof p['accruedMs'] === 'number' &&
      gate !== null &&
      typeof gate === 'object' &&
      (gate as Record<string, unknown>)['kind'] === 'delay' &&
      typeof (gate as Record<string, unknown>)['delayMs'] === 'number'
    ) {
      pending = {
        requestedMs: Math.max(0, Math.min(p['requestedMs'], BREAK_HARD_MAX_MS)),
        gate: gate as BreakGate,
        challenge: null,
        accruedMs: Math.max(0, p['accruedMs']),
        segmentMonotonicStart: 0,
        segmentWallStart: 0,
      };
    } else if (
      typeof p['requestedMs'] === 'number' &&
      typeof p['accruedMs'] === 'number' &&
      gate !== null &&
      typeof gate === 'object' &&
      (gate as Record<string, unknown>)['kind'] === 'randomText' &&
      typeof p['challenge'] === 'string'
    ) {
      pending = {
        requestedMs: Math.max(0, Math.min(p['requestedMs'], BREAK_HARD_MAX_MS)),
        gate: gate as BreakGate,
        challenge: p['challenge'],
        accruedMs: Math.max(0, p['accruedMs']),
        segmentMonotonicStart: 0,
        segmentWallStart: 0,
      };
    }
  }

  const usageLogRaw = o['usageLog'];
  const usageLog: BreakUsageEntry[] = [];
  if (Array.isArray(usageLogRaw)) {
    for (const entry of usageLogRaw) {
      if (
        entry !== null &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>)['atWorkedMs'] === 'number' &&
        typeof (entry as Record<string, unknown>)['ms'] === 'number'
      ) {
        const e = entry as Record<string, unknown>;
        usageLog.push({
          atWorkedMs: Math.max(0, e['atWorkedMs'] as number),
          ms: Math.max(0, e['ms'] as number),
        });
      }
    }
  }

  return {
    usedMs: Math.max(0, o['usedMs']),
    breaksTaken: Math.max(0, o['breaksTaken']),
    lastEndedAtWorkedMs:
      typeof o['lastEndedAtWorkedMs'] === 'number'
        ? Math.max(0, o['lastEndedAtWorkedMs'])
        : 0,
    active,
    pending,
    usageLog,
  };
}
