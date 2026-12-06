#!/usr/bin/env node
/**
 * `cloak-install` — everything the NSIS installer cannot do itself, run once
 * at install time.
 *
 * Invoked by `packages/ui/resources/installer.nsh`'s `customInstall` macro
 * through the packaged Electron binary under `ELECTRON_RUN_AS_NODE=1` — the
 * same one-shot-script technique `packages/ui/src/main/service.ts` already
 * uses for dev-mode, appropriate here because this script runs once and
 * exits, unlike `cloak-core`/`cloak-watchdog`, which need a stable, separate
 * process identity for as long as the machine is on (see `build-sea.mjs`'s
 * own doc comment for why those two are real SEA binaries and this is not).
 *
 * Order matters and is deliberate:
 *
 *   1. Restrict the data directory's ACL (`install/data-dir-acl.ts`) —
 *      before anything is written into it, so every file created afterward
 *      inherits the restriction rather than needing a second pass.
 *   2. Load or create the keys (`KeyStore.loadOrCreate()`) — the exact same
 *      code `cloak-core` itself calls on first boot, not a second key-
 *      generation path. This also DPAPI-wraps them for real, for the first
 *      time, since this runs as the elevated installer rather than a test.
 *   3. Write the extension's managed-storage bridge credentials
 *      (`install/extension-policy.ts`) from the plaintext secret step 2 just
 *      produced — before either background process starts, so a browser
 *      that reads the policy key immediately after install sees a real
 *      token, never a placeholder.
 *   4. Register and start the Scheduled Task (`install/scheduled-task.ts`) —
 *      last, since everything it needs (the ACL, the keys, the policy key)
 *      must already be in place before `cloak-watchdog` — and, as its own
 *      child, `cloak-core` — actually starts.
 *
 * Exits 0 on success, non-zero on the first failure — the NSIS script aborts
 * the install and shows the message on stderr rather than leaving a half-
 * configured machine that reports itself installed.
 */
import { mkdir } from 'node:fs/promises';
import process from 'node:process';
import { RealCommandRunner } from '../enforce/ports.js';
import { KeyStore, defaultDataDir } from '../keys/key-store.js';
import { restrictDataDir } from './data-dir-acl.js';
import { writeExtensionPolicy } from './extension-policy.js';
import { ScheduledTaskInstaller } from './scheduled-task.js';

function flag(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found?.slice(prefix.length);
}

async function main(): Promise<void> {
  const installDir = flag('install-dir');
  if (installDir === undefined) {
    throw new Error('--install-dir is required');
  }
  const dataDir = flag('data-dir') ?? defaultDataDir();
  const runner = new RealCommandRunner();

  // icacls fails with "cannot find the file specified" on a fresh machine,
  // where nothing has created the data directory yet (VM test X52/X56).
  await mkdir(dataDir, { recursive: true });
  process.stdout.write(`cloak-install: restricting ${dataDir}\n`);
  await restrictDataDir(dataDir, runner);

  process.stdout.write('cloak-install: generating keys\n');
  const keys = await new KeyStore(`${dataDir}\\keys`).loadOrCreate();

  process.stdout.write('cloak-install: writing the extension bridge policy\n');
  await writeExtensionPolicy(keys.ipcSecret.toString('hex'), runner);

  process.stdout.write('cloak-install: registering the background task\n');
  await new ScheduledTaskInstaller(runner).install({
    name: 'Cloak-Watchdog',
    description: 'Keeps the Cloak enforcement service running.',
    command: `${installDir}\\cloak-watchdog.exe`,
    args: [`--core=${installDir}\\cloak-core.exe`, `--core-args=--data-dir=${dataDir}`],
  });

  process.stdout.write('cloak-install: done\n');
}

main().catch((err: unknown) => {
  process.stderr.write(
    `cloak-install failed: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exitCode = 1;
});
