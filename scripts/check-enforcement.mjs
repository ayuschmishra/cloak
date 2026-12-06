#!/usr/bin/env node
/**
 * R2 on a real machine — the most important check in the project.
 *
 * Everything else about enforcement is tested against a fake command runner,
 * which proves Cloak issues the right commands. It cannot prove those commands do
 * what Cloak thinks, or that undoing them returns the machine to where it began.
 * That needs a real Windows machine, real administrator rights, and a willingness
 * to actually change the thing being measured.
 *
 * So this script:
 *
 *   1. records the machine — hosts file bytes, firewall policy, DNS per adapter,
 *      the browser DoH policy values
 *   2. applies a short strict session for real
 *   3. checks the block is genuinely in place
 *   4. restores, in a `finally` so a failure above still puts the machine back
 *   5. compares every recorded value, byte for byte
 *
 * Any difference at step 5 fails the gate. "The block was removed" and "the file
 * is as it was" are different claims and only the second one is R2.
 *
 * If this script is interrupted between 2 and 4 — a power cut, a forced reboot —
 * the enforcement journal on disk still describes everything that was changed.
 * The recovery commands are printed before anything is touched, so they are on
 * screen even if the process never gets to print anything else.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  openSync,
  closeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CORE = join(ROOT, 'packages/core/dist/index.js');
const asUrl = (p) => pathToFileURL(p).href;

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
const sha = (text) =>
  createHash('sha256')
    .update(text ?? '', 'utf8')
    .digest('hex');

if (process.platform !== 'win32') {
  // Exit 2, not 0: "did not run" is not the same as "passed". The gate runner
  // normally skips this step before it starts on a non-Windows machine, so this
  // only fires under `--only=windows` — where exiting 0 reported a PASS for a
  // check that had printed the word "skipped" one line earlier.
  console.log('\nenforcement check DID NOT RUN — Windows only\n');
  process.exit(2);
}
if (!existsSync(CORE)) {
  console.error(`\nBuild first — ${CORE} is missing (npx tsc --build)\n`);
  process.exit(1);
}

const {
  createWindowsEnforcement,
  restoreFromJournal,
  RealCommandRunner,
  planFor,
  STUDY_POLICY,
  DOH_POLICY_KEYS,
  parseAdapters,
  parseFirewallProfiles,
} = await import(asUrl(CORE));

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

const runner = new RealCommandRunner();
const dataDir = mkdtempSync(join(tmpdir(), 'cloak-enforce-check-'));
const HOSTS = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\drivers\\etc\\hosts`;

/**
 * Can this process actually write the hosts file?
 *
 * Asked by opening the file, not by inferring it from a privilege check. The
 * first version probed with `net session`, which needs administrator rights but
 * ALSO needs the Server service running — and that is off by default on plenty of
 * Windows 11 installs. It failed with the same exit code whether the terminal was
 * elevated or not, so an already-correct run was told to go and elevate.
 *
 * Opening the file for writing tests the exact capability this check needs, and
 * has no other way to fail. `whoami` is then only used to explain *which* problem
 * it is, which is the part a user can act on.
 */
async function hostsWritable() {
  try {
    closeSync(openSync(HOSTS, 'r+'));
    return { ok: true };
  } catch (err) {
    const code = err?.code ?? 'unknown';
    const groups = await runner.run('whoami', ['/groups']);
    // S-1-16-12288 is the High Mandatory Level SID: present only when elevated.
    const elevated = groups.stdout.includes('S-1-16-12288');
    return { ok: false, code, elevated };
  }
}

