#!/usr/bin/env node
/**
 * `cloak-core` with no enforcement, for the developer checks only.
 *
 * check-transport, check-service and check-schedule start a core, run a real
 * Strict session through it, then kill it and delete its data directory. Run
 * against `dist/service/main.js` on Windows, that session really blocked the
 * developer's own machine, and deleting the data directory took the journal
 * with it, so nothing could undo the hosts/firewall/DNS changes (VM finding
 * B36). This entry point runs the same Daemon with the same flags, but with
 * the default no-op enforcer.
 *
 * It lives in `scripts/` and is never bundled into the SEA or the installer.
 */
import process from 'node:process';
import { Daemon } from '../packages/core/dist/index.js';

function flag(name) {
  const prefix = `--${name}=`;
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

const dataDir = flag('data-dir');
if (dataDir === undefined) {
  console.error('[cloak-core:no-enforcement] --data-dir is required');
  process.exit(2);
}

const daemon = new Daemon({
  dataDir,
  endpoint: flag('endpoint'),
  onLog: (level, message) => {
    const line = `[cloak-core] ${message}`;
    if (level === 'warn') console.warn(line);
    else console.log(line);
  },
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(
    `[cloak-core] ${signal} — persisting and exiting; the session is unaffected`,
  );
  await daemon.stop();
  process.exit(0);
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => void shutdown(signal));
}

daemon.start().then(
  () => console.log(`[cloak-core] ready ${daemon.endpoint}`),
  (err) => {
    console.error('[cloak-core] failed to start:', err);
    process.exit(1);
  },
);
