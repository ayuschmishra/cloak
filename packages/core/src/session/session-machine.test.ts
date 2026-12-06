import { describe, expect, it } from 'vitest';
import {
  IllegalTransitionError,
  SESSION_EVENTS,
  SESSION_STATES,
  SessionFrozenError,
  isEnforcing,
  type SessionEvent,
  type SessionSnapshot,
  type SessionState,
} from '@cloak/shared';
import { SessionMachine, WEAKENING_OPERATIONS } from './session-machine.js';
import { STUDY_POLICY } from '../policy/defaults.js';
import { freezePolicy } from '../policy/freeze.js';

function snapshot(): SessionSnapshot {
  const { policy, policyHash } = freezePolicy(STUDY_POLICY);
  return {
    id: 'sess-1',
    profileId: 'builtin-study',
    profileName: 'Study',
    origin: { kind: 'instant', durationMs: 25 * 60_000 },
    createdAtWallClock: 1_700_000_000_000,
    startedAtWallClock: 1_700_000_000_000,
    plannedEndWallClock: 1_700_000_000_000 + 25 * 60_000,
    durationMs: 25 * 60_000,
    policy,
    policyHash,
    frozen: true,
  };
}

/** Drives a machine to `locked` the way the service does. */
function lockedMachine(): SessionMachine {
  const m = new SessionMachine();
  m.dispatch('CONFIGURE');
  m.attachSnapshot(snapshot());
  m.dispatch('COMMIT');
  m.dispatch('ARM');
  return m;
}

/** The complete legal edge set, written out independently of the implementation. */
const LEGAL: ReadonlyArray<[SessionState, SessionEvent, SessionState]> = [
  ['idle', 'CONFIGURE', 'configuring'],
  ['configuring', 'COMMIT', 'committed'],
  ['configuring', 'CANCEL', 'idle'],
  ['committed', 'ARM', 'locked'],
  ['committed', 'CANCEL', 'idle'],
  ['committed', 'ARM_FAILED', 'failed'],
  ['locked', 'EXPIRE', 'completing'],
  // The three ways a locked session can end, and they are deliberately flat:
  // each one goes straight to `completing`. Until phase 8.4 the emergency exit
  // went `locked → unlocking → completing`, which gave the machine a fourth
  // state whose only job was to hold a countdown — and a state a session could
  // sit in while enforcing but not be `locked`. The 48-hour reset keeps its
  // countdown outside the machine entirely, so the row is an edge, not a state.
  ['locked', 'STOP_CODE', 'completing'],
  ['locked', 'MASTER_RESET', 'completing'],
  ['completing', 'RESTORED', 'idle'],
  ['completing', 'RESTORE_FAILED', 'failed'],
  ['failed', 'RETRY_RESTORE', 'completing'],
  // The reset reaches into `failed` as well, and that is the whole point of it:
  // `failed` is where a session lands when the restore itself broke, which is
  // exactly when a user needs a way out that does not go through the code that
  // just failed. Design rules R1 and R9.
  ['failed', 'MASTER_RESET', 'completing'],
];

/** Puts a machine into an arbitrary state for edge testing. */
function machineAt(state: SessionState): SessionMachine {
  return SessionMachine.restore(state, state === 'idle' ? null : snapshot());
}

describe('legal transitions', () => {
  it.each(LEGAL)('%s --%s--> %s', (from, event, to) => {
    const m = machineAt(from);
    expect(m.dispatch(event)).toBe(to);
    expect(m.state).toBe(to);
  });
});

describe('illegal transitions', () => {
  const legalKeys = new Set(LEGAL.map(([f, e]) => `${f}:${e}`));
  const illegal: Array<[SessionState, SessionEvent]> = [];
  for (const state of SESSION_STATES) {
    for (const event of SESSION_EVENTS) {
      if (!legalKeys.has(`${state}:${event}`)) illegal.push([state, event]);
    }
  }

  it('covers every state/event pair', () => {
    expect(illegal.length + LEGAL.length).toBe(
      SESSION_STATES.length * SESSION_EVENTS.length,
    );
  });

  it.each(illegal)('%s rejects %s', (state, event) => {
    const m = machineAt(state);
    // Throwing, not ignoring: a silently-dropped event would mean a session that
    // believes it is locked while nothing is actually enforced.
    expect(() => m.dispatch(event)).toThrow(IllegalTransitionError);
    expect(m.state).toBe(state);
  });
});