const writable = await hostsWritable();
if (!writable.ok && !writable.elevated) {
  console.error(`
This check needs administrator rights and does not have them.

It edits the hosts file, the Windows Firewall and DNS settings, so a normal
terminal cannot run it — and a run that cannot make those changes cannot prove
they are reversible, which is the whole point.

  Close this window, right-click Windows Terminal or PowerShell,
  choose "Run as administrator", then:

      cd ${ROOT}
      npm run ${process.env.CLOAK_GATE_COMMAND ?? 'verify:phase4'}
`);
  process.exit(1);
}
if (!writable.ok) {
  // Elevated and still refused. Almost always Controlled Folder Access, which
  // protects the hosts file from *everything* including administrators.
  console.error(`
This terminal IS running as administrator, but Windows still refused to open
the hosts file (${writable.code}):

    ${HOSTS}

That is almost always Windows Defender's Controlled Folder Access, which guards
the hosts file against every process regardless of privilege. Either:

  - Turn it off: Windows Security → Virus & threat protection →
    Ransomware protection → Controlled folder access, or
  - Allow Node through it: the same screen → "Allow an app through Controlled
    folder access" → Add → C:\\Program Files\\nodejs\\node.exe

Third-party antivirus with a "hosts file protection" feature does the same thing.

Cloak's installer will need this too, so it is worth sorting out now rather than
discovering it the first time a real session starts.
`);
  process.exit(1);
}

console.log(`
R2 — apply then restore leaves the machine as it was found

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

const enforcement = createWindowsEnforcement({ dataDir, runner });
let before;

try {
  before = await snapshot();
  check(
    'the machine was recorded before anything changed',
    Object.keys(before.profiles).length > 0,
    'the firewall profiles could not be read',
  );

  const plan = planFor(STUDY_POLICY, 'enforcement-check');
  await enforcement.enforcer.apply(plan);
  check('enforcement applied without error', true);

  const hostsNow = readFileSync(HOSTS, 'utf8');
  check('the hosts file carries the Cloak block', hostsNow.includes('CLOAK SESSION'));
  check(
    'a distraction domain is actually sunk',
    /^0\.0\.0\.0\s+reddit\.com$/m.test(hostsNow),
  );

  const applied = await powershell(
    "$r = @(Get-NetFirewallRule -Group 'Cloak' -ErrorAction SilentlyContinue); " +
      'Write-Output "CLOAK_RULE_COUNT=$($r.Count)"',
  );
  const appliedCount = Number(/CLOAK_RULE_COUNT=(\d+)/.exec(applied.stdout)?.[1] ?? 0);
  check(
    'firewall rules exist in the Cloak group',
    appliedCount > 0,
    `${String(appliedCount)} rules — ${applied.stderr.trim().split('\n')[0] ?? ''}`,
  );

  const health = await enforcement.enforcer.verify(plan);
  check(
    'the stack reports itself healthy while applied',
    health.healthy,
    health.detail ?? '',
  );

  // Information, not a verdict — and worded as what was actually established.
  // "No path found" is the claim this check can make; "not installed" is a
  // stronger one it cannot, because an application can be installed without
  // registering itself anywhere Cloak knows to look.
  const missing = enforcement.firewall.unresolvedAllowed;
  if (missing.length > 0) {
    console.log(`  · no path found, so no allow rule was written: ${missing.join(', ')}`);
    console.log(
      '    (either not installed, or installed without an App Paths entry — an',
    );
    console.log('     absolute path in the policy always works)');
  }
} catch (err) {
  check(
    'enforcement applied without error',
    false,
    err instanceof Error ? err.message : 'unknown',
  );
} finally {
  // Whatever happened above, the machine goes back. This is the branch that
  // matters most: a check that could leave someone's machine restricted would be
  // worse than no check.
  try {
    await enforcement.enforcer.restore();
    await restoreFromJournal(enforcement);
  } catch (err) {
    check('restore ran', false, err instanceof Error ? err.message : 'unknown');
  }
}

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
// Three-state, not two: "could not ask" must never render as "nothing there".
const remaining = await powershell(
  "$r = @(Get-NetFirewallRule -Group 'Cloak' -ErrorAction SilentlyContinue); " +
    'Write-Output "CLOAK_RULE_COUNT=$($r.Count)"',
);
const remainingCount = /CLOAK_RULE_COUNT=(\d+)/.exec(remaining.stdout)?.[1];
check(
  'no rules remain in the Cloak group',
  remainingCount === '0',
  remainingCount === undefined
    ? `the firewall could not be queried — ${remaining.stderr.trim().split('\n')[0] ?? ''}`
    : `${remainingCount} rules are still present`,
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

rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

console.log('');
if (failures.length > 0) {
  console.error(`enforcement check FAILED — ${failures.join(', ')}\n`);
  process.exit(1);
}
console.log(
  `enforcement check OK — ${String(step)} assertions against the real machine\n`,
);
process.exit(0);
