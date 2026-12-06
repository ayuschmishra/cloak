#!/usr/bin/env node
/**
 * Exit test 16 — a real locked session, ended by a real reset, on a real machine.
 *
 * `tests/phase8/reset-completes.test.ts` already proves this over fakes: a real
 * daemon, a real socket, the real Windows enforcement stack, and a fake command
 * runner underneath it. What it cannot prove is that the commands Cloak issues
 * do what Cloak believes, or that the reset's restore path puts *this* machine
 * back. A fake file store being byte-identical to itself is not R2.
 *
 * So this is that test with the last two fakes removed. It:
 *
 *   1. records the machine — hosts bytes, firewall policy, DNS per adapter, the
 *      browser DoH policy values
 *   2. starts a real **maximum** session through a real daemon over a real pipe
 *   3. checks the machine really is restricted, so a later "it was restored"
 *      means something
 *   4. starts a reset, waits half of it, and checks **nothing has lifted yet**
 *   5. lets the countdown finish, which is the path under test
 *   6. compares every recorded value, byte for byte
 *
 * ## The one substitution, and why it is only one
 *
 * `reset.durationMs`. Nobody can sit through 48 hours to run a check, so the
 * countdown here is a few seconds. Everything else is real, including the
 * clocks — this does not inject a clock source, it shortens the wait and then
 * genuinely waits it out. That seam exists on `DaemonOptions` and nowhere else:
 * not a policy, not a setting, not an RPC, because design rule R9 forbids a
 * countdown anything on the machine can shorten. The first assertion below is
 * that the shipped default is still 48 hours, so a build that quietly shortened
 * the real thing fails here rather than passing on its own substitution.
 *
 * ## Two deliberate narrowings, so this cannot cost you anything
 *
 * **It never touches `C:\ProgramData\Cloak`.** The daemon runs against a
 * throwaway data directory in your temp folder with its own keys, so a real
 * session, a real countdown and a real stop code of yours are all untouchable
 * from here.
 *
 * **It does not close your applications.** A maximum policy is an application
 * allowlist, and a real daemon sweeps for processes outside it — on a real
 * machine that means closing your browser, your editor and whatever else you
 * had open. The claim exit test 16 makes is about hosts, firewall and DNS, and
 * the process layer has no persistent state to restore, so it is switched off
 * here by running the policy with `apps.defaultAction: 'allow'`. Every mutation
 * the test is actually about is untouched by that.
 *
 * The one exception is a VPN client: at maximum those are closed by name
 * regardless of the allowlist, so close yours before running this, or expect it
 * to be closed for you. It is reported if it happens.
 *
 * If this is interrupted between 2 and 5 — a power cut, a forced reboot — the
 * enforcement journal on disk still describes everything that was changed, and
 * the recovery commands are printed before anything is touched.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = join(ROOT, 'packages/core/dist/index.js');
const CLIENT = join(ROOT, 'packages/core/dist/client.js');
const asUrl = (p) => pathToFileURL(p).href;

/** Long enough to see the countdown hold, short enough to run in a gate. */
const RESET_MS = 8_000;
const STOP_CODE = '8261';
const DEEP_WORK_PROFILE_ID = 'builtin-deep-work';

