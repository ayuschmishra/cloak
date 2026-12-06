import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeCommandRunner } from '../enforce/ports.js';
import { decodeKeyEnvelope, encodeKeyEnvelope } from './envelope.js';
import { KeyStore, defaultDataDir } from './key-store.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-keys-'));
});
afterEach(() =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
);

/** Swaps a property on `process` for the duration of one test. */
function withProcess<T>(patch: Record<string, unknown>, body: () => T): T {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(patch)) {
    saved.set(key, Object.getOwnPropertyDescriptor(process, key));
    Object.defineProperty(process, key, { value, configurable: true, writable: true });
  }
  try {
    return body();
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor === undefined)
        delete (process as unknown as Record<string, unknown>)[key];
      else Object.defineProperty(process, key, descriptor);
    }
  }
}

/**
 * A fake DPAPI transform, driven by parsing the actual script `dpapi.ts`
 * generates — see that module's own test for why base64 stands in safely for
 * "some reversible transform the plumbing must carry correctly", without
 * this file needing to know anything about real Windows crypto.
 */
class FakeDpapiRunner extends FakeCommandRunner {
  override async run(command: string, args: readonly string[]) {
    const script = args[args.length - 1] ?? '';
    if (script.includes('::Protect(')) {
      const hex = /\$__hex = '([0-9a-f]*)'/i.exec(script)?.[1] ?? '';
      return { code: 0, stdout: Buffer.from(hex, 'hex').toString('base64'), stderr: '' };
    }
    if (script.includes('::Unprotect(')) {
      const base64 = /FromBase64String\('([^']*)'\)/.exec(script)?.[1] ?? '';
      return {
        code: 0,
        stdout: Buffer.from(base64, 'base64').toString('hex'),
        stderr: '',
      };
    }
    return super.run(command, args);
  }
}

/** Every test in this file that isn't specifically about Windows/DPAPI stays off it. */
const LINUX = { platform: 'linux' as const };

describe('the key store (non-Windows — no wrapping, no shelling out)', () => {
  it('creates both keys on first run and reuses them afterwards', async () => {
    const store = new KeyStore(dir, LINUX);
    expect(store.initialised).toBe(false);

    const first = await store.loadOrCreate();
    expect(first.ipcSecret).toHaveLength(32);
    expect(first.sealKey.length).toBeGreaterThanOrEqual(32);
    expect(store.initialised).toBe(true);

    // A second load must not rotate them, or every running session's seal and
    // every connected client's proof would break on restart.
    const second = await new KeyStore(dir, LINUX).loadOrCreate();
    expect(second.ipcSecret.equals(first.ipcSecret)).toBe(true);
    expect(second.sealKey.equals(first.sealKey)).toBe(true);
  });

  it('makes the directory if it is missing', async () => {
    const nested = join(dir, 'a', 'b', 'keys');
    await new KeyStore(nested, LINUX).loadOrCreate();
    expect(existsSync(join(nested, 'ipc.key'))).toBe(true);
  });

  it('is not initialised when only one of the two keys exists', () => {
    writeFileSync(join(dir, 'ipc.key'), 'aa'.repeat(32));
    expect(new KeyStore(dir, LINUX).initialised).toBe(false);
  });

  it.each([
    ['truncated', 'aa'.repeat(8)],
    ['empty', ''],
    ['not hex at all', 'this is not a key'],
  ])('replaces a %s key file rather than using it', async (_label, contents) => {
    writeFileSync(join(dir, 'ipc.key'), contents);
    const keys = await new KeyStore(dir, LINUX).loadOrCreate();

    // A short key would silently weaken the handshake, so it must be regrown
    // to full strength and written back.
    expect(keys.ipcSecret.length).toBeGreaterThanOrEqual(32);
    const envelope = decodeKeyEnvelope(readFileSync(join(dir, 'ipc.key'), 'utf8'));
    expect(envelope?.encoding).toBe('plain');
    expect(Buffer.from(envelope?.payload ?? '', 'hex').equals(keys.ipcSecret)).toBe(true);
  });

  it('tolerates surrounding whitespace in a legacy key file', async () => {
    const hex = 'ab'.repeat(32);
    writeFileSync(join(dir, 'ipc.key'), `  ${hex}\n`);
    const keys = await new KeyStore(dir, LINUX).loadOrCreate();
    expect(keys.ipcSecret.toString('hex')).toBe(hex);
  });

  it('reads a legacy bare-hex file with no envelope tag at all', async () => {
    const hex = 'cd'.repeat(32);
    writeFileSync(join(dir, 'ipc.key'), hex);
    const keys = await new KeyStore(dir, LINUX).loadOrCreate();
    expect(keys.ipcSecret.toString('hex')).toBe(hex);
  });

  it('never shells out on a non-Windows platform, even with a runner that would fail loudly', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 1, stdout: '', stderr: 'should never be called' });
    const store = new KeyStore(dir, { platform: 'linux', runner });
    await expect(store.loadOrCreate()).resolves.toBeDefined();
    expect(runner.calls).toHaveLength(0);
  });

  it('keeps the key files owner-only where the filesystem allows it', async () => {
    await new KeyStore(dir, LINUX).loadOrCreate();
    if (process.platform === 'win32') return; // POSIX modes are meaningless here
    expect(statSync(join(dir, 'ipc.key')).mode & 0o077).toBe(0);
  });
});

