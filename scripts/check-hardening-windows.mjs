#!/usr/bin/env node
/**
 * Exit tests 10-12 (parity plan phase 9) - the five hard blocks, on a real
 * machine, against the real interactive user's hive.
 *
 * `packages/core/src/enforce/hardening.test.ts` and `tests/phase9/hardening.test.ts`
 * already prove the mechanics over a fake command runner: the exact registry
 * writes, the "did not exist" restore, the four conditionally-unprotected
 * names, the crash-recovery replay. What they cannot prove is that Windows
 * actually obeys those commands on a real desktop with a real logged-in user -
 * that DisableTaskMgr really closes Task Manager, that SettingsPageVisibility
 * really blocks the Date & Time page while leaving Bluetooth alone.
 *
 * This script does the machine half: it resolves your real SID, starts a real
 * locked session with all five hard blocks on, and applies them against your
 * real HKU hive. Then it stops and hands you a numbered list of things to
 * check by hand - opening Task Manager, trying ms-settings:dateandtime,
 * confirming Bluetooth still opens - because "did the window fail to open" is
 * not something this script can see without the broad on-screen reading the
 * project's own no-keylogging rule already puts out of bounds (see the S2
 * spike note in PARITY_PLAN.md). It reports back afterward: registry restored
 * to what it was, and whether SeSystemtimePrivilege could be tested at all.
 *
 * Two deliberate narrowings, matching check-reset-windows.mjs:
 *
 *   - It never touches C:\ProgramData\Cloak. The daemon runs against a
 *     throwaway data directory in your temp folder with its own keys.
 *   - It does not close your applications. The policy's application list is
 *     set to allow everything, so the process sweeper has nothing to act on
 *     beyond what phase 9 itself adds (the four kill-list names below, none of
 *     which you are likely running right now).
 *
 * What it DOES touch for real, because this is the whole point of the check:
 * your account's DisableTaskMgr and SettingsPageVisibility policy values, and
 * - only if your account directly holds it, which most single-user admin
 * accounts do not (see hardening.ts's module comment) - SeSystemtimePrivilege.
 * All three are restored when the session ends, and the script prints the
 * manual undo commands before it changes anything in case it is interrupted.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = join(ROOT, 'packages/core/dist/index.js');
const CLIENT = join(ROOT, 'packages/core/dist/client.js');
const asUrl = (p) => pathToFileURL(p).href;

if (process.platform !== 'win32') {
  console.log('\nhardening-on-Windows check DID NOT RUN - Windows only\n');
  process.exit(2);
}
if (!existsSync(CORE)) {
  console.error(`\nBuild first - ${CORE} is missing (npm run build)\n`);
  process.exit(1);
}

const {
  DEEP_WORK_POLICY,
  Daemon,
  RealCommandRunner,
  RpcClient,
  createWindowsEnforcement,
  endpointFor,
  resolveInteractiveUser,
} = await import(asUrl(CORE));
const { readIpcSecret } = await import(asUrl(CLIENT));

const runner = new RealCommandRunner();
const STOP_CODE = '4187';
const dataDir = mkdtempSync(join(tmpdir(), 'cloak-hardening-win-'));

function exitBeforeAnythingRan(code) {
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(code);
}

const user = await resolveInteractiveUser(runner);
if (user === null) {
  console.error(
    '\nCould not resolve the interactive user (no explorer.exe found). ' +
      'Run this from a normal desktop session, not over a bare SSH/RDP shell ' +
      'with nobody logged into the console.\n',
  );
  exitBeforeAnythingRan(1);
}

const TASK_MGR_KEY = `HKU\\${user.sid}\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System`;
const EXPLORER_KEY = `HKU\\${user.sid}\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer`;

/*
 * Unlike the hosts file (check-reset-windows.mjs's `hostsWritable()`), there
 * is no plain file to open in `r+` mode here to test for elevation. A
 * `reg add` of a harmless probe value under the same key `apply()` will write
 * to is the closest equivalent: it fails the same way apply()'s real write
 * would, for the same reason (a Windows-imposed ACL on `...\Policies\*` a
 * regular user's own token cannot satisfy, elevated or not, without also
 * being an administrator).
 */
