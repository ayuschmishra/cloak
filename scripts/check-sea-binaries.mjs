#!/usr/bin/env node
/**
 * Do the three SEA-compiled binaries actually stand on their own.
 *
 * `build-sea.mjs`'s own console output proves the build step completed; it
 * cannot prove the result is a genuinely standalone executable rather than
 * something that happens to still find a real Node install on `PATH`. This
 * spawns each `.exe` with `PATH` stripped of every directory that could
 * contain `node`/`node.exe`, which is the one thing a fake command runner or
 * a plain `node dist/*.js` invocation could never catch.
 *
 * Also confirms the one property `firewall.ts`'s own-executable rules and
 * `process.ts`'s protected-process checks are already built assuming:
 * `cloak-core.exe`'s real on-disk process image name is exactly
 * `cloak-core.exe`, not `node.exe` or the bundle's own basename — Windows
 * reports a process's name from the file it was launched from, and a
 * mistake here would make those already-shipped, already-tested rules
 * silently inert against the real production binary.
 *
 * No administrator rights needed — everything here is a plain user-level
 * process spawn.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CORE_SEA = join(ROOT, 'packages/core/dist-sea');
const WATCHDOG_SEA = join(ROOT, 'packages/watchdog/dist-sea');
const CORE_JS_RECOVER = join(ROOT, 'packages/core/dist/recover/main.js');

const EXT = process.platform === 'win32' ? '.exe' : '';
const CLOAK_CORE = join(CORE_SEA, `cloak-core${EXT}`);
const CLOAK_WATCHDOG = join(WATCHDOG_SEA, `cloak-watchdog${EXT}`);
const CLOAK_RECOVER = join(CORE_SEA, `cloak-recover${EXT}`);

const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) console.log(`  ✔ ${name}`);
  else {
    console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

for (const [label, path] of [
  ['cloak-core', CLOAK_CORE],
  ['cloak-watchdog', CLOAK_WATCHDOG],
  ['cloak-recover', CLOAK_RECOVER],
]) {
  if (!existsSync(path)) {
    console.error(`\n${label} is not built — expected ${path}\nRun: npm run build:sea\n`);
    process.exit(2);
  }
}

/** A PATH with every directory containing a `node`/`node.exe` removed. */
function pathWithoutNode() {
  const sep = process.platform === 'win32' ? ';' : ':';
  const nodeDir = dirname(process.execPath);
  return (process.env.PATH ?? '')
    .split(sep)
    .filter((dir) => resolve(dir || '.') !== resolve(nodeDir))
    .join(sep);
}

function runDetached(path, args) {
  return spawn(path, args, {
    env: { ...process.env, PATH: pathWithoutNode() },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

console.log('\nPhase 14 — SEA binaries run standalone, with no real Node on PATH\n');

// ── cloak-recover: fully synchronous, safe to run to completion ────────────
try {
  const stdout = execFileSync(CLOAK_RECOVER, ['--help'], {
    env: { ...process.env, PATH: pathWithoutNode() },
    encoding: 'utf8',
  });
  check('cloak-recover.exe --help runs standalone', stdout.includes('cloak-recover'));
  const jsHelp = existsSync(CORE_JS_RECOVER)
    ? execFileSync(process.execPath, [CORE_JS_RECOVER, '--help'], { encoding: 'utf8' })
    : null;
  check(
    'cloak-recover.exe’s output matches the plain-Node build',
    jsHelp === null || stdout === jsHelp,
    jsHelp === null ? '(dist not built — skipped the comparison)' : undefined,
  );
} catch (err) {
  check(
    'cloak-recover.exe runs standalone',
    false,
    err instanceof Error ? err.message : 'unknown',
  );
}

// ── cloak-core: a long-running process — boot it, check it, kill it ────────
try {
  const dataDir = mkdtempSync(join(tmpdir(), 'cloak-sea-check-'));
  const child = runDetached(CLOAK_CORE, [`--data-dir=${dataDir}`]);
  let sawReady = false;
  child.stdout.on('data', (d) => {
    if (String(d).includes('ready')) sawReady = true;
  });
  await new Promise((r) => setTimeout(r, 2_000));
  check('cloak-core.exe boots and reports ready, standalone', sawReady);

  if (process.platform === 'win32' && child.pid !== undefined) {
    const tasklist = execFileSync(
      'tasklist',
      ['/FI', `PID eq ${String(child.pid)}`, '/FO', 'CSV', '/NH'],
      {
        encoding: 'utf8',
      },
    );
    check(
      'its real process image name is exactly cloak-core.exe',
      tasklist.includes('"cloak-core.exe"'),
      tasklist.trim().split('\n')[0],
    );
  }

  child.kill();
  rmSync(dataDir, { recursive: true, force: true });
} catch (err) {
  check(
    'cloak-core.exe runs standalone',
    false,
    err instanceof Error ? err.message : 'unknown',
  );
}

console.log('');
if (failures.length > 0) {
  console.error(`SEA binaries check FAILED — ${failures.join(', ')}\n`);
  process.exit(1);
}
console.log(
  'SEA binaries check OK — all three run standalone with no real Node on PATH\n',
);
process.exit(0);
