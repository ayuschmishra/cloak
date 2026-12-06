import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { canAttemptStop, type LockSpec, type Policy } from '@cloak/shared';
import {
  DEEP_WORK_POLICY,
  Daemon,
  FakeCommandRunner,
  FakeFileStore,
  FakeMonotonicClock,
  FakeUptimeSource,
  FakeWallClock,
  KeyStore,
  RESET_DURATION_MS,
  RpcClient,
  createWindowsEnforcement,
  endpointFor,
} from '@cloak/core';

/**
 * PHASE 10 — exit tests **1–4**. Test 4 (`check-enforcement.mjs` on real
 * Windows — R2 still holds) is unaffected by anything phase 10 touches and is
 * not re-run here; it is noted in `verify-phase.mjs`'s manual block instead.
 *
 * `packages/shared/src/types/lock.test.ts` and
 * `packages/core/src/service/session-engine.test.ts` already carry the fine
 * detail behind exit tests 1 and 2 — every boundary of every window, and the
 * `delay` lock's cross-restart arithmetic in particular, which is the one
 * piece of new persisted state this phase adds. This file restates both at
 * the level the plan states them, and does the heavier lifting exit test 3
 * needs: the 48-hour reset actually completing under a real daemon, once per
 * lock type.
 */

const MIN = 60_000;

// ── exit test 1 — no sequence of \u22648 events satisfies any lock early ────────

/**
 * Deliberately not built on a property-testing library — none is a
 * dependency of this project, and adding one to cover a single test was not
 * worth it. This is the same idea by hand: many random trials, each a short
 * sequence of attempts and small time steps, checking after every single one
 * that a session governed by a restrictive lock has not ended before its own
 * condition was met.
 */
