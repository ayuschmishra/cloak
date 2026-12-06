#!/usr/bin/env node
/**
 * Keeps RECOVERY.md true.
 *
 * A recovery document is only worth anything if every path, marker and command
 * in it is exactly right, and it is the one document nobody exercises until they
 * are already in trouble. Writing it, I got the data directory wrong in four
 * places — `%LOCALAPPDATA%\\Cloak` rather than `C:\\ProgramData\\Cloak` — which
 * would have sent someone hunting for a folder that does not exist while their
 * machine was offline.
 *
 * So the document is checked against the source it describes. Every constant
 * below is read out of the code, not retyped here, which means a rename that
 * makes the document wrong fails this check rather than shipping.
 *
 * Exit codes: 0 pass, 1 fail. It never exits 2 — there is no platform or tool it
 * needs, so it always runs.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

const doc = read('docs', 'RECOVERY.md');
// The document is hard-wrapped, so a sentence it contains is not a substring of
// it: "Start the 48-hour reset" may be split across two lines. Prose assertions
// run against this flattened copy. Paths and commands are matched against `doc`
// itself — those live in fenced blocks, where a line break would be a real
// defect rather than a wrap.
const flat = doc.replace(/\s+/g, ' ');
const failures = [];

const must = (label, present, detail) => {
  if (!present) failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`);
};

// ── constants, read out of the source rather than retyped ────────────────────

const hostsSrc = read('packages', 'core', 'src', 'enforce', 'hosts.ts');
const openMarker = /const OPEN_PREFIX = '([^']+)'/.exec(hostsSrc)?.[1];
const closeMarker = /const CLOSE_PREFIX = '([^']+)'/.exec(hostsSrc)?.[1];

const firewallSrc = read('packages', 'core', 'src', 'enforce', 'firewall.ts');
const group = /export const GROUP = '([^']+)'/.exec(firewallSrc)?.[1];

const keysSrc = read('packages', 'core', 'src', 'keys', 'key-store.ts');
// Unescaped: the TypeScript source spells a backslash as two, so what is read
// out of the file is `C:\\ProgramData` and what the user must see is `C:\ProgramData`.
const unescape = (v) => v?.replaceAll('\\\\', '\\');
const programData = unescape(
  /const base = process\.env\['PROGRAMDATA'\] \?\? '([^']+)'/.exec(keysSrc)?.[1],
);
const dataFolder = /return join\(base, '([^']+)'\)/.exec(keysSrc)?.[1];

const dnsSrc = read('packages', 'core', 'src', 'enforce', 'dns.ts');
const registryKeys = [...dnsSrc.matchAll(/key: '(HKLM\\\\[^']+)'/g)].map((m) =>
  m[1].replaceAll('\\\\', '\\'),
);

const windowsSrc = read('packages', 'core', 'src', 'enforce', 'windows.ts');
const journalName = /join\(options\.dataDir, '([^']+)'\)/.exec(windowsSrc)?.[1];
const backupName = /backupPath: join\(options\.dataDir, '([^']+)'\)/.exec(
  windowsSrc,
)?.[1];

// The reset's two numbers are the whole reason anyone reads section 1, and they
// are the numbers most likely to be tuned later. Read them out of the source in
// hours: if someone changes the duration, the document fails on the missing new
// figure rather than quietly keeping the old one.
const resetSrc = read('packages', 'core', 'src', 'reset', 'master-reset.ts');
const durationHours = /export const RESET_DURATION_MS = (\d+) \* 60 \* 60 \* 1000;/.exec(
  resetSrc,
)?.[1];
const offlineCapHours = /export const OFFLINE_CAP_MS = (\d+) \* 60 \* 60 \* 1000;/.exec(
  resetSrc,
)?.[1];
const resetName = /return join\(dataDir, '([^']+)'\)/.exec(resetSrc)?.[1];

// One third of the stated safety story is "the registry editor is never blocked".
// That promise is only true while the source protects it, so the promise and the
// list are checked against each other. Phase 9 blocks Task Manager and the
// uninstaller; if it ever takes `regedit.exe` too, this is what stops the
// document from going on claiming otherwise.
const protectedSrc = read(
  'packages',
  'shared',
  'src',
  'policy',
  'protected-processes.ts',
);
const protectedNames = new Set(
  [...protectedSrc.matchAll(/'([a-z0-9_.-]+\.exe)'/gi)].map((m) => m[1].toLowerCase()),
);

// Phase 14 — the background task name and the extension's registry keys,
// read out of the source the same way everything else on this page is.
const mainInstallSrc = read('packages', 'core', 'src', 'install', 'main-install.ts');
const taskName = /name: '([^']+)'/.exec(mainInstallSrc)?.[1];

const extensionPolicySrc = read(
  'packages',
  'core',
  'src',
  'install',
  'extension-policy.ts',
);
const policyHives = [...extensionPolicySrc.matchAll(/'(HKLM\\\\[^']+)'/g)].map((m) =>
  m[1].replaceAll('\\\\', '\\'),
);
const blocklistSrc = read('packages', 'core', 'src', 'enforce', 'blocklist.ts');
const extensionId =
  /CLOAK_EXTENSION_IDS: readonly string\[\] = Object\.freeze\(\[\s*'([^']+)'/.exec(
    blocklistSrc,
  )?.[1];

// ── the assertions ───────────────────────────────────────────────────────────

must('hosts markers were not found in the source', openMarker && closeMarker);
must('firewall group was not found in the source', group);
must('data directory was not found in the source', programData && dataFolder);
must('journal filename was not found in the source', journalName);
must('hosts backup filename was not found in the source', backupName);
must('no DNS policy registry keys found in the source', registryKeys.length > 0);
must(
  'the reset duration and offline cap were not found in the source',
  durationHours && offlineCapHours,
);
must('the reset filename was not found in the source', resetName);
must('no protected process names found in the source', protectedNames.size > 0);
must('the Scheduled Task name was not found in the source', taskName);
must(
  'no extension policy registry hives found in the source',
  policyHives.length > 0 && extensionId,
);

if (failures.length === 0) {
  const dataDir = `${programData}\\${dataFolder}`;

  must(
    `the document does not mention the real data directory (${dataDir})`,
    doc.includes(dataDir),
  );
  must(
    'the document mentions %LOCALAPPDATA%, which is not where Cloak keeps its data',
    !doc.includes('LOCALAPPDATA'),
  );
  must(
    `the document does not name the journal (${dataDir}\\${journalName})`,
    doc.includes(`${dataDir}\\${journalName}`),
  );
  must(
    `the document does not name the hosts backup (${dataDir}\\${backupName})`,
    doc.includes(`${dataDir}\\${backupName}`),
  );
  must(
    `the document does not show the opening hosts marker (${openMarker})`,
    doc.includes(openMarker),
  );
  must(
    `the document does not show the closing hosts marker (${closeMarker})`,
    doc.includes(closeMarker),
  );
  must(
    `the document does not name the firewall group '${group}'`,
    doc.includes(`-Group '${group}'`),
  );
  must(
    'the document does not restore the default outbound action, which is what puts the machine back online',
    doc.includes('-DefaultOutboundAction Allow'),
  );

  for (const key of registryKeys) {
    // The document writes them PowerShell-style, with a colon after the hive.
    const psKey = key.replace('HKLM\\', 'HKLM:\\');
    must(
      `the document does not mention the ${key} DNS-over-HTTPS policy Cloak writes`,
      doc.includes(psKey),
    );
  }

  // ── phase 14: the background task and the extension's bridge policy ──────

  must(
    `the document does not name the ${taskName} background task`,
    doc.includes(taskName),
  );
  must(
    `the document does not show how to end and delete the ${taskName} task`,
    doc.includes(`schtasks /end /tn ${taskName}`) &&
      doc.includes(`schtasks /delete /tn ${taskName} /f`),
  );
  for (const hive of policyHives) {
    // PowerShell-style, with a colon after the hive — same as the DNS keys above.
    const key = `${hive.replace('HKLM\\', 'HKLM:\\')}\\3rdparty\\extensions\\${extensionId}\\policy`;
    must(
      `the document does not mention the ${hive} extension bridge policy key`,
      doc.includes(key),
    );
  }
  for (const exe of ['cloak-core.exe', 'cloak-watchdog.exe', 'cloak-recover.exe']) {
    must(
      `the document does not list ${exe}'s real install path`,
      doc.includes(`C:\\Program Files\\Cloak\\${exe}`),
    );
  }

  // ── the 48-hour reset ──────────────────────────────────────────────────────

  must(
    `the document does not state the reset's length as read from the source (${durationHours} hours)`,
    flat.includes(`${durationHours} hours`),
  );
  must(
    `the document does not state the offline credit cap as read from the source (${offlineCapHours} hours)`,
    flat.includes(`${offlineCapHours} hours`),
  );
  must(
    `the document does not name the countdown file (${dataDir}\\${resetName})`,
    doc.includes(`${dataDir}\\${resetName}`),
  );
  // The distinction the whole section rests on. A document that says "48 hours"
  // without saying "credited" has promised a deadline Cloak does not offer, to
  // someone counting the hours.
  must(
    'the document does not say the time is *credited* rather than elapsed',
    /credited/.test(flat),
  );

  // The reset's entry points, checked against the screens that carry them. The
  // document tells a stuck user which words to look for; if the buttons get
  // relabelled, the words have to change with them.
  const resetScreen = read(
    'packages',
    'ui',
    'src',
    'renderer',
    'screens',
    'MasterReset.tsx',
  );
  for (const label of ['Forgotten your stop code?', 'Start the 48-hour reset']) {
    must(
      `the reset screen no longer says '${label}', which the document tells people to look for`,
      resetScreen.includes(label),
    );
    must(
      `the document does not quote the reset screen's '${label}'`,
      flat.includes(label),
    );
  }

  // ── what is promised, against what the source protects ─────────────────────

  must(
    'the source no longer protects regedit.exe, so the document must stop promising the registry editor is never blocked',
    protectedNames.has('regedit.exe'),
  );
  must(
    'the document does not name regedit.exe, which is one third of the safety story it is meant to state',
    doc.includes('regedit.exe'),
  );
  // The sentence this replaced promised Cloak "does not touch ... Task Manager,
  // the registry editor, or its own uninstaller". Two thirds of that became
  // false at phase 9. A revert would put it back, and it would read as a
  // guarantee to exactly the person who cannot afford a wrong one.
  for (const [what, pattern] of [
    ['Task Manager', /does not touch[^.]*task manager/i],
    ['the uninstaller', /does not touch[^.]*uninstall/i],
  ]) {
    must(
      `the document promises Cloak "does not touch" ${what}, which a locked session may`,
      !pattern.test(flat),
    );
  }
  // R2 narrowed rather than widened, and that is the one thing in this document
  // a user could be caught out by.
  must(
    'the document does not say the uninstaller is refused while a session is locked',
    /uninstaller is refused/.test(flat),
  );

  // The failed-state screen prints the same commands. If the two ever disagree,
  // one of them is lying to someone whose machine is already broken.
  const failedScreen = read('packages', 'ui', 'src', 'renderer', 'screens', 'Failed.tsx');
  must(
    'the failed-state screen does not print the firewall removal command',
    failedScreen.includes(`Remove-NetFirewallRule -Group '${group}'`),
  );
  must(
    'the failed-state screen does not restore the default outbound action',
    failedScreen.includes('-DefaultOutboundAction Allow'),
  );
  must(
    'the failed-state screen points at RECOVERY.md but the file is not there',
    !failedScreen.includes('RECOVERY.md') || doc.length > 0,
  );
  // Section 1 promises the reset is reachable from the failed state — design
  // rule R1 says "in every state", and this is the state where it matters most.
  must(
    'the failed-state screen does not offer the 48-hour reset, which the document promises is reachable from there',
    failedScreen.includes('48-hour reset'),
  );
}

if (failures.length > 0) {
  console.error('\nRECOVERY.md check FAILED:');
  for (const f of failures) console.error('  • ' + f);
  console.error('');
  process.exit(1);
}

console.log(
  'RECOVERY.md OK — paths, hosts markers, firewall group, DNS policy keys, the reset ' +
    `timings (${durationHours}h / ${offlineCapHours}h offline), the background task, the ` +
    'extension bridge policy keys, and its entry points all match the source',
);
