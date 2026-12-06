import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Daemon } from '../service/daemon.js';
import { RecordingEnforcer } from '../service/enforcer.js';
import { RpcClient } from '../ipc/client.js';
import { endpointFor } from '../ipc/transport.js';
import { KeyStore } from '../keys/key-store.js';
import { STUDY_POLICY } from '../policy/defaults.js';
import { checkLockState } from './uninstall-check.js';

let dir: string;
let daemon: Daemon | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-uninstall-check-'));
});
afterEach(async () => {
  await daemon?.stop();
  daemon = null;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

async function boot(): Promise<{ daemon: Daemon; client: RpcClient; endpoint: string }> {
  const endpoint = endpointFor(
    `cloak-uninstall-check-${randomBytes(6).toString('hex')}`,
    dir,
  );
  const d = new Daemon({
    dataDir: dir,
    endpoint,
    enforcer: new RecordingEnforcer(),
    keyStore: new KeyStore(join(dir, 'keys'), { platform: 'linux' }),
    tickMs: 50,
  });
  await d.start();
  daemon = d;
  const secret = (
    await new KeyStore(join(dir, 'keys'), { platform: 'linux' }).loadOrCreate()
  ).ipcSecret;
  const client = new RpcClient({ endpoint, secret, connectTimeoutMs: 3_000 });
  await client.connect();
  await client.request('settings.setStopCode', { code: '3142', kind: 'pin' });
  return { daemon: d, client, endpoint };
}

describe('checkLockState — proceed', () => {
  it('proceeds when the session is idle', async () => {
    const { endpoint } = await boot();
    const result = await checkLockState(dir, endpoint);
    expect(result.decision).toBe('proceed');
  });

  it('proceeds once a locked session has ended', async () => {
    const { client, endpoint } = await boot();
    await client.request('session.start', {
      profileId: 'builtin-study',
      policy: STUDY_POLICY,
      origin: { kind: 'instant', durationMs: 60_000 },
    });
    await client.request('stop.submitCode', { code: '3142' });
    const result = await checkLockState(dir, endpoint);
    expect(result.decision).toBe('proceed');
  });
});

describe('checkLockState — refuse', () => {
  it('refuses while a session is locked', async () => {
    const { client, endpoint } = await boot();
    await client.request('session.start', {
      profileId: 'builtin-study',
      policy: STUDY_POLICY,
      origin: { kind: 'instant', durationMs: 60_000 },
    });
    const result = await checkLockState(dir, endpoint);
    expect(result.decision).toBe('refuse');
    expect(result.detail).toMatch(/stop code|48-hour/);
  });
});

describe('checkLockState — service unreachable', () => {
  it('proceeds rather than getting permanently stuck when no key exists on this machine', async () => {
    const result = await checkLockState(dir, endpointFor('cloak-no-such-service', dir));
    expect(result.decision).toBe('service-unreachable');
  });

  it('proceeds rather than getting permanently stuck when a key exists but nothing answers', async () => {
    const { endpoint: real } = await boot();
    await daemon?.stop();
    daemon = null;
    // The key file is still there, but nothing is listening on `real` anymore.
    const result = await checkLockState(dir, real);
    expect(result.decision).toBe('service-unreachable');
  });
});
