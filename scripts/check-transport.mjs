#!/usr/bin/env node
/**
 * The application's link to the service, against a real service.
 *
 * This is the check that would have caught the gap it was written for: the
 * Electron main process answered every request by throwing *"Service transport
 * lands in Phase 3"* while the renderer ran against an in-memory fake, and the
 * two halves of Cloak had never been connected in any build. Nothing noticed,
 * because the core was proven by tests that speak `RpcClient` directly and the
 * interface was proven against the fake.
 *
 * So this exercises `ServiceLink` — the object the main process actually uses —
 * against a real detached `cloak-core` on a real pipe. It does not mock the
 * client, the socket or the service.
 *
 * The four claims:
 *
 *   1. It connects to a service that is already running, and relays.
 *   2. It starts one when none is running, **detached**, so that the session
 *      outlives the window (design rule R8).
 *   3. It reconnects on its own when the service goes away and comes back.
 *   4. A session survives the link being torn down, which is what closing the
 *      window does.
 *
 * Exit codes: 0 pass, 1 fail, 2 did not run.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Never the real service entry: it would apply a real block to this machine (B36).
const CORE = join(ROOT, 'scripts', 'core-without-enforcement.mjs');
if (!existsSync(CORE)) {
  console.error(`\nThe core is not built — expected ${CORE}\nRun \`npx tsc --build\`.\n`);
  process.exit(2);
}

/*
 * `ServiceLink` is TypeScript in the UI package, which the workspace build does
 * not emit (the UI is type-checked, then bundled by electron-vite). It imports
 * nothing from Electron — deliberately, so that the piece deciding how the app
 * finds its service can be exercised without a display — so plain `tsc` can
 * compile it here and Node can run the result.
 */
// Inside the workspace, not the system temp directory: the compiled file imports
// `@cloak/core/client`, and Node resolves that by walking up to a node_modules
// that has it. From /tmp there is no such directory to find.
const OUT = join(ROOT, 'node_modules', '.cache', 'cloak-transport');
mkdirSync(OUT, { recursive: true });
const tsc = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  [
    'tsc',
    join('packages', 'ui', 'src', 'main', 'service.ts'),
    '--outDir',
    OUT,
    '--module',
    'nodenext',
    '--moduleResolution',
    'nodenext',
    '--target',
    'es2022',
    '--skipLibCheck',
  ],
  { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' },
);
if (tsc.status !== 0) {
  console.error(
    `\nCould not compile ServiceLink:\n${tsc.stdout ?? ''}${tsc.stderr ?? ''}`,
  );
  rmSync(OUT, { recursive: true, force: true });
  process.exit(2);
}
const { ServiceLink } = await import(pathToFileURL(join(OUT, 'service.js')).href);

