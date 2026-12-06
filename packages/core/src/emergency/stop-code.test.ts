import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  STOP_CODE_BACKOFF_MS,
  STOP_PASSPHRASE_MIN_LENGTH,
  STOP_PIN_MAX_DIGITS,
  STOP_PIN_MIN_DIGITS,
  backoffForAttempt,
  validateStopCode,
} from '@cloak/shared';
import { StopCodeGuard } from './stop-code.js';
import { SettingsStore } from '../store/settings-store.js';
import { generateSealKey, seal } from '../store/seal.js';
import { FakeMonotonicClock } from '../clock/monotonic-clock.js';

const NOW = 1_700_000_000_000;

function guard(code: string | null = '4821') {
  const clock = new FakeMonotonicClock(0);
  const g = new StopCodeGuard({ clock });
  // scrypt costs ~100ms a call, so tests that only need *a* code use the PIN.
  if (code !== null) g.set(code, /^\d+$/.test(code) ? 'pin' : 'passphrase', NOW);
  return { clock, g };
}

describe('validating a stop code', () => {
  it('accepts a PIN of digits within the length bounds', () => {
    expect(validateStopCode('4821', 'pin')).toBeNull();
    expect(validateStopCode('9'.repeat(STOP_PIN_MAX_DIGITS), 'pin')).toBeNull();
  });

  it('refuses a PIN that is too short, too long, or not digits', () => {
    expect(validateStopCode('1'.repeat(STOP_PIN_MIN_DIGITS - 1), 'pin')).toMatch(
      /at least/,
    );
    expect(validateStopCode('1'.repeat(STOP_PIN_MAX_DIGITS + 1), 'pin')).toMatch(
      /longer than/,
    );
    expect(validateStopCode('48a1', 'pin')).toMatch(/digits only/);
  });

  it('refuses a passphrase of whitespace, however long', () => {
    expect(validateStopCode(' '.repeat(40), 'passphrase')).toMatch(/at least/);
  });

  it('accepts a passphrase with interior spaces', () => {
    expect(validateStopCode('correct horse battery', 'passphrase')).toBeNull();
    expect(
      validateStopCode('x'.repeat(STOP_PASSPHRASE_MIN_LENGTH), 'passphrase'),
    ).toBeNull();
  });

  it('refuses anything absurdly long, whatever the kind', () => {
    expect(validateStopCode('x'.repeat(500), 'passphrase')).toMatch(/longer than/);
  });
});

describe('the guard', () => {
  it('accepts the right code and reports itself configured', () => {
    const { g } = guard();
    expect(g.configured).toBe(true);
    expect(g.status()).toMatchObject({ configured: true, kind: 'pin' });
    expect(() => g.verify('4821')).not.toThrow();
  });

  it('never stores the code itself', () => {
    const { g } = guard('correct horse battery');
    const serialised = JSON.stringify(g.stored);
    expect(serialised).not.toContain('correct horse');
    expect(g.stored?.hash.algorithm).toBe('scrypt');
  });

  it('refuses a wrong code without saying anything about the right one', () => {
    const { g } = guard();
    expect(() => g.verify('0000')).toThrow(/PIN is not correct/);
  });

  it('says so plainly when no code is set, and points at the other door', () => {
    // Still pointing somewhere, which is the assertion. R1 is not satisfied by
    // an error that merely declines; a user reading this has to be told where
    // the remaining exit is, and since phase 8.4 that is the 48-hour reset.
    const { g } = guard(null);
    expect(() => g.verify('4821')).toThrow(/48-hour reset/);
    expect(g.status().configured).toBe(false);
  });

  it('rejects a code that fails validation rather than hashing it anyway', () => {
    const { g } = guard(null);
    expect(() => g.set('12', 'pin', NOW)).toThrow(/at least/);
    expect(g.configured).toBe(false);
  });
});

