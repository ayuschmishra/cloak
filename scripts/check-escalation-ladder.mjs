#!/usr/bin/env node
/**
 * Exit tests 6 (its non-force-install half) and 7 (parity plan phase 11b) —
 * the escalation ladder against a real browser, on a real machine.
 *
 * `browser-guard.test.ts` and `daemon.test.ts`'s "the escalation ladder" suite
 * already prove the mechanics over a fake command runner and a fake process
 * list: the rate limit, the ask-then-force sequence, which executables get
 * targeted for which reason. What they cannot prove is that `taskkill`
 * actually closes a real browser window, that the real Windows hosts file
 * actually stops a real navigation, or that a real, developer-mode-loaded
 * copy of the extension actually receives managed policy the way
 * `tests/phase11/WINDOWS.md` Step 3 found it does on this machine.
 *
 * This script is the other half of that walkthrough: a real daemon, with real
 * Windows enforcement and a real `BrowserGuard`, listening on the same
 * bridge port and token WINDOWS.md Step 3 told you to put in the registry —
 * so the extension you already loaded and confirmed talks to *this* process.
 *
 * ## What it touches for real, because this is the whole point of the check
 *
 * - **Your real hosts file** — a `urlRules` deny on `example.com`, sunk only
 *   once the extension is confirmed absent, exactly the way stage 1 of the
 *   ladder is supposed to work.
 * - **Whatever browser you are testing with** — `taskkill`, ask then force,
 *   against `chrome.exe`/`msedge.exe`/`brave.exe` (heartbeat gone quiet or
 *   incognito uncovered) or `firefox.exe`/etc. (open at all). This is real:
 *   the browser genuinely closes. Close anything you would mind losing first.
 * - **Registry policy under Strict lockdown** (`DisableTaskMgr`,
 *   `SettingsPageVisibility`) — the same five hard blocks Check H1
 *   (`tests/phase9/WINDOWS.md`) already walked you through, restored the same
 *   way when the session ends. Not the subject of this check, but Strict
 *   brings the whole bundle; there is no way to ask for just the website
 *   allowlist half of it.
 *
 * ## What it does not touch
 *
 * Your real `C:\ProgramData\Cloak` — this runs a throwaway daemon against its
 * own data directory, the same narrowing every real-machine check since phase
 * 8 has used. Applications other than the browser you are testing with are
 * left alone: the test policy's app list allows everything and does not
 * terminate on launch.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, openSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = join(ROOT, 'packages/core/dist/index.js');
const CLIENT = join(ROOT, 'packages/core/dist/client.js');
const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
const asUrl = (p) => pathToFileURL(p).href;

if (process.platform !== 'win32') {
  console.log('\nescalation-ladder check DID NOT RUN - Windows only\n');
  process.exit(2);
}
if (!existsSync(CORE)) {
  console.error(`\nBuild first - ${CORE} is missing (npm run build)\n`);
  process.exit(1);
}

const {
  Daemon,
  RealCommandRunner,
  RpcClient,
  BrowserGuard,
  createWindowsEnforcement,
  endpointFor,
  STUDY_POLICY,
} = await import(asUrl(CORE));
const { readIpcSecret } = await import(asUrl(CLIENT));

// Must match what tests/phase11/WINDOWS.md Step 3 told you to put in the
// registry — override with the same env vars if you used different values.
const BRIDGE_PORT = Number(process.env.CLOAK_BRIDGE_PORT ?? 47_199);
const BRIDGE_TOKEN = process.env.CLOAK_BRIDGE_TOKEN ?? 'e1-test-token-change-me';

const runner = new RealCommandRunner();
const STOP_CODE = '5926';
const dataDir = mkdtempSync(join(tmpdir(), 'cloak-escalation-'));

function exitBeforeAnythingRan(code) {
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(code);
}

// Same probe as check-enforcement.mjs: opening the file for writing tests the
// exact capability this check needs and has no other way to fail.
function hostsWritable() {
  try {
    closeSync(openSync(HOSTS, 'r+'));
    return true;
  } catch {
    return false;
  }
}

if (!hostsWritable()) {
  console.error(`
This check needs administrator rights and does not have them.

It edits the real hosts file and, under Strict lockdown, your real Task
Manager and Settings policy - a normal terminal cannot make those changes.

  Close this window, right-click Windows Terminal or PowerShell,
  choose "Run as administrator", then:

      cd ${ROOT}
      node scripts/check-escalation-ladder.mjs
`);
  exitBeforeAnythingRan(1);
}

console.log(`
Phase 11b escalation ladder - a real browser, a real hosts file

  data directory   ${dataDir}
                   (a throwaway - your real C:\\ProgramData\\Cloak is not touched)
  bridge           http://127.0.0.1:${String(BRIDGE_PORT)}/policy
  bridge token     ${BRIDGE_TOKEN}
                   (must match what you put in the registry - WINDOWS.md Step 3)

This WILL close a real browser window once the ladder escalates. Close
anything you would mind losing before continuing.

If this is interrupted before it finishes, restore your account by hand with:

    reg delete "HKU\\<your SID>\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System" /v DisableTaskMgr /f
    reg delete "HKU\\<your SID>\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer" /v SettingsPageVisibility /f

  (find <your SID> with: whoami /user)
`);

// STUDY_POLICY as the base rather than hand-rolled from scratch — every field
// `validate.ts` checks (minBreakMs > 0, earnRatio in range, a well-formed
// lock, and the rest) is already known-good, proven by the whole test suite,
// so this can only fail in the two ways it deliberately overrides. Strict
// lockdown is what makes websiteAllowlist required and gives the ladder
// something to escalate about; apps left wide open so nothing but the
// browser you are testing with is ever touched by the process sweeper.
const TEST_POLICY = {
  ...STUDY_POLICY,
  websites: {
    ...STUDY_POLICY.websites,
    allow: [],
    deny: [],
    allowCategories: [],
    denyCategories: [],
    // A plain host, so hostOnlySinkableDenyHosts can fold it into stage 1 -
    // pick something well-known and harmless so watching it fail is obvious.
    urlRules: [{ pattern: 'example.com', action: 'deny' }],
  },
  apps: {
    ...STUDY_POLICY.apps,
    allow: [],
    deny: [],
    defaultAction: 'allow',
    terminateOnLaunch: false,
  },
  youtube: { ...STUDY_POLICY.youtube, enabled: false },
};

const closedProcesses = [];
const enforcement = createWindowsEnforcement({
  dataDir,
  runner,
  onBlockedProcess: (p) => closedProcesses.push(p.name),
});
const browserGuard = new BrowserGuard({
  runner,
  // Long enough to actually see the "asked" moment separately from the
  // "forced" one; short enough not to make the walkthrough drag.
  graceMs: 20_000,
  onKilled: (exes, reason) => {
    console.log(`  [ladder] closed ${exes.join(', ')} - reason: ${reason}`);
  },
});

let daemon = null;
let client = null;

try {
  daemon = new Daemon({
    dataDir,
    endpoint: endpointFor(`cloak-escalation-${randomBytes(6).toString('hex')}`, dataDir),
    enforcer: enforcement.enforcer,
    sweeper: enforcement.sweeper,
    browserGuard,
    tickMs: 1_000,
    healthMs: 5_000,
    bridge: true,
    bridgePort: BRIDGE_PORT,
    bridgeToken: BRIDGE_TOKEN,
    onLog: (level, message) => {
      const ts = new Date().toLocaleTimeString();
      console.log(`  [${ts}] ${level}: ${message}`);
    },
  });
  await daemon.start();

  const secret = await readIpcSecret(dataDir, new RealCommandRunner());
  client = new RpcClient({
    endpoint: daemon.endpoint,
    secret,
    connectTimeoutMs: 10_000,
    requestTimeoutMs: 60_000,
  });
  await client.connect();
  console.log('  daemon up, socket connected, bridge listening\n');

  await client.request('settings.setStopCode', { code: STOP_CODE, kind: 'pin' });
  await client.request('session.start', {
    profileId: null,
    policy: TEST_POLICY,
    origin: { kind: 'instant', durationMs: 45 * 60 * 1000 },
  });
  const state = await client.request('state.get', undefined);
  if (state.sessionState !== 'locked') {
    throw new Error(`session did not lock - state is "${state.sessionState}"`);
  }
  console.log('  session locked - the website filter is required from this point\n');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`
Now, in the browser where you loaded the extension and confirmed Step 3:

  [1] Visit http://example.com/ - EXPECT: loads normally. The rule above is
      not sunk yet; the extension is enforcing it directly.

  [2] Disable the extension (edge://extensions or chrome://extensions).
      Wait at least 60 seconds (the website heartbeat's own timeout) - log
      lines above will start naming "unheard" once it trips.

  [3] Re-visit http://example.com/ - EXPECT: now fails to load. That is
      stage 1, hosts-only, with the browser itself still running.

  [4] Keep the browser open. Within a tick or two more, expect a
      "[ladder] closed ..." line above and the browser window closing on its
      own - stage 2.

  [5] Re-open the browser, re-disable the extension (up to two more times).
      EXPECT: a close within 60 seconds of the last one does not happen -
      the cooldown holding. After the third close this session, expect no
      further closes however long you leave it disabled - the budget spent,
      reported in the log above.

  [6] To test incognito instead: re-enable the extension, turn OFF "Allow in
      incognito" for it, start again from step 2 but open an incognito
      window this time instead of disabling the extension. Same ladder,
      "incognito-not-covered" in the log instead of "unheard".

Press Enter once you are done testing (any point in the ladder) to end the
session and restore everything...
`);
  await rl.question('');
  rl.close();

  await client.request('stop.submitCode', { code: STOP_CODE });
  const after = await client.request('state.get', undefined);
  if (after.sessionState !== 'idle') {
    throw new Error(`session did not end cleanly - state is "${after.sessionState}"`);
  }
  console.log('\n  session ended, restore ran\n');

  if (closedProcesses.length > 0) {
    console.log(`  closed during the session: ${closedProcesses.join(', ')}`);
  }
  console.log(
    'escalation-ladder check finished - see the log above for what actually happened',
  );
  console.log(
    'report anything that did not match the expectations in tests/phase11/WINDOWS.md',
  );
} finally {
  // Same ordering as check-hardening-windows.mjs and check-enforcement.mjs,
  // and for the same reason: stop the daemon, force a restore if anything was
  // left outstanding, and only delete the throwaway directory once nothing
  // is - a real orphaned hosts-file block during phase 9's own testing is
  // exactly what this ordering exists to prevent from happening again.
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
