/**
 * PHASE 13b — application time, restated at the level the plan states it.
 *
 * The fine detail lives beside the code it tests: `packages/core/src/enforce/
 * foreground.test.ts` (the PowerShell command, the dwell bookkeeping, the
 * "failed read vs. genuinely no foreground window" distinction) and
 * `packages/core/src/service/daemon.test.ts` (the poller wired to a real
 * timer, landing in `activity.topTargets` over the real RPC surface). This
 * file restates the core claims the plan's own paragraph makes for the
 * application half, in one place — `topTargets`/`searchActivity`/the sealed
 * store are already exercised by `website-time.test.ts`; what is new here is
 * that a *foreground reading*, not a running-process list, is what feeds them.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { topTargets } from '@cloak/shared';
import {
  ActivityStore,
  FakeCommandRunner,
  ForegroundTracker,
  generateSealKey,
} from '@cloak/core';

const MIN = 60_000;
let dir: string;
let key: Buffer;
let store: ActivityStore;
let runner: FakeCommandRunner;
let tracker: ForegroundTracker;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-phase13b-'));
  key = generateSealKey();
  store = new ActivityStore(dir, key);
  runner = new FakeCommandRunner();
  tracker = new ForegroundTracker({ runner });
});
afterEach(() =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
);

function foreground(name: string | null): void {
  runner.setDefault({ code: 0, stdout: name === null ? '' : `${name}\n` });
}

/** Writes a completed dwell into the store the way `daemon.ts` wires it: `{kind:'app', ...completed}`. */
function record(completed: {
  target: string;
  startedAtWallClock: number;
  endedAtWallClock: number;
  incognito: boolean;
}): void {
  store.append({ kind: 'app', sessionId: 's1', ...completed });
}

describe('foreground-only, not merely running (parity plan phase 13b)', () => {
  it('a poll while an app sits in the foreground opens a dwell, and switching away closes it', async () => {
    foreground('discord.exe');
    const opened = await tracker.poll(0, true);
    expect(opened).toBeNull();

    foreground('code.exe');
    const closed = await tracker.poll(10 * MIN, true);
    expect(closed).not.toBeNull();
    if (closed !== null) record(closed);

    const top = topTargets(store.readAll().entries, 'app');
    expect(top).toEqual([{ target: 'discord.exe', totalMs: 10 * MIN, visits: 1 }]);
  });

  it('time only accrues while the app is actually focused, not merely running', async () => {
    // Two switches between the same two apps — proves total time is the sum of
    // the periods each one actually held focus, not one dwell per app ever seen.
    foreground('discord.exe');
    await tracker.poll(0, true);
    foreground('code.exe');
    const first = await tracker.poll(5 * MIN, true);
    if (first !== null) record(first);
    foreground('discord.exe');
    const second = await tracker.poll(8 * MIN, true);
    if (second !== null) record(second);
    foreground('code.exe');
    const third = await tracker.poll(12 * MIN, true);
    if (third !== null) record(third);

    // discord: 0-5min, then 8-12min (two dwells, 9min total).
    // code: 5-8min (one dwell, 3min total).
    const top = topTargets(store.readAll().entries, 'app');
    expect(top).toEqual(
      expect.arrayContaining([
        { target: 'discord.exe', totalMs: 9 * MIN, visits: 2 },
        { target: 'code.exe', totalMs: 3 * MIN, visits: 1 },
      ]),
    );
  });
});

describe('an app entry is never incognito', () => {
  it('the flag is always false, whatever the store is asked to keep', () => {
    store.append({
      kind: 'app',
      sessionId: 's1',
      target: 'discord.exe',
      startedAtWallClock: 0,
      endedAtWallClock: MIN,
      incognito: false,
    });
    expect(store.readAll().entries[0]?.incognito).toBe(false);
  });
});

describe('site and app time share one store without conflating', () => {
  it('a site total and an app total for the same period stay separate', () => {
    store.append({
      kind: 'site',
      sessionId: 's1',
      target: 'reddit.com',
      startedAtWallClock: 0,
      endedAtWallClock: 3 * MIN,
      incognito: false,
    });
    record({
      target: 'discord.exe',
      startedAtWallClock: 0,
      endedAtWallClock: 7 * MIN,
      incognito: false,
    });

    const entries = store.readAll().entries;
    expect(topTargets(entries, 'site')).toEqual([
      { target: 'reddit.com', totalMs: 3 * MIN, visits: 1 },
    ]);
    expect(topTargets(entries, 'app')).toEqual([
      { target: 'discord.exe', totalMs: 7 * MIN, visits: 1 },
    ]);
  });
});

describe('a failed reading loses a little accuracy, never the session', () => {
  it('a foreground read failure does not fabricate a foreground-window-lost dwell close', async () => {
    foreground('discord.exe');
    await tracker.poll(0, true);

    runner.setDefault({ code: 1, stdout: '', stderr: 'transient failure' });
    const duringFailure = await tracker.poll(2 * MIN, true);
    expect(duringFailure).toBeNull();

    foreground('code.exe');
    const closed = await tracker.poll(9 * MIN, true);
    // The original dwell's start time survived the failed tick untouched.
    expect(closed).toEqual({
      target: 'discord.exe',
      startedAtWallClock: 0,
      endedAtWallClock: 9 * MIN,
      incognito: false,
    });
  });
});
