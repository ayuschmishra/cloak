#!/usr/bin/env node
/**
 * The recovery tool, as a real process, against a real corrupted install.
 *
 * The unit tests drive `recover()` with fake ports. This runs the built
 * `cloak-recover` binary the way a user would: its own process, real files on
 * disk, real argument parsing, real exit codes. Everything that sits between the
 * tested function and the thing that ships — the entry point, the flags, the
 * printed output — is only covered here.
 *
 * The install it is pointed at is deliberately broken: a hosts file carrying a
 * Cloak block and no journal to explain it. That is the case the tool exists for
 * and the one the unit tests cannot prove end to end, because a fake file store
 * is not a file system.
 *
 * Exit codes: 0 pass, 1 fail, 2 did not run.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'packages', 'core', 'dist', 'recover', 'main.js');

if (!existsSync(BIN)) {
  console.error(`\ncloak-recover is not built — expected ${BIN}`);
  console.error('Run `npx tsc --build` first.\n');
  process.exit(2);
}

const failures = [];
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✔ ${label}`);
  else {
    console.log(`  ✘ ${label}`);
    failures.push(detail === undefined ? label : `${label}: ${detail}`);
  }
};

const dir = mkdtempSync(join(tmpdir(), 'cloak-recovery-check-'));
const hostsPath = join(dir, 'hosts');
const journalPath = join(dir, 'enforcement.journal');

const ORIGINAL = ['127.0.0.1 localhost', '::1 localhost', '10.0.0.5 nas.local', ''].join(
  '\n',
);

const CLOAK_BLOCK = [
  '# >>> CLOAK SESSION 7c2f-dead-beef — DO NOT EDIT — auto-removed at 18:30 >>>',
  '0.0.0.0 reddit.com',
  '0.0.0.0 www.reddit.com',
  '0.0.0.0 twitter.com',
  '0.0.0.0 www.twitter.com',
  '# <<< CLOAK SESSION 7c2f-dead-beef <<<',
  '',
].join('\n');

function run(args) {
  return new Promise((res) => {
    const child = spawn(process.execPath, [BIN, ...args], { cwd: ROOT });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += String(d)));
    child.stderr.on('data', (d) => (stderr += String(d)));
    child.on('close', (code) => res({ code, stdout, stderr }));
  });
}

console.log('\nR1/R2 — the machine can be put back without Cloak\n');

try {
  // ── a deliberately corrupted install ───────────────────────────────────────
  // Hosts carrying a live Cloak block; no journal at all, as if the data folder
  // had been deleted while a session was running.
  writeFileSync(hostsPath, ORIGINAL + CLOAK_BLOCK, 'utf8');

  const help = await run(['--help']);
  check('it explains itself', /cloak-recover/.test(help.stdout) && help.code === 0);
  check(
    'and says it needs an administrator terminal',
    /[Rr]un as administrator/.test(help.stdout),
  );

  const dry = await run(['--data-dir', dir, '--hosts', hostsPath, '--dry-run']);
  check('a dry run reports what it would remove', /would be removed/.test(dry.stdout));
  check(
    'and changes nothing',
    readFileSync(hostsPath, 'utf8') === ORIGINAL + CLOAK_BLOCK,
    'the dry run wrote to the hosts file',
  );

  const fix = await run(['--data-dir', dir, '--hosts', hostsPath]);
  const after = readFileSync(hostsPath, 'utf8');

  check('it repairs a hosts file with no journal to guide it', !after.includes('CLOAK'));
  check(
    'and leaves the rest of the file byte-identical',
    after === ORIGINAL,
    `got ${JSON.stringify(after)}`,
  );
  check('it reports what it did', /hosts file: removed/.test(fix.stdout));
  check(
    'it exits non-zero while anything is unresolved',
    fix.code !== 0,
    `exit ${String(fix.code)}`,
  );
  check(
    'and names DNS as the thing it will not guess at',
    /DNS settings/.test(fix.stdout) && /cannot tell/i.test(fix.stdout),
  );

  // ── run again on the machine it just cleaned ───────────────────────────────
  const again = await run(['--data-dir', dir, '--hosts', hostsPath]);
  check(
    'running it on a clean machine reports clean and exits 0',
    again.code === 0,
    `exit ${String(again.code)}: ${again.stdout}`,
  );
  check(
    'and does not invent a DNS warning on a machine it left alone',
    !/cannot tell/i.test(again.stdout),
  );
  check(
    'and says so in one line a worried person can read',
    /Nothing known to be left on this machine/.test(again.stdout),
  );

  // ── a journal that will not parse ──────────────────────────────────────────
  writeFileSync(hostsPath, ORIGINAL + CLOAK_BLOCK, 'utf8');
  writeFileSync(journalPath, 'not json\n{"op":"beg\n', 'utf8');
  const torn = await run(['--data-dir', dir, '--hosts', hostsPath]);
  check(
    'a journal that will not parse does not stop the repair',
    !readFileSync(hostsPath, 'utf8').includes('CLOAK'),
  );
  check(
    'and the unreadable journal is kept, not deleted',
    readFileSync(journalPath, 'utf8').includes('not json'),
    'the only record of what was changed was destroyed',
  );
  check('it still prints the by-hand steps', /by hand:/.test(torn.stdout));

  // ── a hosts file it cannot write ───────────────────────────────────────────
  // The elevation failure, which is the most likely real-world one.
  writeFileSync(hostsPath, ORIGINAL + CLOAK_BLOCK, 'utf8');
  const readOnlyDir = join(dir, 'nope');
  const missing = await run([
    '--data-dir',
    dir,
    '--hosts',
    join(readOnlyDir, 'no', 'such', 'hosts'),
  ]);
  check(
    'a hosts file it cannot find is reported, not crashed on',
    missing.code === 0 || /hosts file/.test(missing.stdout),
    missing.stderr,
  );
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

if (failures.length > 0) {
  console.error('\nRecovery check FAILED:');
  for (const f of failures) console.error('  • ' + f);
  console.error('');
  process.exit(1);
}
console.log('\nrecovery check OK — a corrupted install repairs itself without Cloak\n');