const failures = [];
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✔ ${label}`);
  else {
    console.log(`  ✘ ${label}`);
    failures.push(detail === undefined ? label : `${label}: ${detail}`);
  }
};

const dir = mkdtempSync(join(tmpdir(), 'cloak-transport-'));
const instance = `cloak-transport-${randomBytes(5).toString('hex')}`;
// Through `endpointFor`, never by hand: `ipc.test.ts` guards that exactly one
// place in the repository knows what an endpoint looks like, and a check that
// built its own would be testing a second answer to that question.
const { endpointFor } = await import(
  pathToFileURL(join(ROOT, 'packages', 'core', 'dist', 'client.js')).href
);
const endpoint = endpointFor(instance, dir);

const children = [];
const strayDirs = [];
function startCore(detached = false) {
  const child = spawn(
    process.execPath,
    [CORE, `--data-dir=${dir}`, `--endpoint=${endpoint}`],
    { stdio: ['ignore', 'pipe', 'pipe'], detached },
  );
  if (detached) child.unref();
  children.push(child);
  return child;
}

const ready = (child, ms = 15_000) =>
  new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('the core never reported ready')), ms);
    child.stdout.on('data', (d) => {
      if (String(d).includes('ready')) {
        clearTimeout(timer);
        res();
      }
    });
  });

const waitFor = async (predicate, ms = 15_000, every = 100) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, every));
  }
  return false;
};

console.log('\nThe application can talk to the service\n');

let link = null;
try {
  // ── 1. it connects to a service that is already there ──────────────────────
  const first = startCore();
  await ready(first);

  const events = [];
  const connections = [];
  link = new ServiceLink({
    dataDir: dir,
    endpoint,
    mayStart: false,
    retryMs: 250,
    onEvent: (e) => events.push(e.type),
    onConnection: (state) => connections.push(state),
  });
  link.start();

  check(
    'it connects to a service that is already running',
    await waitFor(() => link.connected),
    `state ${link.state}: ${link.detail ?? ''}`,
  );

  const state = await link.request('state.get', undefined);
  check(
    'and relays a request to it',
    state?.sessionState === 'idle',
    JSON.stringify(state),
  );

  const profiles = await link.request('profiles.list', undefined);
  check(
    'and gets real data back, not a fixture',
    Array.isArray(profiles) && profiles.length > 0,
  );

  // ── the error path, which the interface keys its wording on ────────────────
  let refusedCode = null;
  await link
    .request('session.start', { profileId: null, policy: null, origin: null })
    .catch((e) => {
      refusedCode = e?.code ?? null;
    });
  check(
    'a refusal arrives with the code the service gave it',
    typeof refusedCode === 'string' && refusedCode.startsWith('E_'),
    `code ${String(refusedCode)}`,
  );
  check(
    'and starting with no stop code set is refused, by name',
    refusedCode === 'E_STOP_CODE_REQUIRED',
    `code ${String(refusedCode)} — the interface keys its wording on this`,
  );

  // ── 2. a session, and events pushed to the window ──────────────────────────
  //
  // A stop code first, because the service refuses to start a session without
  // one — the ordinary way out has to exist before the door is locked. This is
  // exactly what the interface does on a fresh install, so the check does it the
  // same way rather than reaching around the rule.
  await link.request('settings.setStopCode', { code: '6270', kind: 'pin' });
  check(
    'a stop code can be set through the relay',
    (await link.request('settings.stopCode', undefined))?.configured === true,
  );

  const started = await link.request('session.start', {
    profileId: 'builtin-study',
    policy: (await link.request('profiles.list', undefined))[0].policy,
    origin: { kind: 'instant', durationMs: 60_000 },
  });
  check(
    'it can start a session through the relay',
    typeof started?.sessionId === 'string',
  );
  check(
    'and the service pushes state to the window without being asked',
    await waitFor(() => events.includes('state')),
    `events: ${events.join(', ')}`,
  );

  // ── 3. the session outlives the window ─────────────────────────────────────
  link.stop();
  link = null;
  await new Promise((r) => setTimeout(r, 300));

  // Its own recorder: `connections` above belongs to the link that was stopped,
  // so measuring reconnection on it would have measured nothing.
  const reconnects = [];
  const after = new ServiceLink({
    dataDir: dir,
    endpoint,
    mayStart: false,
    retryMs: 250,
    onConnection: (state) => reconnects.push(state),
  });
  after.start();
  await waitFor(() => after.connected);
  const stillLocked = await after.request('state.get', undefined);
  check(
    'closing the window leaves the session locked — design rule R8',
    stillLocked?.sessionState === 'locked',
    `sessionState ${String(stillLocked?.sessionState)}`,
  );
  link = after;

  // ── 4. reconnection ────────────────────────────────────────────────────────
  first.kill('SIGKILL');
  check(
    'it notices the service going away',
    await waitFor(() => !link.connected),
    'still reported connected after the core was killed',
  );

  const second = startCore();
  await ready(second);
  check(
    'and reconnects on its own when it comes back',
    await waitFor(() => link.connected, 20_000),
    `state ${link.state}: ${link.detail ?? ''}`,
  );
  check(
    'and the session is still there afterwards',
    (await link.request('state.get', undefined))?.sessionState === 'locked',
  );
  check(
    'and told the interface about both transitions, so it could say so',
    reconnects.includes('connecting') &&
      reconnects.filter((x) => x === 'connected').length >= 2,
    `saw: ${reconnects.join(' → ')}`,
  );
  check(
    'the first link recorded its own connection too',
    connections.includes('connected'),
    `saw: ${connections.join(' → ')}`,
  );

  // ── 5. it starts a service, and that service outlives the process ──────────
  //
  // The behaviour `npm run app` depends on. A link that starts the core as an
  // ordinary child would work perfectly until the first time the window was
  // closed mid-session, and then take the session with it — which is the exact
  // failure design rule R8 exists to prevent. Proved by starting the link in a
  // separate process, letting that process exit, and asking whether the core is
  // still answering.
  const freshDir = mkdtempSync(join(tmpdir(), 'cloak-transport-fresh-'));
  const freshEndpoint = endpointFor(
    `cloak-fresh-${randomBytes(4).toString('hex')}`,
    freshDir,
  );

  const helper = join(OUT, 'start-once.mjs');
  writeFileSync(
    helper,
    `import { ServiceLink } from ${JSON.stringify(pathToFileURL(join(OUT, 'service.js')).href)};
