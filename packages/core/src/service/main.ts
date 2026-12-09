#!/usr/bin/env node
/**
 * The `cloak-core` process.
 *
 * Started by the Windows Service host in production, and directly by the tests.
 * It parses a couple of flags, brings the daemon up, and then gets out of the
 * way. Everything interesting lives in `Daemon`.
 *
 * On shutdown it persists and exits without touching the session: stopping the
 * service is not the same as ending a session, and the restrictions stay in force
 * until whatever starts next picks the session back up.
 */
import process from 'node:process';
import { Daemon } from './daemon.js';
import { defaultDataDir } from '../keys/key-store.js';
import { enforcementFor } from '../enforce/windows.js';

function flag(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found?.slice(prefix.length);
}

const dataDir = flag('data-dir') ?? defaultDataDir();

const log = (level: 'info' | 'warn', message: string): void => {
  const line = `[cloak-core] ${message}`;
  if (level === 'warn') console.warn(line);
  else console.log(line);
};

/*
 * The real enforcement, on the real machine.
 *
 * This used to be missing, and its absence was invisible: `Daemon` falls back to
 * a `NoopEnforcer`, so the service ran sessions that enforced nothing while
 * reporting itself locked. `enforcementFor` is a tested decision rather than an
 * argument that can be left out again.
 */
const enforcement = enforcementFor({ platform: process.platform, dataDir });
if (enforcement === null && process.platform === 'win32') {
  log('warn', 'no enforcement available on this platform — sessions will not block');
}

const daemon = new Daemon({
  dataDir,
  endpoint: flag('endpoint'),
  ...(enforcement === null
    ? {}
    : {
        enforcer: enforcement.enforcer,
        sweeper: enforcement.sweeper,
        foreground: enforcement.foreground,
        interactiveSessions: enforcement.interactiveSessions,
        // Without this the service never closes a browser during an allowlist
        // block, however long its extension stays silent (VM finding B41).
        browserGuard: enforcement.browserGuard,
        // The stack's incognito layer turns private browsing off during
        // allowlist blocks, so Edge isn't closed for InPrivate (B42).
        privateBrowsingOffDuringAllowlist: true,
      }),
  onLog: log,
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(
    `[cloak-core] ${signal} — persisting and exiting; the session is unaffected`,
  );
  await daemon.stop();
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void shutdown(signal));
}

daemon.start().then(
  () => {
    // Read by the supervisor and by the tests to know the socket is up.
    console.log(`[cloak-core] ready ${daemon.endpoint}`);
  },
  (err: unknown) => {
    console.error('[cloak-core] failed to start:', err);
    process.exit(1);
  },
);