describe('the key store on Windows — DPAPI-wrapped at rest', () => {
  it('wraps a freshly generated key before writing it', async () => {
    const runner = new FakeDpapiRunner();
    const keys = await new KeyStore(dir, { platform: 'win32', runner }).loadOrCreate();

    const onDisk = readFileSync(join(dir, 'ipc.key'), 'utf8').trim();
    expect(onDisk).toMatch(/^CLOAKKEY1:dpapi:/);
    // And it still reads back as the same secret through the store itself.
    const reread = await new KeyStore(dir, { platform: 'win32', runner }).loadOrCreate();
    expect(reread.ipcSecret.equals(keys.ipcSecret)).toBe(true);
  });

  it('migrates a legacy plain file to dpapi the first time it is read', async () => {
    const hex = 'ef'.repeat(32);
    writeFileSync(join(dir, 'ipc.key'), hex);
    const runner = new FakeDpapiRunner();

    const keys = await new KeyStore(dir, { platform: 'win32', runner }).loadOrCreate();
    expect(keys.ipcSecret.toString('hex')).toBe(hex);

    const onDisk = readFileSync(join(dir, 'ipc.key'), 'utf8').trim();
    expect(onDisk).toMatch(/^CLOAKKEY1:dpapi:/);
  });

  it('reads an already-wrapped key without wrapping it a second time', async () => {
    const hex = '12'.repeat(32);
    const runner = new FakeDpapiRunner();
    writeFileSync(
      join(dir, 'ipc.key'),
      encodeKeyEnvelope({
        encoding: 'dpapi',
        payload: Buffer.from(hex, 'hex').toString('base64'),
      }),
    );

    const before = readFileSync(join(dir, 'ipc.key'), 'utf8');
    const keys = await new KeyStore(dir, { platform: 'win32', runner }).loadOrCreate();
    expect(keys.ipcSecret.toString('hex')).toBe(hex);
    expect(readFileSync(join(dir, 'ipc.key'), 'utf8')).toBe(before);
    expect(runner.calls.some((c) => c.args.join(' ').includes('::Protect('))).toBe(false);
  });

  it('replaces a blob DPAPI itself cannot unwrap, rather than throwing or limping on', async () => {
    const runner = new FakeDpapiRunner();
    writeFileSync(
      join(dir, 'ipc.key'),
      encodeKeyEnvelope({
        encoding: 'dpapi',
        payload: 'this is not valid base64 for our fake',
      }),
    );
    // The fake decodes garbage base64 to a short/garbled buffer, which fails
    // the length check and is treated the same as a truncated legacy file.
    const keys = await new KeyStore(dir, { platform: 'win32', runner }).loadOrCreate();
    expect(keys.ipcSecret.length).toBeGreaterThanOrEqual(32);
  });

  it('throws rather than silently falling back to plaintext when DPAPI itself is broken on this machine', async () => {
    // Different from the previous test: there, only the *stored blob* was bad
    // and a fresh secret could still be wrapped and persisted. Here DPAPI
    // itself fails on every call, so there is no safe way to persist a new
    // secret at all — this must fail loudly (R4), never fall back to writing
    // the secret unwrapped just to make progress.
    const runner = new FakeCommandRunner();
    runner.setDefault({
      code: 1,
      stdout: '',
      stderr: 'Key not valid for use in specified state',
    });
    const original = encodeKeyEnvelope({ encoding: 'dpapi', payload: 'QUJD' });
    writeFileSync(join(dir, 'ipc.key'), original);
    const store = new KeyStore(dir, { platform: 'win32', runner });
    await expect(store.loadOrCreate()).rejects.toThrow();
    // Nothing was written as a fallback — the original file is untouched.
    expect(readFileSync(join(dir, 'ipc.key'), 'utf8')).toBe(original);
  });
});

describe('where the data lives', () => {
  it('uses ProgramData on Windows', () => {
    const path = withProcess({ platform: 'win32' }, () =>
      withEnv({ PROGRAMDATA: 'D:\\ProgramData' }, defaultDataDir),
    );
    expect(path).toContain('D:\\ProgramData');
    expect(path).toContain('Cloak');
  });

  it('falls back to the conventional ProgramData path when the variable is unset', () => {
    const path = withProcess({ platform: 'win32' }, () =>
      withEnv({ PROGRAMDATA: undefined }, defaultDataDir),
    );
    expect(path).toContain('C:\\ProgramData');
  });

  it('uses the XDG-style share directory elsewhere', () => {
    const path = withProcess({ platform: 'linux' }, () =>
      withEnv({ HOME: '/home/someone' }, defaultDataDir),
    );
    expect(path).toBe(join('/home/someone', '.local', 'share', 'cloak'));
  });

  it('does not crash when there is no home directory', () => {
    const path = withProcess({ platform: 'linux' }, () =>
      withEnv({ HOME: undefined }, defaultDataDir),
    );
    expect(path).toBe(join('/tmp', '.local', 'share', 'cloak'));
  });
});

/** Swaps environment variables for the duration of one call. */
function withEnv<T>(patch: Record<string, string | undefined>, body: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(patch)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return body();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