const failures = [];
let step = 0;
const check = (name, ok, detail = '') => {
  step++;
  if (ok) console.log(`  ✔ ${name}`);
  else {
    console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};
const note = (text) => console.log(`  · ${text}`);
const sha = (text) =>
  createHash('sha256')
    .update(text ?? '', 'utf8')
    .digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (process.platform !== 'win32') {
  // Exit 2, not 0: "did not run" is not "passed". The gate runner reads this
  // code and prints SKIP rather than PASS.
  console.log('\nreset-on-Windows check DID NOT RUN — Windows only\n');
  process.exit(2);
}
if (!existsSync(CORE)) {
  console.error(`\nBuild first — ${CORE} is missing (npm run build)\n`);
  process.exit(1);
}

const {
  DEEP_WORK_POLICY,
  Daemon,
  DOH_POLICY_KEYS,
  RESET_DURATION_MS,
  RealCommandRunner,
  RpcClient,
  createWindowsEnforcement,
  endpointFor,
  parseAdapters,
  parseFirewallProfiles,
  restoreFromJournal,
} = await import(asUrl(CORE));
const { readIpcSecret } = await import(asUrl(CLIENT));

const runner = new RealCommandRunner();
const dataDir = mkdtempSync(join(tmpdir(), 'cloak-reset-win-'));
const HOSTS = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\drivers\\etc\\hosts`;

/**
 * Leave without leaving litter.
 *
 * The data directory is created before the elevation check, because the message
 * that check prints names it. An unelevated attempt is the most likely way this
 * script is ever run, so it must not deposit an empty directory in the user's
 * temp folder every time someone forgets to right-click. Only ever called
 * before the daemon exists — once there is a journal in there, the directory is
 * evidence and is kept.
 */
function exitBeforeAnythingRan(code) {
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(code);
}

/** One PowerShell invocation, the same way the firewall adapter runs them. */
const powershell = (script) =>
  runner.run('powershell', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `$ErrorActionPreference = 'Stop'\n${script}`,
  ]);

/**
 * Can this process actually write the hosts file?
 *
 * Asked by opening the file rather than by inferring it from a privilege check,
 * for the reasons `check-enforcement.mjs` sets out at length: `net session`
 * needs the Server service as well as elevation, so it reports the wrong problem
 * on a default Windows 11 install.
 */
async function hostsWritable() {
  try {
    closeSync(openSync(HOSTS, 'r+'));
    return { ok: true };
  } catch (err) {
    const code = err?.code ?? 'unknown';
    const groups = await runner.run('whoami', ['/groups']);
    // S-1-16-12288 is the High Mandatory Level SID: present only when elevated.
    return { ok: false, code, elevated: groups.stdout.includes('S-1-16-12288') };
  }
}

const writable = await hostsWritable();
if (!writable.ok && !writable.elevated) {
  console.error(`
This check needs administrator rights and does not have them.

It starts a real locked session — hosts file, Windows Firewall, DNS — and then
ends it with a real 48-hour reset. A run that cannot make those changes cannot
prove the reset reverses them, which is the whole point of exit test 16.

  Close this window, right-click Windows Terminal or PowerShell,
  choose "Run as administrator", then:

      cd ${ROOT}
      npm run check:reset-windows

Not \`verify:phase8\`. This check is deliberately not part of that gate: the
gate is meant to be safe to re-run at any moment, and this one restricts the
machine for as long as it takes to prove the reset unrestricts it.
`);
  exitBeforeAnythingRan(1);
}
if (!writable.ok) {
  console.error(`
This terminal IS running as administrator, but Windows still refused to open
the hosts file (${writable.code}):

    ${HOSTS}

That is almost always Windows Defender's Controlled Folder Access, which guards
the hosts file against every process regardless of privilege. Either turn it off
(Windows Security → Virus & threat protection → Ransomware protection) or allow
Node through it, then run this again. tests/phase8/WINDOWS.md, check W1, has the
step-by-step version.
`);
  exitBeforeAnythingRan(1);
}

console.log(`
Exit test 16 — a locked session ended by a real reset leaves the machine clean

  data directory   ${dataDir}
                   (a throwaway — your real C:\\ProgramData\\Cloak is not touched)
  countdown        ${String(RESET_MS / 1000)}s standing in for 48 hours

If this is interrupted before it finishes, put the machine back by hand with:

    Remove-NetFirewallRule -Group 'Cloak'
    Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Allow
    notepad ${HOSTS}      (delete the block between the CLOAK SESSION markers)

  The journal describing every change is at:
    ${join(dataDir, 'enforcement.journal')}
`);

