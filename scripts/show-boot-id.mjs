#!/usr/bin/env node
/**
 * Prints this machine's boot identity, and compares it with the last reading.
 *
 * Phase 8's timing rests on one question: did the machine reboot, or did the
 * service merely restart? Every unit test answers it against fake clocks. This
 * script answers it against the real machine, which is the only place the
 * derivation of the boot instant can actually be wrong.
 *
 * It needs no administrator rights and changes nothing except one file in the
 * temp directory, which holds the previous reading so a reboot can be compared
 * against it.
 *
 *   node scripts/show-boot-id.mjs
 *
 * See tests/phase8/WINDOWS.md for what to do with the output.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = join(ROOT, 'packages/core/dist/clock/boot-id.js');

if (!existsSync(BUILT)) {
  console.error('The core package is not built yet.');
  console.error('  fix: npm run build');
  process.exit(2);
}

const { bootIdFor, classifyBoot, systemBootIdSource } = await import(
  `file://${BUILT.replace(/\\/g, '/')}`
);

// Read out of the source rather than typed in, so the note below cannot come to
// claim a re-anchor interval the countdown no longer uses.
const { REANCHOR_INTERVAL_MS } = await import(
  `file://${join(ROOT, 'packages/core/dist/reset/master-reset.js').replace(/\\/g, '/')}`
);

const { uptime } = await import('node:os');

const STORE = join(tmpdir(), 'cloak-boot-check.json');

const uptimeSeconds = uptime();
const bootId = systemBootIdSource().bootId();
const now = { bootId, uptimeSeconds };

const hours = (s) => (s / 3600).toFixed(2);

console.log('');
console.log('  boot id          ', bootId);
console.log(
  '  uptime           ',
  `${hours(uptimeSeconds)} h (${Math.round(uptimeSeconds)} s)`,
);
console.log(
  '  estimated boot at',
  new Date(Date.now() - uptimeSeconds * 1000).toISOString(),
);
console.log('');

if (existsSync(STORE)) {
  let before;
  try {
    before = JSON.parse(readFileSync(STORE, 'utf8'));
  } catch {
    before = undefined;
  }

  if (before !== undefined) {
    const verdict = classifyBoot(before, now);
    const gapMs = Date.now() - before.atWallClock;

    console.log(
      '  previous reading  ',
      before.bootId,
      `(uptime ${hours(before.uptimeSeconds)} h)`,
    );
    console.log('  wall-clock gap    ', `${(gapMs / 3600000).toFixed(2)} h`);
    console.log('  verdict           ', verdict);
    console.log('');

    const EXPLAIN = {
      'same-boot':
        'The machine did not restart. A reset countdown would credit at most\n' +
        '   min(wall gap, uptime gap) here, and would draw nothing from the\n' +
        '   24-hour offline budget.',
      rebooted:
        'The machine restarted. A reset countdown would credit the gap, capped\n' +
        '   by whatever is left of the 24-hour cumulative offline budget.',
      'identity-changed-without-reboot':
        'Uptime kept climbing while the estimated boot instant moved, so no\n' +
        '   reboot is provable from these two readings. Credited as the same boot,\n' +
        '   and logged: it draws nothing from the 24-hour offline budget, which is\n' +
        '   the safe direction — it can only ever make a wait longer.\n' +
        '\n' +
        '   Three ordinary things cause this: the wall clock was moved, the machine\n' +
        '   slept or hibernated, or the stored reading is too old to be sensitive\n' +
        '   (if so, the NOTE below says exactly that). It is a defect only if none\n' +
        '   of the three applies.',
    };
    console.log(`   ${EXPLAIN[verdict] ?? 'unknown verdict'}`);
    console.log('');

    /*
     * What this comparison was *capable* of concluding.
     *
     * `classifyBoot` reports `rebooted` only when uptime has gone backwards, so
     * a stored reading whose uptime was small can only catch a reboot if this
     * run happens within that many seconds of a boot. Without saying so, a
     * comparison that was blind and a genuine "no reboot" print the same word —
     * which is how a real 14-hour shutdown came to read as a clock change
     * during phase 8 testing.
     *
     * The product does not have this problem, and the note says why: the
     * countdown rewrites its reading on every tick and flushes it at least
     * every REANCHOR_INTERVAL_MS, so what it compares against is never stale.
     */
    const blindSeconds = Math.round(before.uptimeSeconds);
    if (verdict !== 'rebooted' && gapMs > before.uptimeSeconds * 1000) {
      console.log(
        `   NOTE: this comparison could not have reported "rebooted" at all. The\n` +
          `   stored reading's uptime was only ${blindSeconds}s, and uptime is the sole\n` +
          `   authority on a restart, so a reboot would have had to be caught within\n` +
          `   ${blindSeconds}s of it — but the readings are ${(gapMs / 3600000).toFixed(2)} h apart. A reboot in\n` +
          `   between is invisible here.\n` +
          `\n` +
          `   That is a limit of comparing two readings taken by hand, not of the\n` +
          `   countdown: it re-anchors its reading every ${String(REANCHOR_INTERVAL_MS / 1000)}s at the latest, so the\n` +
          `   uptime it compares against is never more than that stale. To make this\n` +
          `   check meaningful again, delete the stored reading and start over:\n` +
          `\n` +
          `       Remove-Item "${STORE}"\n`,
      );
    }
  }
} else {
  console.log('  No previous reading. Run this again — after a reboot, or after a');
  console.log('  few minutes without one — to see the comparison.');
  console.log('');
}

writeFileSync(
  STORE,
  JSON.stringify({ ...now, atWallClock: Date.now() }, null, 2),
  'utf8',
);
console.log(`  reading saved to ${STORE}`);
console.log('');

// A sanity check on the derivation itself, so a wrong bucket shows up here
// rather than as a mysterious free 24 hours six months from now.
const recomputed = bootIdFor(Date.now(), uptimeSeconds);
if (recomputed !== bootId) {
  console.error('  WARNING: the source and the pure function disagree —');
  console.error(`  source=${bootId} recomputed=${recomputed}`);
  console.error('  They are read a few milliseconds apart, so a one-bucket');
  console.error('  difference at a bucket boundary is expected and harmless.');
}
