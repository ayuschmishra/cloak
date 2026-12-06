#!/usr/bin/env node
/**
 * Exit tests 1 and 8 (parity plan phase 12) — real relief, on a real machine.
 *
 * `session-engine.test.ts`'s `describe('relief', ...)` and `firewall.test.ts`/
 * `adapters.test.ts`'s "a relief transition mid-session" suites already prove
 * the mechanics against a `RecordingEnforcer` and a fake command runner: which
 * capabilities flip, that a plan already applied gets correctly undone rather
 * than merely left alone, that the real plan comes back when the break ends.
 * What they cannot prove is that a real hosts-file block actually disappears
 * and reappears, or that `apply → relief → re-apply → restore` really does
 * leave the machine byte-identical to where it started — the same limit every
 * other `RecordingEnforcer` test in this project has, and the same reason
 * `check-enforcement.mjs` exists at all.
 *
 * This is deliberately **not** a browser-extension check. See
 * `tests/phase11/WINDOWS.md` and the incident it documents: pointing the real
 * extension at a throwaway daemon inside a real browser profile is what went
 * wrong there, and relief's own mechanism (`reliefPlanFor`) has nothing to do
 * with the extension at all — `daemon.ts`'s bridge callbacks serve it an
 * ordinary open policy, but this script proves the machine-level half only,
 * the same narrow scope `check-enforcement.mjs` has always had.
 *
 * ## What it touches for real
 *
 * - **Your real hosts file** — a `urlRules` deny on `example.com`, applied,
 *   relieved, and re-applied, then removed. Restored in a `finally`, the same
 *   safety net `check-enforcement.mjs` and `check-escalation-ladder.mjs` use.
 * - **Firewall profile defaults**, under Strict — turned to deny-by-default,
 *   opened for the relief window, turned back, then restored.
 *
 * ## What it does not touch
 *
 * Your real `C:\ProgramData\Cloak`, any browser, and the extension bridge —
 * none of them are part of what this script is proving.
 */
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
const check = (name, ok, detail = '') => {
  if (ok) console.log(`  \u2714 ${name}`);
  else {
    console.log(`  \u2718 ${name}${detail ? ` \u2014 ${detail}` : ''}`);
    failures.push(name);
  }
};

if (process.platform !== 'win32') {
  console.log('\nrelief check DID NOT RUN \u2014 Windows only\n');
  process.exit(2);
}
if (!existsSync(CORE)) {
  console.error(`\nBuild first \u2014 ${CORE} is missing (npm run build)\n`);
  process.exit(1);
}

const {
  createWindowsEnforcement,
  RealCommandRunner,
  planFor,
  reliefPlanFor,
  STUDY_POLICY,
} = await import(asUrl(CORE));

const runner = new RealCommandRunner();
const HOSTS = `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\drivers\\etc\\hosts`;
const dataDir = mkdtempSync(join(tmpdir(), 'cloak-relief-check-'));

/** Same probe as `check-enforcement.mjs` \u2014 see its own doc for why. */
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

It edits the real hosts file and, under Strict lockdown, the real firewall
profile defaults \u2014 a normal terminal cannot make those changes.

  Close this window, right-click Windows Terminal or PowerShell,
  choose "Run as administrator", then:

      cd ${ROOT}
      node scripts/check-relief.mjs
`);
  rmSync(dataDir, { recursive: true, force: true });
  process.exit(1);
}

console.log(`
Phase 12 \u2014 real relief, apply \u2192 relief \u2192 re-apply \u2192 restore

  data directory   ${dataDir}
                   (a throwaway \u2014 your real C:\\ProgramData\\Cloak is not touched)

If this is interrupted before it finishes, restore by hand with:

    notepad ${HOSTS}      (delete the block between the CLOAK SESSION markers)
    Remove-NetFirewallRule -Group 'Cloak'
    Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Allow
`);

const TEST_POLICY = {
  ...STUDY_POLICY,
  websites: {
    ...STUDY_POLICY.websites,
    allow: [],
    deny: [],
    allowCategories: [],
    denyCategories: [],
    urlRules: [{ pattern: 'example.com', action: 'deny' }],
  },
  breaks: { ...STUDY_POLICY.breaks, relief: 'full' },
};

const isSunk = () => {
  const hosts = existsSync(HOSTS) ? readFileSync(HOSTS, 'utf8') : '';
  return /^0\.0\.0\.0\s+example\.com$/m.test(hosts);
};

const enforcement = createWindowsEnforcement({ dataDir, runner });

try {
  // `blockWebsitesOutright: true` stands in for "no browser extension is
  // running" — true of this script by construction, since it never starts
  // one (see the header comment on why not) — which is what folds the
  // `urlRules` deny into the hosts-file sink at all; see
  // `hostOnlySinkableDenyHosts` and its caller in `enforce/hosts.ts`.
  const real = planFor(TEST_POLICY, 'relief-check', false, true);
  const relief = reliefPlanFor(real);

  await enforcement.enforcer.apply(real);
  check('example.com is sunk once the real plan is applied', isSunk());
  const healthApplied = await enforcement.enforcer.verify(real);
  check(
    'the stack reports healthy while applied',
    healthApplied.healthy,
    healthApplied.detail ?? '',
  );

  await enforcement.enforcer.apply(relief);
  check('example.com is reachable once relief is applied', !isSunk());
  const healthRelief = await enforcement.enforcer.verify(relief);
  check(
    'the stack reports healthy while relieved',
    healthRelief.healthy,
    healthRelief.detail ?? '',
  );

  await enforcement.enforcer.apply(real);
  check('example.com is sunk again once the real plan re-applies', isSunk());
  const healthReapplied = await enforcement.enforcer.verify(real);
  check(
    'the stack reports healthy again after re-applying',
    healthReapplied.healthy,
    healthReapplied.detail ?? '',
  );
} catch (err) {
  check(
    'the apply/relief/re-apply cycle ran without error',
    false,
    err instanceof Error ? err.message : 'unknown',
  );
} finally {
  try {
    await enforcement.enforcer.restore();
  } catch (err) {
    check('restore ran', false, err instanceof Error ? err.message : 'unknown');
  }
}

check('example.com is reachable again after restore', !isSunk());
const finalHosts = existsSync(HOSTS) ? readFileSync(HOSTS, 'utf8') : '';
check('no Cloak block remains in the hosts file', !finalHosts.includes('CLOAK SESSION'));

const outstanding = enforcement.journal.outstanding().length;
if (outstanding > 0) {
  console.log(
    `\n  ${String(outstanding)} journal entries were left outstanding \u2014 forcing a second restore\n`,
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
check(
  'nothing is left outstanding in the journal',
  enforcement.journal.outstanding().length === 0,
);

if ((process.exitCode ?? 0) === 0 && enforcement.journal.outstanding().length === 0) {
  rmSync(dataDir, { recursive: true, force: true });
}

console.log('');
if (failures.length > 0) {
  console.error(`relief check FAILED \u2014 ${failures.join(', ')}\n`);
  process.exit(1);
}
console.log(
  'relief check OK \u2014 example.com blocked, opened for relief, blocked again, machine restored\n',
);
process.exit(0);