/** Everything about this machine that Cloak is able to change. */
async function snapshot() {
  const adapters = parseAdapters(
    (await runner.run('netsh', ['interface', 'ipv4', 'show', 'interfaces'])).stdout,
  );
  const dns = {};
  for (const adapter of adapters) {
    dns[adapter] = (
      await runner.run('netsh', [
        'interface',
        'ipv4',
        'show',
        'dnsservers',
        `name=${adapter}`,
      ])
    ).stdout.trim();
  }
  const registry = {};
  for (const policy of DOH_POLICY_KEYS) {
    const result = await runner.run('reg', ['query', policy.key, '/v', policy.value]);
    registry[`${policy.key}\\${policy.value}`] =
      result.code === 0 ? result.stdout.trim() : 'ABSENT';
  }
  const profiles = parseFirewallProfiles(
    (
      await powershell(
        'Get-NetFirewallProfile -Profile Domain,Private,Public | ' +
          'ForEach-Object { Write-Output "$($_.Name)=$($_.DefaultInboundAction),$($_.DefaultOutboundAction)" }',
      )
    ).stdout,
  );
  return {
    hosts: sha(existsSync(HOSTS) ? readFileSync(HOSTS, 'utf8') : ''),
    profiles,
    dns,
    registry,
  };
}

const cloakRuleCount = async () => {
  const out = await powershell(
    "$r = @(Get-NetFirewallRule -Group 'Cloak' -ErrorAction SilentlyContinue); " +
      'Write-Output "CLOAK_RULE_COUNT=$($r.Count)"',
  );
  const n = /CLOAK_RULE_COUNT=(\d+)/.exec(out.stdout)?.[1];
  // Three states, not two: "could not ask" must never render as "nothing there".
  return { count: n === undefined ? null : Number(n), stderr: out.stderr.trim() };
};

/*
 * A maximum policy with the process sweeper disarmed. See the header: the
 * capability is derived from the lockdown level and cannot be switched off, so
 * the policy is given an application *allowlist that allows everything*, which
 * makes every sweep verdict `allow`. Hosts, firewall and DNS — the three things
 * exit test 16 is a claim about — are unaffected by this, because the firewall's
 * deny-by-default flip is gated on the lockdown level, not on this field.
 */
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
let before;

// The substitution this whole script rests on, asserted before anything runs.
check(
  'the shipped countdown is still 48 hours',
  RESET_DURATION_MS === 48 * 60 * 60 * 1000,
  `${String(RESET_DURATION_MS)}ms`,
);

