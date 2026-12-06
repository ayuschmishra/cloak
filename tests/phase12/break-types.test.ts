import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Policy } from '@cloak/shared';
import {
  FakeMonotonicClock,
  FakeUptimeSource,
  FakeWallClock,
  RecordingEnforcer,
  STUDY_POLICY,
  SessionEngine,
  SessionStore,
  generateSealKey,
} from '@cloak/core';

/**
 * PHASE 12b — exit test 3: allowance, reward and session accounting under
 * clock tampering in both directions.
 *
 * `packages/shared/src/types/breaks.test.ts` already proves the pure
 * arithmetic for all three types — the ledger, the rolling window, the
 * plateauing reward pool. What this file proves is the end-to-end claim the
 * exit test actually asks for: run the *real* `SessionEngine` and
 * `BreakTimer` together, wind the system clock both directions while a
 * session is live, and confirm none of the three types' numbers move.
 *
 * They inherit that immunity from `ElapsedTracker` rather than needing their
 * own defence — see `shared/src/types/breaks.ts`'s module doc comment,
 * "Accounting, and why exit test 3 is answered by construction" — so this
 * file is the proof that the construction actually holds together, not a
 * second, independent mechanism.
 */

const MIN = 60_000;
let dir: string;
let key: Buffer;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-break-types-'));
  key = generateSealKey();
});
afterEach(() =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
);

function harness() {
  const store = new SessionStore(dir, key);
  const enforcer = new RecordingEnforcer();
  const wall = new FakeWallClock(1_700_000_000_000);
  const monotonic = new FakeMonotonicClock(0);
  const uptime = new FakeUptimeSource(3600);
  const engine = new SessionEngine({
    store,
    enforcer,
    wallClock: wall,
    monotonic,
    uptime,
  });
  engine.setStopCode('9142', 'pin');
  const passHonestly = (ms: number): void => {
    monotonic.advance(ms);
    wall.advance(ms);
    uptime.advance(ms / 1000);
  };
  const tamperWallForward = (ms: number): void => wall.advance(ms);
  const tamperWallBackward = (ms: number): void => wall.jumpTo(wall.now() - ms);
  return {
    engine,
    wall,
    monotonic,
    uptime,
    passHonestly,
    tamperWallForward,
    tamperWallBackward,
  };
}

const start = (engine: SessionEngine, policy: Policy, durationMs = 4 * 60 * MIN) =>
  engine.start({ profileId: 'p', policy, origin: { kind: 'instant', durationMs } });

describe('allowance — rolling window', () => {
  const policy: Policy = {
    ...STUDY_POLICY,
    breaks: {
      ...STUDY_POLICY.breaks,
      spec: {
        kind: 'allowance',
        allowanceMs: 10 * MIN,
        period: { kind: 'rolling', windowMs: 30 * MIN },
      },
    },
  };

  it('is unaffected by the wall clock winding forward mid-session', async () => {
    const h = harness();
    await start(h.engine, policy);
    h.passHonestly(10 * MIN);
    await h.engine.tick();
    const before = h.engine.breakStatus().availableMs;

    h.tamperWallForward(5 * 60 * MIN); // a huge jump, no real time passing
    await h.engine.tick();

    expect(h.engine.breakStatus().availableMs).toBe(before);
    expect(before).toBe(10 * MIN); // nothing worked off yet — the full pool
  });

  it('is unaffected by the wall clock winding backward mid-session', async () => {
    const h = harness();
    await start(h.engine, policy);
    h.passHonestly(10 * MIN);
    await h.engine.startBreak(4 * MIN);
    h.passHonestly(4 * MIN);
    await h.engine.tick(); // the break ends, 4 minutes recorded in the ledger

    const before = h.engine.breakStatus().availableMs;
    h.tamperWallBackward(2 * 60 * MIN);
    await h.engine.tick();

    expect(h.engine.breakStatus().availableMs).toBe(before);
    expect(before).toBe(6 * MIN); // 10-minute pool, 4 already spent
  });

  it('only refills through genuinely worked time, never through wall-clock jumps', async () => {
    const h = harness();
    await start(h.engine, policy);
    h.passHonestly(5 * MIN);
    await h.engine.startBreak(10 * MIN); // spends the whole pool
    h.passHonestly(10 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(0);

    // A wall-clock jump alone must not look like the 30-minute window passing.
    h.tamperWallForward(40 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(0);

    // Only real, monotonic-backed work refills it.
    h.passHonestly(31 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(10 * MIN);
  });
});

describe('reward', () => {
  const policy: Policy = {
    ...STUDY_POLICY,
    breaks: {
      ...STUDY_POLICY.breaks,
      spec: { kind: 'reward', earnRatio: 0.2, expiresAfterMs: 30 * MIN },
    },
  };

  it('the pool size tracks worked time, not wall-clock time, in either tamper direction', async () => {
    const h = harness();
    await start(h.engine, policy);
    h.passHonestly(20 * MIN);
    await h.engine.tick();
    const earnedBefore = h.engine.breakStatus().earnedMs;
    expect(earnedBefore).toBe(4 * MIN); // 0.2 * 20

    h.tamperWallForward(3 * 60 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().earnedMs).toBe(earnedBefore);

    h.tamperWallBackward(5 * 60 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().earnedMs).toBe(earnedBefore);
  });

  it('a spent reward stays spent regardless of which way the clock is wound afterwards', async () => {
    const h = harness();
    await start(h.engine, policy);
    h.passHonestly(30 * MIN); // earns the full 6-minute pool
    await h.engine.tick();
    await h.engine.startBreak(6 * MIN);
    h.passHonestly(6 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(0);

    h.tamperWallForward(2 * 60 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(0);

    h.tamperWallBackward(4 * 60 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(0);
  });
});

describe('sessions', () => {
  const policy: Policy = {
    ...STUDY_POLICY,
    breaks: {
      ...STUDY_POLICY.breaks,
      cooldownMs: 0,
      spec: { kind: 'sessions', allowedUses: 2, useMs: 5 * MIN },
    },
  };

  it('the remaining count survives a forward clock jump — a jump is not a use', async () => {
    const h = harness();
    await start(h.engine, policy);
    h.passHonestly(MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(5 * MIN);

    h.tamperWallForward(10 * 60 * MIN);
    await h.engine.tick();
    // Still exactly one use's worth available, not zero and not doubled.
    expect(h.engine.breakStatus().availableMs).toBe(5 * MIN);
    expect(h.engine.breakStatus().breaksTaken).toBe(0);
  });

  it('a used session stays used across a backward clock jump', async () => {
    const h = harness();
    await start(h.engine, policy);
    h.passHonestly(MIN);
    await h.engine.startBreak(5 * MIN);
    h.passHonestly(5 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().breaksTaken).toBe(1);

    h.tamperWallBackward(3 * 60 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().breaksTaken).toBe(1);
    expect(h.engine.breakStatus().availableMs).toBe(5 * MIN); // one use left, not reset to two
  });

  it('winding the clock forward does not manufacture an extra use once all are spent', async () => {
    const h = harness();
    await start(h.engine, policy);
    for (let i = 0; i < 2; i++) {
      h.passHonestly(MIN);
      await h.engine.startBreak(5 * MIN);
      h.passHonestly(5 * MIN);
      await h.engine.tick();
    }
    expect(h.engine.breakStatus().availableMs).toBe(0);

    h.tamperWallForward(24 * 60 * MIN);
    await h.engine.tick();
    expect(h.engine.breakStatus().availableMs).toBe(0);
    expect(h.engine.breakStatus().breaksTaken).toBe(2);
  });
});