describe('rate limiting', () => {
  it('lets the first couple of fat-fingered attempts through for free', () => {
    const { g } = guard();
    for (let i = 0; i < 2; i++) {
      expect(() => g.verify('0000')).toThrow(/not correct/);
    }
    expect(g.lockoutRemainingMs).toBe(0);
  });

  it('starts charging after that, and the wait grows', () => {
    const { g, clock } = guard();
    const waits: number[] = [];
    for (let i = 0; i < 6; i++) {
      expect(() => g.verify('0000')).toThrow();
      waits.push(g.lockoutRemainingMs);
      clock.advance(g.lockoutRemainingMs);
    }
    expect(waits).toEqual([...STOP_CODE_BACKOFF_MS]);
  });

  it('never grows past a minute, however many attempts', () => {
    const { g, clock } = guard();
    // Twelve real attempts is twice the length of the backoff table, which is
    // enough to show it plateaus; each one costs a scrypt hash, so this is not
    // the place to run a thousand.
    for (let i = 0; i < 12; i++) {
      expect(() => g.verify('0000')).toThrow();
      expect(g.lockoutRemainingMs).toBeLessThanOrEqual(60_000);
      clock.advance(g.lockoutRemainingMs);
    }
    // A lockout that could grow without bound would be exactly the permanent
    // trap design rule R1 forbids, whatever the 48-hour reset does.
    expect(backoffForAttempt(1000)).toBe(60_000);
  });

  it('refuses even the right code while the wait is running', () => {
    const { g } = guard();
    for (let i = 0; i < 3; i++) {
      expect(() => g.verify('0000')).toThrow();
    }
    expect(() => g.verify('4821')).toThrow(/Try again in/);
  });

  it('measures the wait on the monotonic clock, not the calendar', () => {
    const { g, clock } = guard();
    for (let i = 0; i < 3; i++) expect(() => g.verify('0000')).toThrow();

    expect(g.lockoutRemainingMs).toBe(5_000);
    clock.advance(4_999);
    expect(() => g.verify('4821')).toThrow(/Try again in/);
    clock.advance(1);
    expect(() => g.verify('4821')).not.toThrow();
  });

  it('forgets the failures once the right code goes in', () => {
    const { g, clock } = guard();
    for (let i = 0; i < 3; i++) expect(() => g.verify('0000')).toThrow();
    clock.advance(5_000);
    g.verify('4821');
    expect(g.status()).toMatchObject({ failedAttempts: 0, lockoutRemainingMs: 0 });
  });
});

describe('clearing the code', () => {
  it('requires the current code', () => {
    const { g } = guard();
    expect(() => g.clear('0000')).toThrow(/not correct/);
    expect(g.configured).toBe(true);
    g.clear('4821');
    expect(g.configured).toBe(false);
  });

  it('is rate limited the same way, so it cannot be brute-forced either', () => {
    const { g } = guard();
    for (let i = 0; i < 3; i++) expect(() => g.clear('0000')).toThrow();
    expect(() => g.clear('4821')).toThrow(/Try again in/);
  });
});

describe('where the code is kept', () => {
  let dir: string;
  let key: Buffer;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloak-settings-'));
    key = generateSealKey();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('round-trips through a sealed file', () => {
    const store = new SettingsStore(dir, key);
    const { g } = guard('correct horse battery');
    store.save({ schemaVersion: 1, stopCode: g.stored });

    const loaded = new SettingsStore(dir, key).load();
    expect(loaded.problem).toBeNull();
    const resumed = new StopCodeGuard({
      clock: new FakeMonotonicClock(0),
      stored: loaded.settings.stopCode,
    });
    expect(() => resumed.verify('correct horse battery')).not.toThrow();
  });

  it('reads an absent file as "no stop code"', () => {
    const loaded = new SettingsStore(dir, key).load();
    expect(loaded.settings.stopCode).toBeNull();
    expect(loaded.problem).toBeNull();
  });

  it('refuses a settings file swapped in from elsewhere', () => {
    // The attack worth defending against: seal a file with a code you know and
    // drop it in, and every future session has a key you chose. The HMAC catches
    // it, and the result is *no* stop code — leaving the 48-hour reset, which is
    // harder, not easier. Fail closed.
    const store = new SettingsStore(dir, key);
    const { g } = guard('999999');
    const forged = seal({ schemaVersion: 1, stopCode: g.stored }, generateSealKey());
    writeFileSync(store.path, JSON.stringify(forged), 'utf8');

    const loaded = new SettingsStore(dir, key).load();
    expect(loaded.settings.stopCode).toBeNull();
    expect(loaded.problem).toMatch(/HMAC mismatch/);
  });

  it('reads an edited file as "no stop code" rather than trusting it', () => {
    const store = new SettingsStore(dir, key);
    const { g } = guard();
    store.save({ schemaVersion: 1, stopCode: g.stored });
    writeFileSync(store.path, '{ not json', 'utf8');
    expect(new SettingsStore(dir, key).load()).toMatchObject({
      settings: { stopCode: null },
      problem: 'settings.json is not valid JSON',
    });
  });

  it('rejects a payload of the wrong shape even when correctly sealed', () => {
    const store = new SettingsStore(dir, key);
    for (const payload of [
      { schemaVersion: 99, stopCode: null },
      { schemaVersion: 1, stopCode: { hash: null, kind: 'pin' } },
      { schemaVersion: 1, stopCode: { hash: {}, kind: 'fingerprint' } },
    ]) {
      writeFileSync(store.path, JSON.stringify(seal(payload, key)), 'utf8');
      const loaded = new SettingsStore(dir, key).load();
      expect(loaded.settings.stopCode).toBeNull();
      expect(loaded.problem).toMatch(/unexpected shape/);
    }
  });

  it('survives a file that is sealed but holds nothing at all', () => {
    const store = new SettingsStore(dir, key);
    writeFileSync(store.path, '   ', 'utf8');
    expect(new SettingsStore(dir, key).load().problem).toBeNull();
    writeFileSync(store.path, JSON.stringify({ payload: 1 }), 'utf8');
    expect(new SettingsStore(dir, key).load().problem).toMatch(/integrity seal/);
  });
});