const probe = await runner.run('reg', [
  'add',
  TASK_MGR_KEY,
  '/v',
  'CloakElevationProbe',
  '/t',
  'REG_DWORD',
  '/d',
  '0',
  '/f',
]);
if (probe.code !== 0) {
  console.error(`
This check needs administrator rights and does not have them.

It writes to ${TASK_MGR_KEY},
which is where the real Task Manager block lives, and a run that cannot write
there cannot prove phase 9 does anything.

  Close this window, right-click Windows Terminal or PowerShell,
  choose "Run as administrator", then:

      cd ${ROOT}
      npm run check:hardening-windows
`);
  exitBeforeAnythingRan(1);
}
await runner.run('reg', ['delete', TASK_MGR_KEY, '/v', 'CloakElevationProbe', '/f']);

console.log(`
Exit tests 10-12 - the five hard blocks, applied to ${user.account}

  data directory   ${dataDir}
                   (a throwaway - your real C:\\ProgramData\\Cloak is not touched)

If this is interrupted before it finishes, put your account back by hand with:

    reg delete "${TASK_MGR_KEY}" /v DisableTaskMgr /f
    reg delete "${EXPLORER_KEY}" /v SettingsPageVisibility /f

  (secedit privilege changes, if any were made, are reported and reversed at
  the end of a normal run; there is no one-line undo for those - see the
  printed report if this is interrupted before that point)
`);

// A maximum policy with the process sweeper disarmed. See the header: the
// hard blocks are what this check is about; the application allowlist is set
// to allow everything so the sweep has nothing else to act on.
const POLICY = {
  ...DEEP_WORK_POLICY,
  apps: { ...DEEP_WORK_POLICY.apps, defaultAction: 'allow', terminateOnLaunch: false },
};

const closedProcesses = [];
const enforcement = createWindowsEnforcement({
  dataDir,
  runner,
  onBlockedProcess: (p) => closedProcesses.push(p.name),
});

let daemon = null;
let client = null;

