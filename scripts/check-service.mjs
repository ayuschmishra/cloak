#!/usr/bin/env node
/**
 * Proves design rule R8 with real operating-system processes.
 *
 * Vitest can assert that the engine keeps its state when a function is called in
 * the wrong order. It cannot assert that a session survives its client being
 * SIGKILLed, or the service itself being killed and restarted — those need real
 * processes, real sockets and a real `kill`. That is what this does:
 *
 *   1. start the service detached
 *   2. a SEPARATE process connects and starts a session, then is killed outright
 *   3. a fresh client checks the session is still locked and still counting
 *   4. the service itself is killed; a new one starts on the same data directory
 *   5. the session is still locked, with its elapsed time intact
 *
 * Windows-specific behaviour (named pipes, the Service Control Manager) is not
 * covered here; `verify:phase3` names that as a separate step to run there.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Never the real service entry: it would apply a real block to this machine (B36).
const CORE_MAIN = join(ROOT, 'scripts/core-without-enforcement.mjs');
const TRANSPORT = join(ROOT, 'packages/core/dist/ipc/transport.js');
const CLIENT = join(ROOT, 'packages/core/dist/ipc/client.js');
const READ_SECRET = join(ROOT, 'packages/core/dist/keys/read-secret.js');
const DEFAULTS = join(ROOT, 'packages/core/dist/policy/defaults.js');

/**
 * `import()` needs a URL, not a path.
 *
 * On Linux an absolute path happens to work; on Windows `import('C:\\...')` throws
 * ERR_UNSUPPORTED_ESM_URL_SCHEME, because the drive letter reads as a scheme.
 */
const asUrl = (path) => pathToFileURL(path).href;
const dataDir = mkdtempSync(join(tmpdir(), 'cloak-service-check-'));

if (!existsSync(CORE_MAIN) || !existsSync(TRANSPORT)) {
  console.error(`\nBuild first — ${CORE_MAIN} is missing (npx tsc --build)\n`);
  process.exit(1);
}

// The endpoint comes from the same function the service uses, so this check runs
// over a named pipe on Windows and a unix socket elsewhere — testing what
// actually ships rather than a Linux-shaped stand-in.
const { endpointFor } = await import(asUrl(TRANSPORT));
const endpoint = endpointFor(`cloak-check-${randomBytes(6).toString('hex')}`, dataDir);

const failures = [];
const children = [];
let step = 0;

