#!/usr/bin/env node
/**
 * The `cloak-watchdog` process.
 *
 * Its whole job is to notice that the core has stopped and start it again. It
 * holds no session state and makes no enforcement decisions, so there is very
 * little here that can itself go wrong — which is the point.
 */
import process from 'node:process';
import { Supervisor } from './supervisor.js';

function flag(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((a) => a.startsWith(prefix));
  return found?.slice(prefix.length);
}

const coreCommand = flag('core') ?? 'cloak-core';
const coreArgs = (flag('core-args') ?? '').split(' ').filter((a) => a !== '');

const supervisor = new Supervisor({
  name: 'cloak-core',
  command: coreCommand,
  args: coreArgs,
  onLog: (level, message) => {
    if (level === 'warn') console.warn(`[cloak-watchdog] ${message}`);
    else console.log(`[cloak-watchdog] ${message}`);
  },
  onStateChange: (state) => {
    console.log(`[cloak-watchdog] core is ${state}`);
    if (state === 'crash-looping') {
      // Loud on purpose. The service reports this as degraded protection rather
      // than letting a broken core look like a healthy one.
      console.error(
        '[cloak-watchdog] the core keeps failing to start — giving up for now',
      );
    }
  },
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    supervisor.stop();
    process.exit(0);
  });
}

supervisor.start();
console.log('[cloak-watchdog] supervising the core');
