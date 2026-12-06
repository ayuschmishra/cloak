#!/usr/bin/env node
/**
 * Drives a real 48-hour countdown against this machine's real clocks.
 *
 * Exit test 17 is the one step in phase 8 that cannot be faked: *a real reboot
 * mid-reset changes the boot identity and credits the real gap.* Every automated
 * test drives injected clocks, which is exactly why they cannot prove this —
 * they can only prove the code does the right thing with the readings it is
 * given, not that the readings are right.
 *
 * So this runs the actual `MasterReset` against `os.uptime()`, the actual system
 * clock, and a real file. Switch the machine off, switch it on, run it again, and
 * compare what it credited against how long the machine was really off.
 *
 *   node scripts/reset-drill.mjs start     begin a drill countdown
 *   node scripts/reset-drill.mjs check     credit the gap and report (the default)
 *   node scripts/reset-drill.mjs run 120   credit, then tick for 120 seconds
 *   node scripts/reset-drill.mjs cancel    throw the drill away
 *
 * It needs **no administrator rights** and touches nothing outside one directory
 * in your temp folder. It is not the product's countdown: it uses its own file
 * and its own throwaway key, so a drill can never shorten or lengthen a real
 * reset, and `cancel` leaves nothing behind.
 *
 * See tests/phase8/WINDOWS.md, check W2, for what to do with the output.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, uptime } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'packages/core/dist');

async function loadModule(relative) {
  const path = join(DIST, relative);
  if (!existsSync(path)) {
    console.error('The core package is not built yet.');
    console.error('  fix: npm run build');
    process.exit(2);
  }
  return import(`file://${path.replace(/\\/g, '/')}`);
}

const { MasterReset, OFFLINE_CAP_MS } = await loadModule('reset/master-reset.js');
const { systemMonotonicClock } = await loadModule('clock/monotonic-clock.js');
const { systemWallClock } = await loadModule('clock/wall-clock.js');
const { systemBootIdSource } = await loadModule('clock/boot-id.js');
const { RealFileStore } = await loadModule('enforce/ports.js');

const boot = systemBootIdSource();
const uptimeSource = { uptimeSeconds: () => uptime() };

const DRILL_DIR = join(tmpdir(), 'cloak-reset-drill');
const RESET_PATH = join(DRILL_DIR, 'reset.json');
const KEY_PATH = join(DRILL_DIR, 'drill.key');

/** A throwaway key, so a drill can never be mistaken for the real countdown. */
function drillKey() {
  mkdirSync(DRILL_DIR, { recursive: true });
  if (!existsSync(KEY_PATH)) writeFileSync(KEY_PATH, randomBytes(32));
  return readFileSync(KEY_PATH);
}

function duration(ms) {
  const sign = ms < 0 ? '-' : '';
  const abs = Math.abs(ms);
  // Sub-ten-second values keep a decimal. Rounding them to "0s" made a real
  // gap of a few hundred milliseconds — the time between two invocations of
  // this script — look like a spurious empty entry in the credit log.
  if (abs < 10_000) return `${sign}${(abs / 1000).toFixed(1)}s`;
  const total = Math.round(abs / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${sign}${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${sign}${m}m ${String(s).padStart(2, '0')}s`;
  return `${sign}${s}s`;
}

const grants = [];
const reset = new MasterReset({
  files: new RealFileStore(),
  path: RESET_PATH,
  key: drillKey(),
  monotonic: systemMonotonicClock,
  wall: systemWallClock,
  uptime: uptimeSource,
  boot,
  onGrant: (grant) => grants.push(grant),
});

function report(status) {
  console.log('');
  if (status.kind === 'not-started') {
    console.log('  countdown         not started');
    console.log(`  reason            ${status.reason}`);
  } else {
    const p = status.progress;
    console.log(`  countdown         ${status.kind}`);
    console.log(
      `  credited          ${duration(p.creditedMs)} of ${duration(p.durationMs)}`,
    );
    console.log(`  remaining         ${duration(p.remainingMs)}`);
    console.log(
      `  offline spent     ${duration(p.offlineCreditedMs)} of ${duration(OFFLINE_CAP_MS)}`,
    );
    console.log(`  started at        ${new Date(p.startedWall).toISOString()}`);
  }
  console.log(`  boot id           ${boot.bootId()}`);
  console.log(`  uptime            ${(uptime() / 3600).toFixed(2)} h`);
  console.log('');

  if (grants.length > 0) {
    console.log('  credit decisions this run:');
    for (const g of grants) {
      console.log(
        `    ${g.kind.padEnd(16)} claimed ${duration(g.claimedMs)}` +
          `  granted ${duration(g.grantedMs)}` +
          `  offline ${duration(g.offlineGrantedMs)}` +
          `  (budget left ${duration(g.offlineRemainingMs)})`,
      );
      console.log(`      ${g.note}`);
    }
    console.log('');
  }
}

const command = process.argv[2] ?? 'check';

switch (command) {
  case 'start': {
    const existing = reset.load();
    if (existing.kind !== 'not-started') {
      console.log('');
      console.log('  A drill is already running. `cancel` it first to start over.');
      report(existing);
      break;
    }
    reset.start();
    console.log('');
    console.log(`  Drill started. File: ${RESET_PATH}`);
    report(reset.status());
    break;
  }

  case 'check': {
    report(reset.load());
    break;
  }

  case 'run': {
    const seconds = Number(process.argv[3] ?? '60');
    if (!Number.isFinite(seconds) || seconds <= 0) {
      console.error('  usage: node scripts/reset-drill.mjs run <seconds>');
      process.exit(2);
    }
    reset.load();
    console.log('');
    console.log(`  Ticking for ${seconds}s. Leave this running.`);
    let left = Math.round(seconds);
    const timer = setInterval(() => {
      reset.tick();
      left -= 1;
      if (left <= 0) {
        clearInterval(timer);
        report(reset.status());
      }
    }, 1000);
    break;
  }

  case 'cancel': {
    reset.cancel();
    // The whole directory, not just the file: a leftover key would let a later
    // drill verify a stale reset.json, and "nothing left behind" should be true.
    rmSync(DRILL_DIR, { force: true, recursive: true });
    console.log('');
    console.log(`  Drill cancelled. Removed ${DRILL_DIR}`);
    console.log('');
    break;
  }

  default: {
    console.error(`  unknown command: ${command}`);
    console.error(
      '  usage: node scripts/reset-drill.mjs [start|check|run <seconds>|cancel]',
    );
    process.exit(2);
  }
}
