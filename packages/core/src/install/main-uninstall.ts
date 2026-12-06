#!/usr/bin/env node
/**
 * `cloak-uninstall` — the checks and cleanup an NSIS uninstaller script
 * cannot do on its own.
 *
 * Invoked by `packages/ui/resources/installer.nsh`'s `customUnInstall`
 * macro, the same `ELECTRON_RUN_AS_NODE=1` technique `main-install.ts` uses
 * and for the same reason (see its own doc comment).
 *
 * Two exit codes the NSIS script branches on:
 *
 *   0   safe to continue removing files
 *   20  refused — a session is locked; the NSIS script aborts the uninstall
 *       and shows `detail` in a message box, matching the promise
 *       `docs/RECOVERY.md`'s uninstall section already documents
 *
 * When it is safe to continue, this also does the cleanup an uninstaller
 * removing files cannot express on its own: ends and deletes the Scheduled
 * Task, removes every account's "open Cloak when I sign in" task
 * (`sign-in-tasks.ts`), and removes the extension's bridge-credential registry
 * key for both browsers. It deliberately does **not** duplicate `restoreFromJournal`'s
 * logic — the NSIS script shells out to the already-installed
 * `cloak-recover.exe` for that, immediately after this script exits 0, so
 * there is exactly one restore mechanism for both the end-user-facing tool
 * and the uninstaller to share, not two that could drift apart.
 */
import process from 'node:process';
import { RealCommandRunner } from '../enforce/ports.js';
import { defaultDataDir } from '../keys/key-store.js';
import { defaultEndpoint } from '../ipc/transport.js';
import { checkLockState } from './uninstall-check.js';
import { deleteExtensionPolicy } from './extension-policy.js';
import { ScheduledTaskInstaller } from './scheduled-task.js';
import { removeSignInTasks } from './sign-in-tasks.js';

/**
 * Exit code for "a session is locked". Deliberately not 1: Node and Electron
 * exit 1 on any crash, and the NSIS script must never read a crash as a lock.
 */
export const EXIT_REFUSED = 20; // must match CLOAK_UNINSTALL_REFUSED in installer.nsh

function flag(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found?.slice(prefix.length);
}

async function main(): Promise<number> {
  const dataDir = flag('data-dir') ?? defaultDataDir();
  const endpoint = flag('endpoint') ?? defaultEndpoint();
  const runner = new RealCommandRunner();

  const result = await checkLockState(dataDir, endpoint, runner);
  process.stdout.write(`cloak-uninstall: ${result.decision} — ${result.detail}\n`);
  if (result.decision === 'refuse') {
    return EXIT_REFUSED;
  }

  process.stdout.write('cloak-uninstall: removing the background task\n');
  await new ScheduledTaskInstaller(runner).uninstall('Cloak-Watchdog');

  process.stdout.write('cloak-uninstall: removing the open-at-sign-in tasks\n');
  const signIn = await removeSignInTasks(runner);
  process.stdout.write(
    `cloak-uninstall: removed ${String(signIn.length)} sign-in task(s)${signIn.length === 0 ? '' : `: ${signIn.join(', ')}`}\n`,
  );

  process.stdout.write('cloak-uninstall: removing the extension bridge policy\n');
  await deleteExtensionPolicy(runner);

  process.stdout.write('cloak-uninstall: done — cloak-recover.exe runs next\n');
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    // A failure here should not be the reason someone cannot uninstall —
    // the same reasoning `checkLockState`'s own "service unreachable means
    // proceed" default already applies. Reported, not swallowed silently.
    process.stderr.write(
      `cloak-uninstall: continuing despite an error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 0;
  });
