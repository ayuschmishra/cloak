import { describe, expect, it } from 'vitest';
import { SESSION_STATES, isEnforcing, isMutable, type SessionState } from './session.js';

describe('state predicates', () => {
  it.each([
    ['locked', true],
    ['failed', true],
    ['idle', false],
    ['configuring', false],
    ['committed', false],
    ['completing', false],
  ] as const)('isEnforcing(%s) = %s', (state, expected) => {
    expect(isEnforcing(state)).toBe(expected);
  });

  it.each([
    ['idle', true],
    ['configuring', true],
    ['committed', false],
    ['locked', false],
    ['completing', false],
    ['failed', false],
  ] as const)('isMutable(%s) = %s', (state, expected) => {
    expect(isMutable(state)).toBe(expected);
  });

  it('covers every state, so a new one cannot be added untested', () => {
    // The two tables above are hand-written lists, and a hand-written list is a
    // thing that falls behind. This is what noticed when `unlocking` was
    // removed in phase 8.4 — and it is what will notice a seventh state being
    // added without anyone deciding whether it enforces.
    expect(SESSION_STATES.length).toBe(6);
  });

  it('no state is both enforcing and mutable', () => {
    // If one ever were, a policy could be edited while it was being enforced —
    // which is exactly what design rule R5 forbids.
    for (const s of SESSION_STATES as readonly SessionState[]) {
      expect(isEnforcing(s) && isMutable(s)).toBe(false);
    }
  });

  it('failed keeps enforcing, because uncertainty stays closed', () => {
    // Design rule R4. A failed restore must not read as "restrictions are off".
    expect(isEnforcing('failed')).toBe(true);
  });
});