describe('R5 — a locked session cannot be weakened', () => {
  it('has no edge from either enforcing state back to configuring', () => {
    for (const state of ['locked', 'failed'] as const) {
      for (const event of SESSION_EVENTS) {
        const m = machineAt(state);
        try {
          const next = m.dispatch(event);
          expect(next).not.toBe('configuring');
          expect(next).not.toBe('committed');
        } catch (e) {
          expect(e).toBeInstanceOf(IllegalTransitionError);
        }
      }
    }
  });

  it('cannot reach configuring from locked without the session actually ending', () => {
    // Exhaustive breadth-first search over every event sequence up to length 8.
    // Reaching `configuring` is only permitted via `completing` — i.e. the session
    // genuinely finished, was stopped with the code, or was reset, rather than
    // weakened in place.
    const seen = new Set<string>();
    const queue: Array<{
      state: SessionState;
      passedCompleting: boolean;
      depth: number;
    }> = [{ state: 'locked', passedCompleting: false, depth: 0 }];

    while (queue.length > 0) {
      const node = queue.shift()!;
      const key = `${node.state}:${node.passedCompleting}`;
      if (seen.has(key) || node.depth > 8) continue;
      seen.add(key);

      if (node.state === 'configuring' || node.state === 'committed') {
        expect(node.passedCompleting).toBe(true);
      }

      for (const event of SESSION_EVENTS) {
        const m = machineAt(node.state);
        let next: SessionState;
        try {
          next = m.dispatch(event);
        } catch {
          continue;
        }
        queue.push({
          state: next,
          passedCompleting: node.passedCompleting || next === 'completing',
          depth: node.depth + 1,
        });
      }
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it.each(WEAKENING_OPERATIONS)('refuses %s while locked', (op) => {
    const m = lockedMachine();
    expect(() => m.assertOperationPermitted(op)).toThrow(SessionFrozenError);
  });

  it.each(WEAKENING_OPERATIONS)(
    'also refuses %s while a reset countdown could be running',
    (op) => {
      /*
       * This used to dispatch `REQUEST_UNLOCK` first, to prove the freeze
       * survived the extra state the emergency unlock introduced. There is no
       * extra state any more: a reset countdown is not something the machine
       * enters, so `locked` is `locked` for the entire two days.
       *
       * The test is kept rather than deleted because that is the claim worth
       * asserting — the freeze is a property of being locked, and nothing a
       * pending exit does to the machine can lift it. It now passes for a
       * better reason than it used to: there is no second state to get wrong.
       */
      const m = lockedMachine();
      m.setProtection('degraded');
      expect(m.state).toBe('locked');
      expect(() => m.assertOperationPermitted(op)).toThrow(SessionFrozenError);
    },
  );

  it('permits those operations once the session has ended', () => {
    const m = lockedMachine();
    m.dispatch('EXPIRE');
    m.dispatch('RESTORED');
    for (const op of WEAKENING_OPERATIONS) {
      expect(() => m.assertOperationPermitted(op)).not.toThrow();
    }
  });

  it('refuses to swap the snapshot once locked', () => {
    const m = lockedMachine();
    expect(() => m.attachSnapshot(snapshot())).toThrow(SessionFrozenError);
  });

  it('keeps the snapshot byte-identical across the whole locked phase', () => {
    const m = lockedMachine();
    const before = JSON.stringify(m.snapshot);
    m.setProtection('degraded');
    m.setProtection('healthy');
    m.setProtection('degraded');
    expect(JSON.stringify(m.snapshot)).toBe(before);
  });

  it('keeps it byte-identical through a reset that ends in a failed restore', () => {
    // The longest path a snapshot survives, and the one that matters most: the
    // reset ends the session, the restore fails, and `failed` still has to be
    // able to say what it was enforcing so a retry knows what to undo.
    const m = lockedMachine();
    const before = JSON.stringify(m.snapshot);
    m.dispatch('MASTER_RESET');
    m.dispatch('RESTORE_FAILED');
    expect(m.state).toBe('failed');
    expect(JSON.stringify(m.snapshot)).toBe(before);
  });
});

describe('committing', () => {
  it('refuses to commit with no snapshot attached', () => {
    const m = new SessionMachine();
    m.dispatch('CONFIGURE');
    expect(() => m.dispatch('COMMIT')).toThrow(IllegalTransitionError);
    // and does not half-move: entering `committed` with nothing to enforce
    // would be worse than refusing.
    expect(m.state).toBe('configuring');
  });
});

describe('enforcement flags', () => {
  it.each([
    ['locked', true],
    ['failed', true],
    ['idle', false],
    ['configuring', false],
    ['committed', false],
    ['completing', false],
  ] as const)('%s enforcing = %s', (state, expected) => {
    expect(isEnforcing(state)).toBe(expected);
    expect(machineAt(state).enforcing).toBe(expected);
  });

  it('keeps enforcing when protection is reported degraded', () => {
    // Design rule R4: uncertainty stays closed. Degradation is not an exit.
    const m = lockedMachine();
    m.setProtection('degraded');
    expect(m.state).toBe('locked');
    expect(m.enforcing).toBe(true);
    expect(m.protection).toBe('degraded');
  });

  it('treats a failed restore as still enforcing', () => {
    const m = lockedMachine();
    m.dispatch('EXPIRE');
    m.dispatch('RESTORE_FAILED');
    expect(m.state).toBe('failed');
    expect(m.enforcing).toBe(true);
  });
});

describe('lifecycle bookkeeping', () => {
  it('clears the snapshot on return to idle', () => {
    const m = lockedMachine();
    m.dispatch('EXPIRE');
    expect(m.snapshot).not.toBeNull();
    m.dispatch('RESTORED');
    expect(m.snapshot).toBeNull();
    expect(m.protection).toBe('healthy');
  });

  it('notifies listeners with previous, next and the event', () => {
    const m = new SessionMachine();
    const seen: string[] = [];
    m.onTransition((next, prev, ev) => seen.push(`${prev}-${ev}->${next}`));
    m.dispatch('CONFIGURE');
    m.dispatch('CANCEL');
    expect(seen).toEqual(['idle-CONFIGURE->configuring', 'configuring-CANCEL->idle']);
  });

  it('stops notifying after unsubscribe', () => {
    const m = new SessionMachine();
    let count = 0;
    const off = m.onTransition(() => count++);
    m.dispatch('CONFIGURE');
    off();
    m.dispatch('CANCEL');
    expect(count).toBe(1);
  });

  it('reports which events are legal, so the UI can enable the right controls', () => {
    expect(new SessionMachine().legalEvents()).toEqual(['CONFIGURE']);
    expect([...lockedMachine().legalEvents()].sort()).toEqual([
      'EXPIRE',
      'MASTER_RESET',
      'STOP_CODE',
    ]);
  });

  it('can(...) agrees with dispatch', () => {
    const m = lockedMachine();
    expect(m.can('EXPIRE')).toBe(true);
    expect(m.can('CANCEL')).toBe(false);
  });
});

describe('restore after a crash or reboot', () => {
  it('comes back locked, so rebooting is not an escape hatch', () => {
    const snap = snapshot();
    const m = SessionMachine.restore('locked', snap, 'unknown');
    expect(m.state).toBe('locked');
    expect(m.enforcing).toBe(true);
    expect(m.snapshot?.id).toBe(snap.id);
    expect(m.protection).toBe('unknown');
    expect(() => m.assertOperationPermitted('endSession')).toThrow(SessionFrozenError);
  });
});