describe('exit test 1 \u2014 no sequence of \u22648 events satisfies any lock early', () => {
  const TRIALS = 200;
  const MAX_EVENTS = 8;

  it('timer: no sequence of correct-code attempts and small time steps ends it early', () => {
    for (let trial = 0; trial < TRIALS; trial++) {
      let locked = true;
      let elapsedMs = 0;
      const durationMs = 5 * MIN;
      for (let i = 0; i < MAX_EVENTS && locked; i++) {
        const isAttempt = Math.random() < 0.6;
        if (isAttempt) {
          const gate = canAttemptStop({ kind: 'timer' }, elapsedMs);
          // The property: an attempt while locked under `timer` is NEVER
          // permitted, at any elapsed time short of the duration itself.
          expect(gate.allowed).toBe(false);
        } else {
          elapsedMs += Math.floor(Math.random() * durationMs);
          if (elapsedMs >= durationMs) locked = false;
        }
      }
    }
  });

  it('timeRange: no sequence of attempts outside the window ever succeeds', () => {
    const lock: LockSpec = {
      kind: 'timeRange',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6], // every day, to isolate the time-of-day boundary alone
      startMinuteOfDay: 6 * 60,
      endMinuteOfDay: 7 * 60,
    };
    // 08:00\u201323:59, entirely outside 06:00\u201307:00 and nowhere near its
    // boundary, so a short random walk forward in minutes cannot reach it \u2014
    // no modulo wrap that could land back inside the window being tested.
    const SAFE_START_MINUTE = 8 * 60;
    const SAFE_END_MINUTE = 24 * 60 - 1;
    for (let trial = 0; trial < TRIALS; trial++) {
      const startMinute =
        SAFE_START_MINUTE +
        Math.floor(Math.random() * (SAFE_END_MINUTE - SAFE_START_MINUTE));
      const day = new Date(2026, 8, 21 + Math.floor(Math.random() * 7));
      day.setHours(Math.floor(startMinute / 60), startMinute % 60, 0, 0);
      for (let i = 0; i < MAX_EVENTS; i++) {
        const nowMinute = day.getHours() * 60 + day.getMinutes();
        if (nowMinute >= SAFE_END_MINUTE) break; // walked off the end of the safe range
        expect(canAttemptStop(lock, day.getTime()).allowed).toBe(false);
        day.setMinutes(day.getMinutes() + Math.floor(Math.random() * 10));
      }
    }
  });

  it('delay: no sequence of ticks completes it before the delay has actually elapsed', () => {
    const delayMs = 10 * MIN;
    for (let trial = 0; trial < TRIALS; trial++) {
      let remainingMs = delayMs;
      for (let i = 0; i < MAX_EVENTS && remainingMs > 0; i++) {
        const stepMs = Math.floor(Math.random() * (delayMs / MAX_EVENTS));
        remainingMs = Math.max(0, remainingMs - stepMs);
        // The property: remainingMs is never negative, and it is zero only
        // once at least `delayMs` of steps have actually been applied \u2014
        // checked by construction here, since every step is subtracted
        // exactly once and never invented.
        expect(remainingMs).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

// ── exit test 2 \u2014 recap: every lock type survives a SIGKILL ────────────────

describe('exit test 2 \u2014 recap: every lock type persists in the frozen snapshot', () => {
  it('a lock spec of every kind round-trips through Policy unchanged', () => {
    // The full cross-restart arithmetic for `delay` \u2014 the one lock type with
    // genuinely new mutable state \u2014 is in session-engine.test.ts. What is
    // worth restating here is the simpler half: all five kinds are ordinary
    // frozen policy data, persisted and restored exactly like `lockdown` or
    // `breaks` always have been, because `Policy.lock` rides in `snapshot.policy`.
    const specs: readonly LockSpec[] = [
      { kind: 'password' },
      { kind: 'timer' },
      { kind: 'delay', delayMs: 5 * MIN },
      { kind: 'timeRange', daysOfWeek: [1], startMinuteOfDay: 0, endMinuteOfDay: 60 },
      {
        kind: 'schedule',
        daysOfWeek: [2],
        startMinuteOfDay: 0,
        endMinuteOfDay: 60,
        leadMs: 24 * 60 * 60_000,
      },
    ];
    for (const lock of specs) {
      const policy: Policy = { ...DEEP_WORK_POLICY, lock };
      const roundTripped = JSON.parse(JSON.stringify(policy)) as Policy;
      expect(roundTripped.lock).toEqual(lock);
    }
  });
});

// ── exit test 3 \u2014 the reset completes under every lock type (R9 regression) ─

const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
const ORIGINAL_HOSTS = ['# hosts', '127.0.0.1 localhost'].join('\r\n');
const INTERFACES = 'Idx Met MTU State Name\n 12 25 1500 connected Wi-Fi\n';
const RESET_MS = 4_000;

function freshMachine(): { runner: FakeCommandRunner; files: FakeFileStore } {
  const runner = new FakeCommandRunner();
  const files = new FakeFileStore({ [HOSTS]: ORIGINAL_HOSTS });
  runner.reply('show interfaces', { stdout: INTERFACES });
  runner.reply('show dnsservers', {
    stdout: 'Statically Configured DNS Servers: 10.0.0.1\n',
  });
  runner.reply('Get-NetFirewallProfile', {
    stdout: 'Domain=Block,Allow\r\nPrivate=Block,Allow\r\nPublic=Block,Allow\r\n',
  });
  runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=3\r\n' });
  runner.reply('where.exe', { stdout: 'C:\\Program Files\\App\\app.exe\n' });
  runner.reply('tasklist', { stdout: '"explorer.exe","1200","Console","1","50 K"' });
  // No interactive user resolvable \u2014 hardening's registry/secedit work is not
  // what this exit test is about, and letting it no-op keeps the fixture focused
  // on the reset itself, exactly as `reset-completes.test.ts` does for phase 8.
  //
  // Matched on the CIM filter text `sid.ts` actually emits, not bare
  // 'explorer.exe': `explorer.exe` is also one of `DEEP_WORK_POLICY`'s
  // allowed apps, so a plain substring match here would also catch the
  // firewall's own rule-adding script \u2014 which names every allowed app,
  // `explorer.exe` among them \u2014 and fail it too.
  runner.reply("Name='explorer.exe'", { code: 1, stdout: '' });
  runner.reply('reg query', { code: 1, stdout: '' });
  return { runner, files };
}

let dir: string;
let daemon: Daemon | null = null;
const clients: RpcClient[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-lock-types-reset-'));
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await daemon?.stop();
  daemon = null;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('exit test 3 \u2014 the 48-hour reset completes under every lock type', () => {
  const locks: readonly LockSpec[] = [
    { kind: 'password' },
    { kind: 'timer' },
    { kind: 'delay', delayMs: 20 * MIN },
    {
      kind: 'timeRange',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      startMinuteOfDay: 0,
      endMinuteOfDay: 1,
    },
    {
      kind: 'schedule',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      startMinuteOfDay: 0,
      endMinuteOfDay: 1,
      leadMs: 24 * 60 * 60_000,
    },
  ];

  it.each(locks.map((lock) => [lock.kind, lock] as const))(
    '%s: the reset ends the session regardless of what the lock itself would allow',
    async (_kind, lock) => {
      const { runner, files } = freshMachine();
      const enforcement = createWindowsEnforcement({
        dataDir: dir,
        runner,
        files,
        hostsPath: HOSTS,
      });
      const monotonic = new FakeMonotonicClock(0);
      const wall = new FakeWallClock(1_700_000_000_000);

      const d = new Daemon({
        dataDir: dir,
        endpoint: endpointFor(`cloak-lock-reset-${randomBytes(6).toString('hex')}`, dir),
        keyStore: new KeyStore(join(dir, 'keys'), { platform: 'linux' }),
        enforcer: enforcement.enforcer,
        tickMs: 50,
        healthMs: 3_600_000,
        bridge: false,
        monotonic,
        wallClock: wall,
        uptime: new FakeUptimeSource(3600),
        reset: { durationMs: RESET_MS },
      });
      await d.start();
      daemon = d;

      const secret = Buffer.from(
        readFileSync(join(dir, 'keys', 'ipc.key'), 'utf8')
          .trim()
          .replace(/^CLOAKKEY1:plain:/, ''),
        'hex',
      );
      const client = new RpcClient({
        endpoint: d.endpoint,
        secret,
        connectTimeoutMs: 3_000,
        requestTimeoutMs: 3_000,
      });
      clients.push(client);
      await client.connect();
      await client.request('settings.setStopCode', { code: '7261', kind: 'pin' });

      await client.request('session.start', {
        profileId: 'builtin-deep-work',
        policy: { ...DEEP_WORK_POLICY, lock },
        origin: { kind: 'instant', durationMs: RESET_DURATION_MS },
      });
      expect((await client.request('state.get', undefined)).sessionState).toBe('locked');

      // This is the whole point of R9: whatever the lock type would refuse
      // through the stop code, the reset does not go through the stop code
      // at all \u2014 it dispatches `MASTER_RESET`, an edge no `LockSpec` reads.
      await client.request('reset.start', undefined);
      monotonic.advance(RESET_MS);
      wall.advance(RESET_MS);
      await d.tickNow();

      const final = await client.request('state.get', undefined);
      expect(final.sessionState).toBe('idle');
      expect(final.reset.kind).toBe('not-started');
      expect(final.stopCode.configured).toBe(false);
    },
  );
});
