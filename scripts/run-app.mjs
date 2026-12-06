#!/usr/bin/env node
/**
 * Runs Cloak on this machine, for real.
 *
 * `npm run app`.
 *
 * What it does, in order: builds the workspace, points the app at a development
 * data directory inside the repository, and starts the interface. The interface
 * then starts the service itself — **detached**, so it keeps running when you
 * close the window, which is the behaviour Cloak is built around: a session lives
 * in the service, not in the window.
 *
 * Two things worth knowing before the first run.
 *
 * **Without administrator rights everything works except the blocking.** The app,
 * the service, sessions, the countdown, breaks, the stop code, statistics — all
 * of it runs as a normal user. Editing the hosts file and the firewall does not,
 * so a session will start, report itself locked, and fail its protection check.
 * That is the honest failure and the app says so rather than pretending.
 *
 * **The development run is kept apart from an installed Cloak.** Its data lives
 * in `.cloak-dev/` in the repository rather than `C:\\ProgramData\\Cloak`, and it
 * listens on its own pipe. Two services on one pipe would be two things
 * convinced they own the hosts file.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEV_DATA = join(ROOT, '.cloak-dev');

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const elevated = (() => {
  if (process.platform !== 'win32') return process.getuid?.() === 0;
  // `net session` needs administrator rights and fails cleanly without them.
  const probe = spawnSync('net', ['session'], { stdio: 'ignore', shell: false });
  return probe.status === 0;
})();

console.log('\nCloak — development run\n');
console.log(`  data       ${DEV_DATA}`);
console.log(
  `  elevated   ${elevated ? 'yes — sessions will really block' : 'no — sessions will run but block nothing'}`,
);
if (!elevated && process.platform === 'win32') {
  console.log(
    '\n  Everything except the blocking works without administrator rights.\n' +
      '  To see a session actually block sites, close this and start it from a\n' +
      '  PowerShell window opened with "Run as administrator".',
  );
}
console.log('');

mkdirSync(DEV_DATA, { recursive: true });

// The interface bundles the core's client from source, but the *service* the
// app starts is the built one, so the build has to happen first.
console.log('building…');
const build = spawnSync(npx, ['tsc', '--build'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (build.status !== 0) {
  console.error('\nBuild failed — not starting.\n');
  process.exit(build.status ?? 1);
}

/*
 * The endpoint comes from the core, never from here.
 *
 * `endpointFor` is the one place that knows an endpoint is a named pipe on
 * Windows and a socket file everywhere else, and `ipc.test.ts` fails the build
 * if anything else builds one. Imported after the build above, because that is
 * what produces the file.
 */
const { endpointFor } = await import(
  pathToFileURL(join(ROOT, 'packages', 'core', 'dist', 'client.js')).href
);
const DEV_ENDPOINT = endpointFor('cloak-core-dev', DEV_DATA);
console.log(`  endpoint   ${DEV_ENDPOINT}`);

/*
 * `--built` runs the production renderer instead of the dev server.
 *
 * The dev server is the default because it gives hot reload, but it is also the
 * only part of this that depends on the Vite/React plugin pairing — a mismatch
 * there once rendered a blank white window while the production build was
 * perfectly fine. If the window is ever empty, this is the first thing to try;
 * it is also what a packaged Cloak does.
 */
const useBuilt = process.argv.includes('--built');
console.log(`starting the interface${useBuilt ? ' (production renderer)' : ''}…\n`);
const app = spawn(npm, ['run', '-w', '@cloak/ui', useBuilt ? 'preview' : 'dev'], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    CLOAK_DATA_DIR: DEV_DATA,
    CLOAK_ENDPOINT: DEV_ENDPOINT,
  },
});

app.on('close', (code) => {
  console.log(
    '\nThe window has closed. If a session was running it still is — the service\n' +
      'keeps going on its own. To check on it, or to stop it:\n\n' +
      '  npm run app            open the window again\n' +
      `  node packages/core/dist/recover/main.js --data-dir "${DEV_DATA}"\n` +
      '                         undo anything left on the machine\n',
  );
  process.exit(code ?? 0);
});
