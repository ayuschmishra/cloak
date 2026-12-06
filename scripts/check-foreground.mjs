#!/usr/bin/env node
/**
 * Phase 13b's own real-machine check: does `ForegroundTracker` actually see
 * what has the user's attention on a real Windows desktop.
 *
 * `foreground.test.ts` proves the PowerShell command construction and the
 * dwell bookkeeping against a `FakeCommandRunner` — it never runs the real
 * `Add-Type`/P-Invoke script, and never learns whether `GetForegroundWindow`
 * really does track a switch between two real windows the way `advanceDwell`
 * assumes it will. That is the one piece genuinely impossible to fake
 * convincingly, the same reason `check-relief.mjs` exists for a real hosts
 * file and `check-escalation-ladder.mjs` exists for a real browser.
 *
 * ## What it does, and why it asks you to click things
 *
 * An earlier version of this script tried to automate the focus switch too,
 * with `WScript.Shell`'s `AppActivate`. That failed the very first time it
 * ran here — not because `ForegroundTracker` was wrong, but because Windows'
 * own focus-stealing prevention refused to let a script spawned in the
 * background hand real foreground focus to another window; `GetForegroundWindow`
 * kept correctly reporting whatever this terminal's own window actually was,
 * which is the right answer to a question the automation had rigged wrong.
 * Faking a click well enough to satisfy Windows' own security model is not a
 * problem worth solving here, so this script asks you to do the one thing
 * only a real user session can do — click a window — and scripts everything
 * around it: launching, timing, reading, asserting, cleaning up.
 *
 * ## What it needs
 *
 * A real, unlocked, interactive desktop session, and you at the keyboard for
 * about twenty seconds to click two windows when told to. Not a Windows
 * Service context, not a locked screen, not a headless CI runner — this is
 * a script you run yourself, not something wired into `npm run verify`. No
 * administrator rights are needed: reading the foreground window is a normal
 * user-level operation, unlike everything `check-relief.mjs` touches.
 *
 * ## What it does not touch
 *
 * No policy, no session, no `C:\ProgramData\Cloak`, no hosts file, no
 * firewall. This is the read-only half of phase 13 — see `foreground.ts`'s
 * own doc comment for why it is a different adapter, with a different
 * failure mode, from everything `createWindowsEnforcement` assembles.
 */
import { existsSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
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
  console.log('\nforeground check DID NOT RUN \u2014 Windows only\n');
  process.exit(2);
}
if (!existsSync(CORE)) {
  console.error(`\nBuild first \u2014 ${CORE} is missing (npm run build)\n`);
  process.exit(1);
}

const { ForegroundTracker, RealCommandRunner } = await import(asUrl(CORE));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Counts down out loud, on one line, so the click has a clear window to land in. */
async function countdown(seconds, label) {
  for (let s = seconds; s > 0; s -= 1) {
    process.stdout.write(`\r  ${label} \u2026 ${String(s)}  `);
    await sleep(1_000);
  }
  process.stdout.write(`\r${' '.repeat(label.length + 12)}\r`);
}

function launch(exe) {
  const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
  child.unref();
  return child.pid;
}

function close(pid) {
  if (pid === undefined) return;
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/F'], { stdio: 'ignore' });
  } catch {
    /* already gone */
  }
}

console.log(`
Phase 13b \u2014 real foreground tracking, Notepad \u2192 Paint

  This opens Notepad and Paint and asks you to click between them a couple of
  times, on a timer. It is checking that a real focus switch on your real
  desktop is read back correctly \u2014 the one thing no fake command runner can
  prove. Have your mouse free for the next twenty seconds or so.
`);

let notepadPid;
let paintPid;
const tracker = new ForegroundTracker({ runner: new RealCommandRunner() });

try {
  notepadPid = launch('notepad.exe');
  paintPid = launch('mspaint.exe');
  await sleep(2_000); // both windows finish opening before anyone is asked to click

  await countdown(4, 'Click the Notepad window now');
  const openedAt = Date.now();
  const opened = await tracker.poll(openedAt, true);
  check('the first poll reports nothing yet \u2014 a dwell just opened', opened === null);

  await sleep(2_000); // stay on Notepad long enough for a real, checkable duration

  await countdown(4, 'Now click the Paint window');
  await sleep(300); // let the click land before asking Windows who has focus
  const closedAt = Date.now();
  const closedNotepad = await tracker.poll(closedAt, true);
  check(
    'the switch to Paint closes out a Notepad dwell',
    closedNotepad?.target.toLowerCase() === 'notepad.exe',
    closedNotepad === null ? '(no dwell closed)' : `got "${closedNotepad.target}"`,
  );
  const durationMs =
    closedNotepad === null
      ? -1
      : closedNotepad.endedAtWallClock - closedNotepad.startedAtWallClock;
  // Not a guessed fixed window: `openedAt`/`closedAt` are the exact timestamps
  // this script handed to `poll()`, so the reported duration should match the
  // gap between them almost exactly (`advanceDwell` stores each `nowWallClock`
  // verbatim). A fixed "1\u20136s" bound was tried here first and failed on a
  // real run at 6.802s \u2014 not because anything was wrong, but because this
  // script's own scripted delays between the two polls above (2s + a 4s
  // countdown + 300ms) already sum to 6.3s before any real PowerShell
  // round-trip time for the first poll is even added, so that window was
  // never wide enough to begin with. Measuring against what this script
  // itself actually waited, rather than what it assumed it would wait,
  // survives that arithmetic being adjusted later and still catches a real
  // bug (a stuck, negative, or wildly-off duration).
  const measuredMs = closedAt - openedAt;
  check(
    'the recorded duration matches the time this script actually waited',
    durationMs >= 0 && Math.abs(durationMs - measuredMs) <= 2_000,
    `recorded ${String(durationMs)}ms, this script measured ${String(measuredMs)}ms elapsed`,
  );

  await sleep(1_000);
  const stillPaint = await tracker.poll(Date.now(), true);
  check('polling again with no switch reports nothing new', stillPaint === null);

  const closedPaint = await tracker.poll(Date.now(), false);
  check(
    'going inactive closes the open Paint dwell instead of losing it',
    closedPaint?.target.toLowerCase() === 'mspaint.exe',
    closedPaint === null ? '(no dwell closed)' : `got "${closedPaint.target}"`,
  );
} catch (err) {
  check(
    'the tracking sequence ran without error',
    false,
    err instanceof Error ? err.message : 'unknown',
  );
} finally {
  close(paintPid);
  close(notepadPid);
}

console.log('\ncheck complete\n');
if (failures.length > 0) {
  console.error(`foreground check FAILED \u2014 ${failures.join(', ')}\n`);
  console.error(
    'If every failure shows an unexpected process name, this most likely means the\n' +
      'click landed on the wrong window or missed the countdown window \u2014 that is a\n' +
      'timing issue with this script, not necessarily a bug in ForegroundTracker. Try\n' +
      'again, clicking promptly when asked.\n',
  );
  process.exit(1);
}
console.log(
  'foreground check OK \u2014 a real focus switch between two real windows was tracked correctly\n',
);
process.exit(0);