try {
  before = await snapshot();
  check(
    'the machine was recorded before anything changed',
    Object.keys(before.profiles).length > 0,
    'the firewall profiles could not be read',
  );

  daemon = new Daemon({
    dataDir,
    endpoint: endpointFor(`cloak-reset-win-${randomBytes(6).toString('hex')}`, dataDir),
    enforcer: enforcement.enforcer,
    tickMs: 250,
    // Effectively off. A health tick that returns unhealthy sends a locked
    // session to `failed`, which is a different exit test's subject; here it
    // would decide this one's result for unrelated reasons. `verify()` is called
    // once explicitly below instead, which is the part worth knowing.
    healthMs: 3_600_000,
    bridge: false,
    reset: { durationMs: RESET_MS },
  });
  await daemon.start();

  const secret = await readIpcSecret(dataDir, runner);
  client = new RpcClient({
    endpoint: daemon.endpoint,
    secret,
    connectTimeoutMs: 5_000,
    // 20s was set before phase 9 added a fifth enforcer to this same
    // apply() chain. A real secedit export and SID-resolution call now run
    // on every session.start alongside hosts/firewall/dns/process, which is
    // exactly what pushed check-hardening-windows.mjs's tighter 5s timeout
    // past its limit on real hardware. Matching that script's margin here
    // rather than waiting to find this one the same way.
    requestTimeoutMs: 60_000,
  });
  await client.connect();
  check('a real daemon is up and answering on a real pipe', true);

  await client.request('settings.setStopCode', { code: STOP_CODE, kind: 'pin' });
  await client.request('session.start', {
    profileId: DEEP_WORK_PROFILE_ID,
    policy: POLICY,
    origin: { kind: 'instant', durationMs: 4 * 60 * 60 * 1000 },
  });

  const locked = await client.request('state.get', undefined);
  check('the session is locked', locked.sessionState === 'locked', locked.sessionState);

  // ── the machine really is restricted ────────────────────────────────────────
  // Without this, "it was restored" is a claim about a machine that may never
  // have been changed.

  const hostsLocked = readFileSync(HOSTS, 'utf8');
  check('the hosts file carries the Cloak block', hostsLocked.includes('CLOAK SESSION'));
  check(
    'a distraction domain is actually sunk',
    /^0\.0\.0\.0\s+reddit\.com$/m.test(hostsLocked),
  );

  const appliedRules = await cloakRuleCount();
  check(
    'firewall rules exist in the Cloak group',
    (appliedRules.count ?? 0) > 0,
    `${String(appliedRules.count)} rules — ${appliedRules.stderr.split('\n')[0] ?? ''}`,
  );

  // No `enforcer.verify()` call here, deliberately. The plan belongs to the
  // daemon's session, and building a second one to verify against would compare
  // the machine to a plan carrying a different session id — the hosts marker
  // alone would fail it. The three assertions above read the machine directly,
  // which is the stronger claim anyway: a health boolean says Cloak is content,
  // not that reddit.com is sunk.

  const skipped = enforcement.firewall.outboundBlockSkipped;
  if (skipped !== null && skipped !== undefined) {
    // A legitimate machine-dependent outcome, not a failure: the safety floor
    // declined to flip the outbound default because it could not find an
    // application to allow through. Said out loud, because it means this run
    // exercised a smaller restore than it looks like it did.
    note('the outbound deny-by-default was NOT applied on this machine:');
    note(`  ${skipped}`);
    note('  so the firewall half of the restore below is the rules, not the default');
  } else {
    const nowProfiles = (await snapshot()).profiles;
    const blocked = Object.values(nowProfiles).some((p) => p.outbound === 'Block');
    check('outbound traffic is denied by default while locked', blocked);
  }

  // ── the countdown holds, then finishes ─────────────────────────────────────

  await client.request('reset.start', undefined);
  const started = await client.request('state.get', undefined);
  check(
    'the reset is running',
    started.reset.kind === 'running',
    String(started.reset.kind),
  );

  await sleep(RESET_MS / 2);

  // The assertion a reader should be most suspicious of the absence of. Every
  // other check here would pass just as happily if the reset lifted enforcement
  // the instant it started, which would be the worst possible bug in it: an
  // exit that announces a two-day wait and quietly opens the machine now.
  const halfway = await client.request('state.get', undefined);
  check(
    'halfway through, the session is still locked',
    halfway.sessionState === 'locked',
    halfway.sessionState,
  );
  check(
    'halfway through, the hosts block is still in place',
    readFileSync(HOSTS, 'utf8').includes('CLOAK SESSION'),
  );
  check(
    'halfway through, the firewall rules are still in place',
    ((await cloakRuleCount()).count ?? 0) > 0,
  );

  /*
   * Poll rather than sleep a fixed time: these are real clocks, and a machine
   * busy enough to miss a tick should make this slower, not red.
   *
   * `sessionState` alone is not the settle signal. `endForMasterReset()` flips
   * it to `idle` immediately, but the daemon only clears the stop code and
   * cancels the reset *after* `enforcer.restore()` returns — deliberately
   * last, so a crash mid-restore leaves a countdown that still reads
   * `complete` and can simply be cashed in again. `restore()` here is real
   * `netsh`/`reg`/hosts-file commands, not the instant fakes the acceptance
   * suite drives, so there is a genuine window — tens to hundreds of
   * milliseconds — where `idle` is visible but the cancel has not landed yet.
   * Waiting for `reset.kind === 'not-started'`, the last thing the sequence
   * touches, is what actually proves the whole thing settled.
   */
  const deadline = Date.now() + RESET_MS + 60_000;
  let final = halfway;
  while (Date.now() < deadline) {
    await sleep(250);
    final = await client.request('state.get', undefined);
    if (final.sessionState === 'idle' && final.reset.kind === 'not-started') break;
  }

  check(
    'the countdown ended the session',
    final.sessionState === 'idle',
    final.sessionState,
  );
  // Cleared, because the code is the thing that was forgotten. Handing the
  // machine back locked behind it would be handing back nothing.
  check('the stop code was cleared', final.stopCode.configured === false);
  // Spent, not left sitting at `complete`: a finished countdown left in place
  // would let the *next* session be ended instantly by a wait already served.
  check(
    'the countdown was spent',
    final.reset.kind === 'not-started',
    String(final.reset.kind),
  );
  check(
    'the journal has nothing left outstanding to undo',
    enforcement.journal.outstanding().length === 0,
    `${String(enforcement.journal.outstanding().length)} entries`,
  );
} catch (err) {
  check(
    'the session and reset ran without error',
    false,
    err instanceof Error ? err.message : 'unknown',
  );
} finally {
  // Whatever happened above, the machine goes back. This is the branch that
  // matters most: a check that could leave someone's machine restricted would
  // be worse than no check. It runs after the assertions, so a restore that had
  // to happen here is still visible as the failure it is.
  try {
    client?.close();
    await daemon?.stop();
  } catch {
    // Shutting down the harness is not the subject; the restore below is.
  }
  const outstanding = enforcement.journal.outstanding().length;
  if (outstanding > 0) {
    note(
      `forcing a restore — ${String(outstanding)} journal entries were left outstanding`,
    );
    try {
      await enforcement.enforcer.restore();
      await restoreFromJournal(enforcement);
    } catch (err) {
      check(
        'the safety-net restore ran',
        false,
        err instanceof Error ? err.message : 'unknown',
      );
    }
  }
}