const link = new ServiceLink({
  dataDir: ${JSON.stringify(freshDir)},
  endpoint: ${JSON.stringify(freshEndpoint)},
  mayStart: true,
  corePath: ${JSON.stringify(CORE)},
  retryMs: 300,
});
link.start();
const until = Date.now() + 25000;
while (Date.now() < until && !link.connected) await new Promise((r) => setTimeout(r, 150));
// Read before stopping: stop() drops the client, so \`connected\` is false after it.
console.log(link.connected ? 'CONNECTED' : 'GAVE-UP');
console.log('PID ' + String(link.startedCorePid ?? 0));
// Deliberately does NOT exit. The test kills this process, which is what has to
// happen for the assertion below to mean anything.
setInterval(() => {}, 1000);
`,
    'utf8',
  );

  /*
   * Killed, not asked to exit — and killed differently per platform, for
   * reasons worth writing down.
   *
   * The first version let the helper exit cleanly and then checked the core was
   * still there. It passed just as happily against `detached: false`, because a
   * POSIX child is reparented when its parent exits rather than killed. It
   * proved nothing about what it claimed to prove.
   *
   * On POSIX, killing the helper's whole process group separates the two cases:
   * a core started with `detached: true` leads a group of its own and survives,
   * one started as an ordinary child shares the group and dies. That is the run
   * that catches a regression in `detached`.
   *
   * On Windows the mechanism is different and so is what can be asserted. A
   * child does not die when its parent exits — there is no job object here to
   * make it — so `detached` does not change survival, and nothing this check can
   * do would discriminate. `taskkill /T` would kill the core in *both* cases, by
   * walking the recorded parent-child tree, which would be a failure reporting
   * something that is not true of the real situation. So Windows kills the
   * helper alone: still a real assertion about the property, just not one that
   * can catch that particular regression. Linux is where that is caught.
   */
  const helperProc = spawn(process.execPath, [helper], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let helperOut = '';
  helperProc.stdout.on('data', (d) => (helperOut += String(d)));

  const gotPid = await waitFor(() => /PID (\d+)/.test(helperOut), 30_000);
  check(
    'with no service running, it starts one and connects to it',
    gotPid && helperOut.includes('CONNECTED'),
    helperOut,
  );

  const orphanPid = Number(/PID (\d+)/.exec(helperOut)?.[1] ?? 0);
  check('and reports the pid of the service it started', orphanPid > 0);

  if (process.platform === 'win32') {
    // The helper alone — no /T. See the note above.
    spawnSync('taskkill', ['/PID', String(helperProc.pid), '/F'], { stdio: 'ignore' });
  } else {
    // Negative pid: the whole group the helper leads.
    try {
      process.kill(-helperProc.pid, 'SIGKILL');
    } catch {
      helperProc.kill('SIGKILL');
    }
  }
  await new Promise((r) => setTimeout(r, 800));

  const stillAlive = (() => {
    if (orphanPid <= 0) return false;
    try {
      process.kill(orphanPid, 0);
      return true;
    } catch {
      return false;
    }
  })();
  check(
    'and killing the process that started it does not take the service with it — R8',
    stillAlive,
    'the core died with the process that started it: a closed window would end a session',
  );

  const orphanedCore = new ServiceLink({
    dataDir: freshDir,
    endpoint: freshEndpoint,
    mayStart: false,
    retryMs: 250,
  });
  orphanedCore.start();
  check(
    'and it is still answering, not merely still a process',
    await waitFor(() => orphanedCore.connected, 10_000),
    `state ${orphanedCore.state}: ${orphanedCore.detail ?? ''}`,
  );
  orphanedCore.stop();

  if (orphanPid > 0) {
    try {
      process.kill(orphanPid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  strayDirs.push(freshDir);

  // ── 6. no service at all ───────────────────────────────────────────────────
  link.stop();
  second.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 300));

  const orphan = new ServiceLink({
    dataDir: dir,
    endpoint,
    mayStart: false,
    retryMs: 250,
  });
  orphan.start();
  check(
    'with no service it reports unavailable rather than hanging',
    await waitFor(() => orphan.state === 'unavailable', 10_000),
    `state ${orphan.state}`,
  );
  let noServiceCode = null;
  await orphan.request('state.get', undefined).catch((e) => {
    noServiceCode = e?.code ?? null;
  });
  check(
    'and a request fails as "no service", not as a refusal',
    noServiceCode === 'E_NO_SERVICE',
    `code ${String(noServiceCode)}`,
  );
  orphan.stop();
  link = null;
} catch (err) {
  failures.push(`threw: ${err instanceof Error ? err.stack : String(err)}`);
} finally {
  link?.stop();
  for (const c of children) {
    try {
      c.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
  await new Promise((r) => setTimeout(r, 200));
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  for (const d of strayDirs) {
    rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

if (failures.length > 0) {
  console.error('\nTransport check FAILED:');
  for (const f of failures) console.error('  • ' + f);
  console.error('');
  process.exit(1);
}
console.log(
  '\ntransport check OK — the window talks to a real service, and survives losing it\n',
);
