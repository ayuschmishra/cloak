/**
 * PHASE 14 — packaging, signing, install, restated at the level the plan
 * states it.
 *
 * Like Phase 13, this phase's `PARITY_PLAN.md` text is a short paragraph
 * with no numbered exit tests of its own — see `PARITY_PLAN.md` §17 for the
 * decision log this restates, and each module's own `*.test.ts` for the
 * fine detail: `packages/core/src/keys/dpapi.test.ts` and `key-store.test.ts`
 * (DPAPI wrapping and migration), `packages/core/src/install/
 * scheduled-task.test.ts` (the Task Scheduler XML and argv), `extension-
 * policy.test.ts` (the registry keys), `data-dir-acl.test.ts` (the ACL),
 * `uninstall-check.test.ts` (the lock-state decision against a real
 * `Daemon`), and `scripts/check-sea-binaries.mjs` (the three compiled
 * executables actually running standalone on a real machine).
 *
 * What's worth restating here is the *integration* between those pieces —
 * the claims no single module's own unit tests can make on their own.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Daemon,
  FakeCommandRunner,
  KeyStore,
  RecordingEnforcer,
  RpcClient,
  bridgeUrlFor,
  checkLockState,
  endpointFor,
  extensionPolicyKeys,
  writeExtensionPolicyArgs,
  CLOAK_EXTENSION_IDS,
  STUDY_POLICY,
  BRIDGE_PORT,
} from '@cloak/core';

const MIN = 60_000;
let dir: string;
let daemon: Daemon | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-phase14-'));
});
afterEach(async () => {
  await daemon?.stop();
  daemon = null;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('the extension bridge policy carries the real ipc secret, never a second one', () => {
  it('the hex written to the registry is exactly what KeyStore produced', async () => {
    const keys = await new KeyStore(join(dir, 'keys'), {
      platform: 'linux',
    }).loadOrCreate();
    const token = keys.ipcSecret.toString('hex');
    const args = writeExtensionPolicyArgs(token);
    const bridgeTokenWrite = args.find((a) => a.includes('bridgeToken'));
    expect(bridgeTokenWrite?.[7]).toBe(token);
  });

  it('the bridge url points at the real BRIDGE_PORT, not a placeholder', () => {
    expect(bridgeUrlFor()).toContain(String(BRIDGE_PORT));
  });

  it('the registry key is keyed on the real, pinned extension id', () => {
    for (const key of extensionPolicyKeys()) {
      expect(key).toContain(CLOAK_EXTENSION_IDS[0]);
    }
  });
});

describe('the uninstaller talks to the real service, not a fake one', () => {
  async function boot(): Promise<{ client: RpcClient; endpoint: string }> {
    const endpoint = endpointFor(`cloak-phase14-${randomBytes(6).toString('hex')}`, dir);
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
    return { client, endpoint };
  }

  it('refuses while a real session is locked, proceeds once it ends', async () => {
    const { client, endpoint } = await boot();
    await client.request('session.start', {
      profileId: 'builtin-study',
      policy: STUDY_POLICY,
      origin: { kind: 'instant', durationMs: 30 * MIN },
    });
    expect((await checkLockState(dir, endpoint)).decision).toBe('refuse');

    await client.request('stop.submitCode', { code: '3142' });
    expect((await checkLockState(dir, endpoint)).decision).toBe('proceed');
  });

  it('proceeds — rather than getting permanently stuck — when the install is already broken enough that nothing answers', async () => {
    const result = await checkLockState(dir, endpointFor('cloak-nothing-here', dir));
    expect(result.decision).toBe('service-unreachable');
  });
});

describe('a legacy plain key is migrated to DPAPI the first time a real install reads it', () => {
  it('KeyStore rewrites the file in place, and the secret survives the round trip', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const hex = 'ab'.repeat(32);
    const keysDir = join(dir, 'keys');
    mkdirSync(keysDir, { recursive: true });
    writeFileSync(join(keysDir, 'ipc.key'), hex);

    class EchoDpapiRunner extends FakeCommandRunner {
      override async run(command: string, args: readonly string[]) {
        const script = args[args.length - 1] ?? '';
        if (script.includes('::Protect(')) {
          const m = /\$__hex = '([0-9a-f]*)'/i.exec(script);
          return {
            code: 0,
            stdout: Buffer.from(m?.[1] ?? '', 'hex').toString('base64'),
            stderr: '',
          };
        }
        if (script.includes('::Unprotect(')) {
          const m = /FromBase64String\('([^']*)'\)/.exec(script);
          return {
            code: 0,
            stdout: Buffer.from(m?.[1] ?? '', 'base64').toString('hex'),
            stderr: '',
          };
        }
        return super.run(command, args);
      }
    }
    const runner = new EchoDpapiRunner();
    const keys = await new KeyStore(keysDir, {
      platform: 'win32',
      runner,
    }).loadOrCreate();
    expect(keys.ipcSecret.toString('hex')).toBe(hex);
    expect(readFileSync(join(keysDir, 'ipc.key'), 'utf8')).toMatch(/^CLOAKKEY1:dpapi:/);
  });
});

describe('nothing leaves the machine (R7)', () => {
  it('the install modules contain no network client of any kind', async () => {
    const { readFileSync: read } = await import('node:fs');
    for (const file of [
      'scheduled-task.ts',
      'data-dir-acl.ts',
      'extension-policy.ts',
      'uninstall-check.ts',
      'sign-in-tasks.ts',
      'main-install.ts',
      'main-uninstall.ts',
    ]) {
      const source = read(
        new URL(`../../packages/core/src/install/${file}`, import.meta.url),
        'utf8',
      );
      // The Task Scheduler XML namespace URI in `scheduled-task.ts` is an
      // identifier string, never dereferenced — the one legitimate
      // `http://` substring any of these files contain.
      const withoutKnownNamespace = source.replace(
        /http:\/\/schemas\.microsoft\.com\/\S*/g,
        '',
      );
      expect(withoutKnownNamespace).not.toMatch(
        /\bfetch\(|\bhttps?:\/\/(?!127\.0\.0\.1)|node:https?\b/,
      );
    }
  });
});