// ── the machine is as it was found ───────────────────────────────────────────

const after = await snapshot();

check(
  'the hosts file is byte-identical',
  after.hosts === before.hosts,
  `${before.hosts.slice(0, 12)} → ${after.hosts.slice(0, 12)}`,
);
for (const [name, actions] of Object.entries(before.profiles)) {
  const now = after.profiles[name];
  check(
    `the ${name} firewall profile defaults are what they were`,
    now !== undefined &&
      now.inbound === actions.inbound &&
      now.outbound === actions.outbound,
    `${actions.inbound},${actions.outbound} → ${now?.inbound ?? '?'},${now?.outbound ?? '?'}`,
  );
}
const remaining = await cloakRuleCount();
check(
  'no rules remain in the Cloak group',
  remaining.count === 0,
  remaining.count === null
    ? `the firewall could not be queried — ${remaining.stderr.split('\n')[0] ?? ''}`
    : `${String(remaining.count)} rules are still present`,
);
for (const [adapter, value] of Object.entries(before.dns)) {
  check(`DNS on "${adapter}" is what it was`, after.dns[adapter] === value);
}
for (const [key, value] of Object.entries(before.registry)) {
  check(
    `registry ${key.split('\\').slice(-2).join('\\')} is what it was`,
    after.registry[key] === value,
  );
}

if (closedProcesses.length > 0) {
  note(`applications closed during the run: ${[...new Set(closedProcesses)].join(', ')}`);
  note('  (at maximum, VPN clients are closed by name regardless of the allowlist)');
}

rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

console.log('');
if (failures.length > 0) {
  console.error(`reset-on-Windows check FAILED — ${failures.join(', ')}\n`);
  process.exit(1);
}
console.log(
  `reset-on-Windows check OK — ${String(step)} assertions, and the machine is as it was found\n`,
);
process.exit(0);
