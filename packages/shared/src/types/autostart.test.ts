import { describe, expect, it } from 'vitest';
import {
  AUTOSTART_MAX_MS,
  AUTOSTART_MIN_MS,
  DEFAULT_SIGN_IN_AUTOSTART,
  parseSignInAutostart,
  validateSignInAutostart,
  type SignInAutostart,
} from './autostart.js';

const on = (over: Partial<SignInAutostart> = {}): SignInAutostart => ({
  ...DEFAULT_SIGN_IN_AUTOSTART,
  enabled: true,
  profileId: 'builtin-study',
  ...over,
});

describe('validateSignInAutostart', () => {
  it('accepts a switched-off setting whatever it holds', () => {
    expect(validateSignInAutostart(DEFAULT_SIGN_IN_AUTOSTART)).toEqual([]);
    expect(
      validateSignInAutostart({ ...DEFAULT_SIGN_IN_AUTOSTART, durationMs: 1 }),
    ).toEqual([]);
  });

  it('accepts a sensible one', () => {
    expect(validateSignInAutostart(on())).toEqual([]);
    expect(validateSignInAutostart(on({ durationMs: AUTOSTART_MIN_MS }))).toEqual([]);
    expect(validateSignInAutostart(on({ durationMs: AUTOSTART_MAX_MS }))).toEqual([]);
  });

  it('refuses no profile, a duration out of range, and no days', () => {
    expect(validateSignInAutostart(on({ profileId: ' ' })).map((i) => i.field)).toEqual([
      'profileId',
    ]);
    expect(
      validateSignInAutostart(on({ durationMs: AUTOSTART_MIN_MS - 1 }))[0]?.field,
    ).toBe('durationMs');
    expect(
      validateSignInAutostart(on({ durationMs: AUTOSTART_MAX_MS + 1 }))[0]?.field,
    ).toBe('durationMs');
    expect(validateSignInAutostart(on({ daysOfWeek: [] }))[0]?.field).toBe('daysOfWeek');
    expect(validateSignInAutostart(on({ daysOfWeek: [7] }))[0]?.field).toBe('daysOfWeek');
  });
});

describe('parseSignInAutostart', () => {
  it('reads a stored value back, sorting and de-duplicating days', () => {
    expect(parseSignInAutostart({ ...on(), daysOfWeek: [5, 1, 1, 3] })).toEqual(
      on({ daysOfWeek: [1, 3, 5] }),
    );
  });

  it('refuses anything that is not the shape', () => {
    expect(parseSignInAutostart(null)).toBeNull();
    expect(parseSignInAutostart({ ...on(), enabled: 'yes' })).toBeNull();
    expect(parseSignInAutostart({ ...on(), daysOfWeek: ['mon'] })).toBeNull();
    const { onWake: _missing, ...noWake } = on();
    expect(parseSignInAutostart(noWake)).toBeNull();
  });
});
