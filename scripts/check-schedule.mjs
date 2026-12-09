#!/usr/bin/env node
/**
 * Proves a schedule fires with nothing open.
 *
 * The unit tests can drive the scheduler's arithmetic through a decade of DST
 * boundaries in a millisecond, and they do. What they cannot show is the thing
 * the feature actually promises: that a block set for nine in the morning starts
 * a session when there is no interface running, no client connected, and nobody
 * at the keyboard. That needs a real detached process and a real clock, so this
 * uses both.
 *
 *   1. start the service detached
 *   2. a separate process saves a schedule whose window is already open, then
 *      disconnects completely
 *   3. with nothing connected to it, the service starts the session on its own
 *   4. a fresh client finds the session locked, on the right profile, with the
 *      remaining window as its length
 *   5. the same block does not fire a second time while its window is still open
 *
 * Enforcement is left as the no-op enforcer the service uses by default, because
 * the property under test is *when a session starts*, not what it does to the
 * machine — `check-enforcement.mjs` covers that, and covering it twice would mean
 * rewriting a real hosts file to time a timer.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Never the real service entry: it would apply a real block to this machine (B36).
const CORE_MAIN = join(ROOT, 'scripts/core-without-enforcement.mjs');
const TRANSPORT = join(ROOT, 'packages/core/dist/ipc/transport.js');
const CLIENT = join(ROOT, 'packages/core/dist/ipc/client.js');
const READ_SECRET = join(ROOT, 'packages/core/dist/keys/read-secret.js');

/** `import()` needs a URL: on Windows a drive letter reads as a scheme. */
const asUrl = (path) => pathToFileURL(path).href;
const dataDir = mkdtempSync(join(tmpdir(), 'cloak-schedule-check-'));

if (!existsSync(CORE_MAIN) || !existsSync(TRANSPORT)) {
  console.error(`\nBuild first — ${CORE_MAIN} is missing (npx tsc --build)\n`);
  process.exit(1);
}

const { endpointFor } = await import(asUrl(TRANSPORT));
const endpoint = endpointFor(`cloak-sched-${randomBytes(6).toString('hex')}`, dataDir);

const failures = [];
const children = [];
const log = (msg) => console.log(`  ${msg}`);
const check = (name, ok, detail = '') => {
  if (ok) console.log(`  ✔ ${name}`);
  else {
    console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startCore() {
  const child = spawn(
    process.execPath,
    [CORE_MAIN, `--data-dir=${dataDir}`, `--endpoint=${endpoint}`],
    { stdio: ['ignore', 'pipe', 'pipe'], detached: false },
  );
  children.push(child);
  child.stdout.on('data', (d) => process.env.VERBOSE && log(`core: ${String(d).trim()}`));
  child.stderr.on('data', (d) => log(`core stderr: ${String(d).trim()}`));
  return child;
}

const secret = async () => {
  const { readIpcSecret } = await import(asUrl(READ_SECRET));
  return readIpcSecret(dataDir);
};

async function client() {
  const { RpcClient } = await import(asUrl(CLIENT));
  const c = new RpcClient({
    endpoint,
    secret: await secret(),
    connectTimeoutMs: 4000,
    requestTimeoutMs: 4000,
  });
  await c.connect();
  return c;
}

async function waitForService(timeoutMs = 8000) {
  const started = Date.now();
  const keyPath = join(dataDir, 'keys', 'ipc.key');
  while (Date.now() - started < timeoutMs) {
    if (existsSync(keyPath)) {
      try {
        const c = await client();
        c.close();
        return true;
      } catch {
        /* not up yet */
      }
    }
    await sleep(150);
  }
  return false;
}

/** Waits for a session to appear, polling with a client that reconnects each time. */
async function waitForLocked(timeoutMs) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const c = await client();
    try {
      last = await c.request('state.get', undefined);
      if (last.sessionState === 'locked') return last;
    } finally {
      c.close();
    }
    await sleep(500);
  }
  return last;
}

function cleanup() {
  for (const c of children) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

async function main() {
  console.log('\nA scheduled block starts with nothing open\n');

  startCore();
  if (!(await waitForService())) {
    check('the service came up', false, 'never answered');
    return;
  }
  check('the service came up', true);

  // A window that opened two minutes ago and runs for another half hour. Using an
  // already-open window rather than waiting for one to open keeps the check to a
  // few seconds; the missed-fire path it exercises is the same one a machine
  // waking from sleep takes, so it is the realistic case rather than a shortcut.
  const now = new Date();
  const startMinuteOfDay = now.getHours() * 60 + now.getMinutes() - 2;
  if (startMinuteOfDay < 0) {
    // Within two minutes of local midnight. Rather than reason about a window
    // that wraps, wait it out — this runs for at most two minutes, once a year.
    log('too close to midnight; waiting for the clock to move on');
    await sleep((2 - now.getMinutes()) * 60_000 + 5_000);
    return main();
  }

  const setup = await client();
  const profiles = await setup.request('profiles.list', undefined);
  check(
    'profiles were seeded on first run',
    profiles.length === 4,
    `got ${profiles.length}`,
  );
  const profile = profiles[0];

  await setup.request('schedules.save', {
    rule: {
      id: 'check-1',
      enabled: true,
      profileId: profile.id,
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      startMinuteOfDay,
      endMinuteOfDay: startMinuteOfDay + 30,
      date: null,
      label: 'Check block',
    },
  });
  const beforeState = await setup.request('state.get', undefined);
  check('no session was running beforehand', beforeState.sessionState === 'idle');

  // Everything disconnects. From here the service is alone.
  setup.close();
  log('client disconnected — the service is now the only thing running');

  // The scheduler polls every fifteen seconds, so twenty-five is a comfortable
  // margin without making the gate feel stuck.
  const state = await waitForLocked(25_000);
  check(
    'a session started with nothing connected',
    state?.sessionState === 'locked',
    `state was "${state?.sessionState ?? 'unknown'}"`,
  );
  check(
    'it used the profile the block named',
    state?.snapshot?.profileName === profile.name,
    `got "${state?.snapshot?.profileName ?? 'none'}"`,
  );
  // Two minutes of the window had already passed, so the session is the
  // remainder — not the full thirty.
  const minutes = Math.round((state?.snapshot?.durationMs ?? 0) / 60_000);
  check(
    'its length is what was left of the window',
    minutes >= 27 && minutes <= 28,
    `${minutes} minutes`,
  );

  const sessionId = state?.snapshot?.id;
  await sleep(17_000);
  const after = await client();
  const later = await after.request('state.get', undefined);
  after.close();
  check(
    'the same block did not fire again inside its window',
    later.snapshot?.id === sessionId,
    'a second session replaced the first',
  );
}

try {
  await main();
} catch (err) {
  check('the check ran', false, String(err));
} finally {
  cleanup();
}

console.log('');
if (failures.length > 0) {
  console.error(`SCHEDULE CHECK FAILED — ${failures.join(', ')}\n`);
  process.exit(1);
}
console.log('schedule check OK\n');