const log = (msg) => console.log(`  ${msg}`);
const check = (name, ok, detail = '') => {
  step++;
  if (ok) console.log(`  ✔ ${name}`);
  else {
    console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startCore(label) {
  const child = spawn(
    process.execPath,
    [CORE_MAIN, `--data-dir=${dataDir}`, `--endpoint=${endpoint}`],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    },
  );
  children.push(child);
  child.stdout.on(
    'data',
    (d) => process.env.VERBOSE && log(`${label}: ${String(d).trim()}`),
  );
  child.stderr.on('data', (d) => log(`${label} stderr: ${String(d).trim()}`));
  return child;
}

/**
 * Waits until the service is answering, or gives up.
 *
 * Connecting is the only test that works on both platforms: a named pipe is not a
 * file, so `existsSync` on a Windows endpoint is permanently false and this
 * would have spun until it timed out. Waiting for the key file first avoids
 * hammering a connect before the service has generated its secret.
 */
async function waitForSocket(timeoutMs = 8000) {
  const started = Date.now();
  const keyPath = join(dataDir, 'keys', 'ipc.key');
  while (Date.now() - started < timeoutMs) {
    if (existsSync(keyPath)) {
      try {
        const { RpcClient } = await import(asUrl(CLIENT));
        const c = new RpcClient({
          endpoint,
          secret: await secret(),
          connectTimeoutMs: 1000,
        });
        await c.connect();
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

async function secret() {
  const { readIpcSecret } = await import(asUrl(READ_SECRET));
  return readIpcSecret(dataDir);
}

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
  console.log('\nR8 — the session outlives the processes around it\n');

  // ── 0. the endpoint is the right kind of object for this platform ─────────
  // A cheap assertion that fails loudly and early. Getting this wrong is not a
  // subtle bug: on Windows every socket test in the suite dies with EACCES at
  // once, and the real cause is buried under sixty of them.
  check(
    process.platform === 'win32'
      ? 'the endpoint is a named pipe'
      : 'the endpoint is a unix socket',
    process.platform === 'win32'
      ? endpoint.startsWith('\\\\.\\pipe\\')
      : endpoint.endsWith('.sock'),
    endpoint,
  );

  // ── 1. the service comes up ───────────────────────────────────────────────
  let core = startCore('core#1');
  check('the service starts and accepts connections', await waitForSocket());
  if (failures.length > 0) return;

  // ── 2. a separate process starts a session, then is killed outright ───────
  const starter = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      const { RpcClient } = await import(${JSON.stringify(asUrl(CLIENT))});
      const { STUDY_POLICY } = await import(${JSON.stringify(asUrl(DEFAULTS))});
      const { readIpcSecret } = await import(${JSON.stringify(asUrl(READ_SECRET))});
      const secret = await readIpcSecret(${JSON.stringify(dataDir)});
      const c = new RpcClient({ endpoint: ${JSON.stringify(endpoint)}, secret });
      await c.connect();
      await c.request('session.start', {
        profileId: 'builtin-study',
        policy: STUDY_POLICY,
        origin: { kind: 'instant', durationMs: 30 * 60_000 },
      });
      console.log('STARTED');
      setInterval(() => {}, 1000);
      `,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  children.push(starter);

  const started = await new Promise((resolveStarted) => {
    let out = '';
    const timer = setTimeout(() => resolveStarted(false), 8000);
    starter.stdout.on('data', (d) => {
      out += String(d);
      if (out.includes('STARTED')) {
        clearTimeout(timer);
        resolveStarted(true);
      }
    });
    starter.stderr.on('data', (d) => log(`starter stderr: ${String(d).trim()}`));
  });
  check('a client process starts a session', started);
  if (!started) return;

  // The UI dies the way Task Manager kills it.
  starter.kill('SIGKILL');
  await sleep(400);

  // ── 3. the session is untouched ──────────────────────────────────────────
  const after = await client();
  const stateAfterKill = await after.request('state.get', undefined);
  check(
    'killing the client leaves the session locked',
    stateAfterKill.sessionState === 'locked',
    `state was "${stateAfterKill.sessionState}"`,
  );
  check(
    'the countdown is still running',
    (stateAfterKill.progress?.remainingMs ?? 0) > 0,
  );
  const elapsedBefore = stateAfterKill.progress?.elapsedMs ?? 0;
  after.close();

  // ── 4. the service itself is killed and restarted ────────────────────────
  await sleep(1200); // let a little time actually elapse
  core.kill('SIGKILL');
  await sleep(600);

  core = startCore('core#2');
  check('the service restarts after being killed', await waitForSocket());

  const revived = await client();
  const stateAfterRestart = await revived.request('state.get', undefined);
  check(
    'the session is STILL locked after the service was killed',
    stateAfterRestart.sessionState === 'locked',
    `state was "${stateAfterRestart.sessionState}"`,
  );
  check(
    'elapsed time survived the restart',
    (stateAfterRestart.progress?.elapsedMs ?? 0) >= elapsedBefore,
    `${String(stateAfterRestart.progress?.elapsedMs)} < ${String(elapsedBefore)}`,
  );

  // ── 5. and it still refuses to be weakened ───────────────────────────────
  let refused = false;
  try {
    await revived.request('session.start', {
      profileId: null,
      policy: (await import(asUrl(DEFAULTS))).STUDY_POLICY,
      origin: { kind: 'instant', durationMs: 60_000 },
    });
  } catch (err) {
    refused = err?.code === 'E_SESSION_FROZEN';
  }
  check('a restarted service still refuses to weaken the session', refused);
  revived.close();
}

main()
  .catch((err) => {
    console.error('\nservice check threw:', err);
    failures.push('unexpected error');
  })
  .finally(() => {
    cleanup();
    console.log('');
    if (failures.length > 0) {
      console.error(`service check FAILED — ${failures.join(', ')}\n`);
      process.exit(1);
    }
    console.log(`service check OK — ${String(step)} assertions with real processes\n`);
    process.exit(0);
  });