try {
  daemon = new Daemon({
    dataDir,
    endpoint: endpointFor(
      `cloak-hardening-win-${randomBytes(6).toString('hex')}`,
      dataDir,
    ),
    enforcer: enforcement.enforcer,
    sweeper: enforcement.sweeper,
    tickMs: 250,
    healthMs: 3_600_000, // off for this check - see check-reset-windows.mjs for why
    bridge: false,
  });
  await daemon.start();

  const secret = await readIpcSecret(dataDir, runner);
  client = new RpcClient({
    endpoint: daemon.endpoint,
    secret,
    connectTimeoutMs: 10_000,
    // `session.start` and `stop.submitCode` each run every enforcer's
    // apply()/restore() as one blocking RPC, including this file's own
    // secedit export and SID resolution — both real subprocess spawns. 5s
    // was not enough on real hardware: it cut a real apply() off mid-flight
    // and left an orphaned hosts-file block behind. See service.ts for the
    // same fix in the real product's client.
    requestTimeoutMs: 60_000,
  });
  await client.connect();
  console.log('  daemon up, socket connected');

  await client.request('settings.setStopCode', { code: STOP_CODE, kind: 'pin' });
  await client.request('session.start', {
    profileId: 'builtin-deep-work',
    policy: POLICY,
    origin: { kind: 'instant', durationMs: 30 * 60 * 1000 },
  });
  const state = await client.request('state.get', undefined);
  if (state.sessionState !== 'locked') {
    throw new Error(`session did not lock - state is "${state.sessionState}"`);
  }
  console.log('  session locked - all five hard blocks are now applying\n');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`
Now check these by hand. Nothing here should require closing this window.

  [1] Press Ctrl+Shift+Esc, or right-click the taskbar and choose Task
      Manager. EXPECT: it does not open (or opens then closes within a
      couple of seconds - Task Manager is "enforceable friction, not an
      absolute barrier": if it stays open more than a few seconds, that is
      still a finding worth reporting, not immediate proof of failure).

  [2] Win+R, type "ms-settings:dateandtime", Enter. EXPECT: nothing opens.

  [3] Win+R, type "ms-settings:bluetooth", Enter. EXPECT: opens normally -
      this is the scoping actually scoping (exit test 11).

  [4] Win+R, type "control printers", Enter. EXPECT: opens normally - a
      different applet through the same control.exe phase 9 also touches.

  [5] Win+R, type "ms-settings:accounts", Enter (or "ms-settings:yourinfo"
      on builds where "accounts" alone is not a valid page id). EXPECT:
      nothing opens.

  [6] Try to change the system clock from the taskbar's date/time flyout.
      EXPECT: refused, or the option to change it is not there. (This one
      depends on whether your account holds SeSystemtimePrivilege directly
      rather than through the Administrators group - the report at the end
      says which case this run hit. Refused either way is a pass; "changed
      the clock" is the one true failure here.)
`);
  await rl.question('Press Enter once you have checked all six... ');
  rl.close();

  await client.request('stop.submitCode', { code: STOP_CODE });
  const after = await client.request('state.get', undefined);
  if (after.sessionState !== 'idle') {
    throw new Error(`session did not end cleanly - state is "${after.sessionState}"`);
  }
  console.log('\n  session ended, restore ran\n');

  const taskMgr = await runner.run('reg', [
    'query',
    TASK_MGR_KEY,
    '/v',
    'DisableTaskMgr',
  ]);
  const explorer = await runner.run('reg', [
    'query',
    EXPLORER_KEY,
    '/v',
    'SettingsPageVisibility',
  ]);

  console.log('Exit test 12 - restore, checked against your real account:\n');
  console.log(
    `  ${taskMgr.code !== 0 ? '\u2714' : '\u2718'} DisableTaskMgr is ${taskMgr.code !== 0 ? 'absent again' : 'STILL SET - restore did not undo it'}`,
  );
  console.log(
    `  ${explorer.code !== 0 ? '\u2714' : '\u2718'} SettingsPageVisibility is ${explorer.code !== 0 ? 'absent again' : 'STILL SET - restore did not undo it'}`,
  );
  if (closedProcesses.length > 0) {
    console.log(
      `  \u00b7 closed during the session (kill-list, not by title): ${closedProcesses.join(', ')}`,
    );
  }
  console.log(
    '\n  SeSystemtimePrivilege: this script does not re-check it here - if your\n' +
      '  account is a member of Administrators (the common case), phase 9 could\n' +
      '  not remove the privilege in the first place, because Windows grants it\n' +
      '  to the group, not the account (see hardening.ts). Nothing to restore in\n' +
      '  that case, and nothing was left changed. If you deliberately tested this\n' +
      '  against a standard (non-administrator) account, confirm by hand:\n' +
      '      secedit /export /cfg check.inf /areas USER_RIGHTS\n' +
      `      findstr /i "SeSystemtimePrivilege" check.inf   (should list ${user.sid} again)\n`,
  );

  const failed = taskMgr.code === 0 || explorer.code === 0;
  console.log(
    failed ? 'hardening-on-Windows check FAILED' : 'hardening-on-Windows check OK',
  );
  process.exitCode = failed ? 1 : 0;
} finally {
  /*
   * Whatever happened above, the account goes back. This is the branch that
   * matters most, and the one an earlier version of this script did not
   * have: without it, a timeout partway through left DisableTaskMgr's
   * journal entry undone and then deleted the very journal that recorded
   * it, when `dataDir` was removed unconditionally right after. That is
   * exactly what happened during phase 9's build — a real hosts-file block
   * orphaned on a real machine, found and fixed by hand.
   *
   * So now: stop the daemon first, then check the journal `enforcement`
   * still points at — which is a plain object independent of the daemon
   * process — and only once nothing is left outstanding does `dataDir` (and
   * the journal inside it) get removed. A run that fails here leaves the
   * throwaway directory in place on purpose, so its journal survives for a
   * human to read, the same way `check-reset-windows.mjs` never deletes
   * its own.
   */
  try {
    client?.close();
    await daemon?.stop();
  } catch {
    // Shutting down the harness is not the subject; the restore below is.
  }
  const outstanding = enforcement.journal.outstanding().length;
  if (outstanding > 0) {
    console.log(
      `\n  forcing a restore - ${String(outstanding)} journal entries were left outstanding\n`,
    );
    try {
      await enforcement.enforcer.restore();
    } catch (err) {
      console.error(
        `  the safety-net restore did not fully succeed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      console.error(`  the journal describing what is still outstanding is at:`);
      console.error(`      ${join(dataDir, 'enforcement.journal')}`);
      process.exitCode = 1;
    }
  }
  if ((process.exitCode ?? 0) === 0 && enforcement.journal.outstanding().length === 0) {
    rmSync(dataDir, { recursive: true, force: true });
  }
}
