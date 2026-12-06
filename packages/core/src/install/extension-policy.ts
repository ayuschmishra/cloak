import { mustSucceed, type CommandRunner } from '../enforce/ports.js';
import { CLOAK_EXTENSION_IDS } from '../enforce/blocklist.js';
import { BRIDGE_PORT } from '../service/extension-bridge.js';

/**
 * Writes the extension's managed-storage bridge credentials into the
 * registry at install time.
 *
 * Not force-install. `PARITY_PLAN.md`'s Phase 14 text originally said this
 * writes "the extension force-install policy keys" — stale wording left over
 * from before Phase 11 was built: its own S1 spike found off-store
 * force-install (`ExtensionInstallForcelist`) categorically impossible on an
 * unmanaged, non-domain-joined machine, and Phase 11 shipped a user-loaded,
 * user-removable extension instead, with the escalation ladder
 * (`browser-guard.ts`) as the primary defence rather than a backstop. There
 * is no `ExtensionInstallForcelist` key for this installer to write.
 *
 * What *is* real, and what this writes: the managed-storage policy the
 * extension's `chrome.storage.managed` bridge already reads, at
 * `HKLM\SOFTWARE\Policies\{browser}\3rdparty\extensions\<id>\policy` — the
 * exact key and value names `tests/phase11/WINDOWS.md` has walked a person
 * through typing by hand since Phase 11, for both Chrome and Edge (both
 * Chromium, both honour the same key shape). `bridgeToken` is the plaintext
 * `ipc.key` hex already produced by `KeyStore.loadOrCreate()` earlier in the
 * install — never a second, independently generated secret, for the reason
 * `daemon.ts`'s own `bridgeToken` option doc comment already gives: a
 * genuine install must never have two secrets to keep in step.
 */

const POLICY_HIVES = [
  'HKLM\\SOFTWARE\\Policies\\Google\\Chrome',
  'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge',
] as const;

export function extensionPolicyKeys(
  extensionId: string = CLOAK_EXTENSION_IDS[0] ?? '',
): readonly string[] {
  return POLICY_HIVES.map(
    (hive) => `${hive}\\3rdparty\\extensions\\${extensionId}\\policy`,
  );
}

export function bridgeUrlFor(port: number = BRIDGE_PORT): string {
  return `http://127.0.0.1:${String(port)}/policy`;
}

/** One `reg add` per key per value — `reg` takes one value at a time. */
export function writeExtensionPolicyArgs(
  bridgeToken: string,
  bridgeUrl: string = bridgeUrlFor(),
  extensionId: string = CLOAK_EXTENSION_IDS[0] ?? '',
): readonly (readonly string[])[] {
  return extensionPolicyKeys(extensionId).flatMap((key) => [
    ['add', key, '/v', 'bridgeToken', '/t', 'REG_SZ', '/d', bridgeToken, '/f'],
    ['add', key, '/v', 'bridgeUrl', '/t', 'REG_SZ', '/d', bridgeUrl, '/f'],
  ]);
}

/** Deletes the whole `policy` key, not just the two values, mirroring `dns.ts`'s `reg delete`. */
export function deleteExtensionPolicyArgs(
  extensionId: string = CLOAK_EXTENSION_IDS[0] ?? '',
): readonly (readonly string[])[] {
  return extensionPolicyKeys(extensionId).map((key) => ['delete', key, '/f']);
}

export async function writeExtensionPolicy(
  bridgeToken: string,
  runner: CommandRunner,
): Promise<void> {
  for (const args of writeExtensionPolicyArgs(bridgeToken)) {
    mustSucceed(
      await runner.run('reg', args),
      `write the extension bridge policy key ${args[1] ?? ''}`,
    );
  }
}

/**
 * Removes the policy key for both browsers. Idempotent — a key that was
 * never written (the extension was never loaded in that browser) is not an
 * error, matching `dns.ts`'s own tolerant `reg delete` handling: `reg delete`
 * on a missing key exits non-zero and says "unable to find", which is not a
 * real failure here.
 */
export async function deleteExtensionPolicy(runner: CommandRunner): Promise<void> {
  for (const args of deleteExtensionPolicyArgs()) {
    const result = await runner.run('reg', args);
    if (result.code !== 0 && !/unable to find/i.test(result.stderr)) {
      mustSucceed(result, `remove the extension bridge policy key ${args[1] ?? ''}`);
    }
  }
}
