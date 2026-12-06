import { describe, expect, it } from 'vitest';
import {
  CloakError,
  IllegalTransitionError,
  PolicyValidationError,
  SessionFrozenError,
  TamperedStateError,
} from './errors.js';

describe('CloakError', () => {
  it('carries a stable machine-readable code alongside the message', () => {
    const e = new CloakError('E_TEST', 'something went wrong');
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe('E_TEST');
    expect(e.name).toBe('CloakError');
  });

  it('preserves the cause for diagnosis', () => {
    const cause = new Error('underlying');
    expect(new CloakError('E_X', 'wrapper', { cause }).cause).toBe(cause);
  });
});

describe('IllegalTransitionError', () => {
  it('names the state and the event that was refused', () => {
    const e = new IllegalTransitionError('locked', 'CANCEL');
    expect(e.code).toBe('E_ILLEGAL_TRANSITION');
    expect(e.from).toBe('locked');
    expect(e.event).toBe('CANCEL');
    expect(e.message).toContain('CANCEL');
    expect(e.message).toContain('locked');
  });
});

describe('SessionFrozenError', () => {
  it('tells the user what to do instead of just refusing', () => {
    // This message is what a user sees when they try to end a locked session.
    // It has to name a door that exists, or the refusal reads as a bug — and
    // since phase 8.4 the second door is the 48-hour reset, not the emergency
    // unlock. Both are asserted: naming only one would let the message drop the
    // free exit and keep the slow one, which is the wrong half to lose.
    const e = new SessionFrozenError('endSession');
    expect(e.code).toBe('E_SESSION_FROZEN');
    expect(e.operation).toBe('endSession');
    expect(e.message).toContain('stop code');
    expect(e.message).toContain('48-hour reset');
    expect(e.message).not.toContain('emergency unlock');
    expect(e.message).toContain('future sessions');
  });
});

describe('TamperedStateError', () => {
  it('includes the detail needed to diagnose the mismatch', () => {
    const e = new TamperedStateError('hash mismatch');
    expect(e.code).toBe('E_TAMPERED');
    expect(e.message).toContain('hash mismatch');
  });
});

describe('PolicyValidationError', () => {
  it('lists every issue rather than only the first', () => {
    const e = new PolicyValidationError(['a is bad', 'b is worse']);
    expect(e.code).toBe('E_INVALID_POLICY');
    expect(e.issues).toHaveLength(2);
    expect(e.message).toContain('a is bad');
    expect(e.message).toContain('b is worse');
  });
});
