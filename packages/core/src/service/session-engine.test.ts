import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreEvent, Policy, ResetStatus } from '@cloak/shared';
import { SessionEngine } from './session-engine.js';
import {
  NoopEnforcer,
  RecordingEnforcer,
  CompositeEnforcer,
  planFor,
} from './enforcer.js';
import { SessionStore } from '../store/session-store.js';
import { ActivityStore } from '../store/activity-store.js';
import { generateSealKey } from '../store/seal.js';
import { FakeWallClock } from '../clock/wall-clock.js';
import { FakeMonotonicClock, FakeUptimeSource } from '../clock/monotonic-clock.js';
import { BUILT_IN_PROFILES, STUDY_POLICY } from '../policy/defaults.js';

const MIN = 60_000;
let dir: string;
let key: Buffer;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-engine-'));
  key = generateSealKey();
});
afterEach(() =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
);

/**
 * A stop code every harness sets before anything starts.
 *
 * Starting a session requires one — see `SessionEngine.start` — so a harness
 * that did not set it would fail every test in this file for a reason none of
 * them are about. Tests that *are* about the requirement clear it explicitly.
 */
const HARNESS_CODE = '4913';

function harness(
  options: { enforcer?: RecordingEnforcer; stopCode?: string | null } = {},
) {
  const store = new SessionStore(dir, key);
  const activity = new ActivityStore(dir, key);
  const enforcer = options.enforcer ?? new RecordingEnforcer();
  const wall = new FakeWallClock(1_700_000_000_000);
  const monotonic = new FakeMonotonicClock(0);
  const uptime = new FakeUptimeSource(3600);
  const events: CoreEvent[] = [];
  const engine = new SessionEngine({
    store,
    activityStore: activity,
    enforcer,
    wallClock: wall,
    monotonic,
    uptime,
    onEvent: (e) => events.push(e),
  });
  const passTime = (ms: number): void => {
    monotonic.advance(ms);
    wall.advance(ms);
    uptime.advance(ms / 1000);
  };
  const code = options.stopCode === undefined ? HARNESS_CODE : options.stopCode;
  if (code !== null) engine.setStopCode(code, 'pin');
  return { store, activity, enforcer, wall, monotonic, uptime, engine, events, passTime };
}

/** A fresh engine over an existing store — the shape of a service restart. */
function harnessOn(
  store: SessionStore,
  enforcer: RecordingEnforcer = new RecordingEnforcer(),
  options: { stopCode?: string | null } = {},
) {
  const events: CoreEvent[] = [];
  const wall = new FakeWallClock(1_700_000_000_000);
  const monotonic = new FakeMonotonicClock(0);
  const uptime = new FakeUptimeSource(3600);
  const engine = new SessionEngine({
    store,
    enforcer,
    wallClock: wall,
    monotonic,
    uptime,
    onEvent: (e) => events.push(e),
  });
  // Its own clocks, so its own `passTime`. A resumed engine advanced through the
  // clocks of the engine it replaced does not move at all, which reads as a
  // session whose remaining time never goes down.
  const passTime = (ms: number): void => {
    monotonic.advance(ms);
    wall.advance(ms);
    uptime.advance(ms / 1000);
  };
  const code = options.stopCode === undefined ? HARNESS_CODE : options.stopCode;
  if (code !== null) engine.setStopCode(code, 'pin');
  return { engine, enforcer, events, passTime };
}

const start = (
  engine: SessionEngine,
  durationMs = 25 * MIN,
  policy: Policy = STUDY_POLICY,
) =>
  engine.start({
    profileId: 'builtin-study',
    profileName: 'Study',
    policy,
    origin: { kind: 'instant', durationMs },
  });

describe('starting a session', () => {
  it('applies enforcement before declaring the session locked', async () => {
    // The ordering is the point: a session that reports locked while nothing is
    // enforced is the worst failure this service can have.
    const { engine, enforcer } = harness();
    await start(engine);
    expect(enforcer.calls[0]).toMatch(/^apply:/);
    expect(engine.locked).toBe(true);
    expect(enforcer.applied).toBe(true);
  });

  it('refuses to start when enforcement cannot be applied, and undoes what it did', async () => {
    const enforcer = new RecordingEnforcer();
    enforcer.failNextApply = 'the hosts file is read-only';
    const { engine } = harness({ enforcer });

    await expect(start(engine)).rejects.toMatchObject({ code: 'E_ENFORCEMENT_FAILED' });
    expect(engine.locked).toBe(false);
    expect(enforcer.calls).toContain('restore');
    expect(enforcer.applied).toBe(false);
  });

  it('rejects a policy that fails validation', async () => {
    const { engine } = harness();
    const bad: Policy = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, defaultAction: 'allow' },
    };
    await expect(start(engine, 25 * MIN, bad)).rejects.toMatchObject({
      code: 'E_INVALID_POLICY',
    });
  });

  it('rejects a session with no duration', async () => {
    const { engine } = harness();
    await expect(start(engine, 0)).rejects.toMatchObject({ code: 'E_BAD_DURATION' });
  });

  it('refuses to start a second session on top of a running one', async () => {
    const { engine } = harness();
    await start(engine);
    await expect(start(engine)).rejects.toMatchObject({ code: 'E_SESSION_FROZEN' });
  });

  it('freezes the policy, so the caller cannot reach into it afterwards', async () => {
    const { engine } = harness();
    const mutable: Policy = structuredClone(STUDY_POLICY);
    await start(engine, 25 * MIN, mutable);
    (mutable.websites.allow as string[]).push('reddit.com');
    expect(engine.snapshot?.policy.websites.allow).not.toContain('reddit.com');
  });
});

describe('running', () => {
  it('counts elapsed time and ends the session when it is due', async () => {
    const { engine, passTime } = harness();
    await start(engine, 25 * MIN);

    passTime(10 * MIN);
    await engine.tick();
    expect(engine.state().progress?.remainingMs).toBe(15 * MIN);
    expect(engine.locked).toBe(true);

    passTime(15 * MIN);
    await engine.tick();
    expect(engine.locked).toBe(false);
    expect(engine.machineState).toBe('idle');
  });

  it('restores enforcement when the session ends', async () => {
    const { engine, enforcer, passTime } = harness();
    await start(engine, 5 * MIN);
    passTime(5 * MIN);
    await engine.tick();
    expect(enforcer.calls).toContain('restore');
    expect(enforcer.applied).toBe(false);
  });

  it('does not end early when the wall clock is wound forward', async () => {
    const { engine, wall, monotonic, uptime } = harness();
    await start(engine, 25 * MIN);

    monotonic.advance(MIN);
    uptime.advance(60);
    wall.advance(MIN);
    await engine.tick();

    wall.advance(6 * 60 * MIN); // the tamper
    await engine.tick();

    expect(engine.locked).toBe(true);
    expect(engine.state().clockAnomalies).toBeGreaterThan(0);
  });

  it('reports a clock anomaly as an event', async () => {
    const { engine, wall, events } = harness();
    await start(engine, 25 * MIN);
    wall.advance(3 * 60 * MIN);
    await engine.tick();
    expect(events.some((e) => e.type === 'clock-anomaly')).toBe(true);
  });

  it('records blocked attempts and emits them', async () => {
    const { engine, events } = harness();
    await start(engine);
    engine.recordBlocked({
      atWallClock: 1,
      kind: 'website',
      target: 'reddit.com',
      decision: { verdict: 'block', reason: 'default-block', rule: null },
    });
    expect(engine.state().blockedAttempts).toBe(1);
    expect(engine.recentBlocked()[0]?.target).toBe('reddit.com');
    expect(events.some((e) => e.type === 'blocked')).toBe(true);
  });
});

describe('recordActivity (parity plan phase 13)', () => {
  const report = (over: Partial<{ kind: 'site' | 'app'; target: string }> = {}) => ({
    kind: 'site' as const,
    target: 'reddit.com',
    startedAtWallClock: 0,
    endedAtWallClock: 5 * MIN,
    incognito: false,
    ...over,
  });

  it('appends to the activity store, tagged with the running session', async () => {
    const { engine, activity } = harness();
    await start(engine);
    engine.recordActivity(report());
    const { entries } = activity.readAll();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.sessionId).toBe(engine.snapshot?.id);
    expect(entries[0]?.target).toBe('reddit.com');
  });

  it('drops a report when no session is running', () => {
    const { engine, activity } = harness();
    engine.recordActivity(report());
    expect(activity.readAll().entries).toEqual([]);
  });

  it('drops a report once the session that produced it has ended', async () => {
    const { engine, activity, passTime } = harness();
    await start(engine, 5 * MIN);
    passTime(5 * MIN);
    await engine.tick();
    expect(engine.machineState).toBe('idle');

    engine.recordActivity(report());
    expect(activity.readAll().entries).toEqual([]);
  });

  it('tags an app-focus dwell with kind "app", independent of site visits', async () => {
    const { engine, activity } = harness();
    await start(engine);
    engine.recordActivity(report({ kind: 'site', target: 'reddit.com' }));
    engine.recordActivity(report({ kind: 'app', target: 'discord.exe' }));
    const { entries } = activity.readAll();
    expect(entries.map((e) => ({ kind: e.kind, target: e.target }))).toEqual([
      { kind: 'site', target: 'reddit.com' },
      { kind: 'app', target: 'discord.exe' },
    ]);
  });

  it('is harmless when no activity store is wired up at all', async () => {
    const store = new SessionStore(dir, key);
    const enforcer = new RecordingEnforcer();
    const engine = new SessionEngine({
      store,
      enforcer,
      wallClock: new FakeWallClock(1_700_000_000_000),
      monotonic: new FakeMonotonicClock(0),
      uptime: new FakeUptimeSource(3600),
    });
    engine.setStopCode(HARNESS_CODE, 'pin');
    await start(engine);
    expect(() => engine.recordActivity(report())).not.toThrow();
  });
});

describe('R4 — uncertainty keeps the restrictions on', () => {
  it('marks protection degraded and re-applies when the machine drifts', async () => {
    const enforcer = new RecordingEnforcer();
    const { engine } = harness({ enforcer });
    await start(engine);

    enforcer.unhealthy = 'the hosts block was removed';
    const health = await engine.checkHealth();

    // Re-applied and re-checked; still unhealthy because the fake stays unhealthy.
    expect(health).toBe('degraded');
    expect(engine.locked).toBe(true);
    expect(enforcer.calls.filter((c) => c.startsWith('apply')).length).toBeGreaterThan(1);
  });

  it('returns to healthy once the machine matches again', async () => {
    const enforcer = new RecordingEnforcer();
    const { engine } = harness({ enforcer });
    await start(engine);

    enforcer.unhealthy = 'drifted';
    await engine.checkHealth();
    enforcer.unhealthy = null;
    expect(await engine.checkHealth()).toBe('healthy');
    expect(engine.state().protectionDetail).toBeNull();
  });

  it('the live snapshot cannot be swapped or edited in memory', async () => {
    // The first line of defence against an in-memory edit is that there is no
    // way to make one: the snapshot and its policy are deep-frozen, so this
    // throws rather than succeeding. The hash check behind it is covered in
    // freeze.test.ts and is what catches an edit made outside the process.
    const { engine } = harness();
    await start(engine);
    const snap = engine.snapshot!;

    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.policy)).toBe(true);
    expect(() => {
      Object.defineProperty(snap, 'policy', { value: null });
    }).toThrow(TypeError);
    expect(() => {
      (snap.policy.websites.allow as string[]).push('reddit.com');
    }).toThrow(TypeError);
    expect(engine.locked).toBe(true);
  });

  it('stays in failed — still enforcing — when a restore fails', async () => {
    const enforcer = new RecordingEnforcer();
    const { engine, passTime } = harness({ enforcer });
    await start(engine, 5 * MIN);

    enforcer.failRestore = true;
    passTime(5 * MIN);
    await engine.tick();

    expect(engine.machineState).toBe('failed');
    expect(engine.state().protection).toBe('unknown');
    expect(engine.state().protectionDetail).toContain('restore');
  });

  it('can retry a failed restore', async () => {
    const enforcer = new RecordingEnforcer();
    const { engine, passTime } = harness({ enforcer });
    await start(engine, 5 * MIN);
    enforcer.failRestore = true;
    passTime(5 * MIN);
    await engine.tick();

    enforcer.failRestore = false;
    await engine.retryRestore();
    expect(engine.machineState).toBe('idle');
  });
});

describe('the extension heartbeat in the read model', () => {
  const withHeartbeat = (lastSeen: () => number | null) => {
    const store = new SessionStore(dir, key);
    const monotonic = new FakeMonotonicClock(10 * MIN);
    const wall = new FakeWallClock(1_700_000_000_000);
    const uptime = new FakeUptimeSource(3600);
    const engine = new SessionEngine({
      store,
      enforcer: new RecordingEnforcer(),
      wallClock: wall,
      monotonic,
      uptime,
      filterLastSeen: lastSeen,
    });
    engine.setStopCode(HARNESS_CODE, 'pin');
    return { engine, monotonic };
  };

  it('reports how long ago the extension was heard from, with no session running', () => {
    const { engine } = withHeartbeat(() => 10 * MIN - 4_000);
    expect(engine.state().extension).toEqual({ lastSeenAgoMs: 4_000, gap: null });
  });

  it('reports never as null, not as zero', () => {
    const { engine } = withHeartbeat(() => null);
    expect(engine.state().extension?.lastSeenAgoMs).toBeNull();
  });

  it('names the gap when a Strict session has lost its website filter', async () => {
    // Never heard from at all, during a session whose level needs the filter.
    const { engine } = withHeartbeat(() => null);
    await start(engine, 30 * MIN, STUDY_POLICY);
    expect(engine.state().extension?.gap).toBe('unheard');
  });
});

describe('recovery across a restart', () => {
  it('comes back locked — a reboot is not an escape hatch', async () => {
    const first = harness();
    await start(first.engine, 60 * MIN);
    first.passTime(10 * MIN);
    await first.engine.tick();

    // A brand new engine over the same store, as after a service restart.
    const store = new SessionStore(dir, key);
    const enforcer = new RecordingEnforcer();
    const engine = new SessionEngine({
      store,
      enforcer,
      wallClock: new FakeWallClock(1_700_000_000_000 + 10 * MIN),
      monotonic: new FakeMonotonicClock(0),
      uptime: new FakeUptimeSource(3600 + 600),
    });
    await engine.initialise();

    expect(engine.locked).toBe(true);
    expect(engine.state().progress?.elapsedMs).toBe(10 * MIN);
    // And enforcement was put back, not merely assumed.
    expect(enforcer.applied).toBe(true);
  });

  it('finishes a session that ended while the service was down', async () => {
    const first = harness();
    await start(first.engine, 5 * MIN);
    first.passTime(MIN);
    await first.engine.tick();

    const store = new SessionStore(dir, key);
    const enforcer = new RecordingEnforcer();
    const engine = new SessionEngine({
      store,
      enforcer,
      wallClock: new FakeWallClock(1_700_000_000_000 + 60 * MIN),
      monotonic: new FakeMonotonicClock(0),
      uptime: new FakeUptimeSource(3600 + 3600),
    });
    await engine.initialise();

    expect(engine.locked).toBe(false);
    expect(enforcer.calls).toContain('restore');
  });

  it('starts clean when there is nothing to recover', async () => {
    const { engine } = harness();
    await engine.initialise();
    expect(engine.machineState).toBe('idle');
  });

  it('fails closed when the stored state was tampered with', async () => {
    const first = harness();
    await start(first.engine, 60 * MIN);

    // Corrupt the sealed file the way a hand edit would.
    const { writeFileSync } = await import('node:fs');
    writeFileSync(
      join(dir, 'state.json'),
      '{"payload":{},"seal":"nope","sealVersion":1}',
    );

    const engine = new SessionEngine({
      store: new SessionStore(dir, key),
      enforcer: new RecordingEnforcer(),
    });
    await engine.initialise();

    expect(engine.state().protection).toBe('unknown');
    expect(engine.state().protectionDetail).toMatch(/tamper|integrity|seal|hash/i);
  });
});

describe('R1 and R9 — the guaranteed exit, from the engine side', () => {
  /*
   * Five tests stood here, and between them they walked the emergency unlock's
   * whole staircase: reason, phrase, hold, release, cancel, grant. The engine
   * owns none of that any more. The countdown lives in `MasterReset`, outside
   * this class, and what the engine keeps is two much smaller jobs — end a
   * session when the reset says so, and *report* a countdown it cannot touch.
   *
   * These test those two jobs. The countdown's own arithmetic is
   * `reset/master-reset.test.ts`; end-to-end, over the socket, is
   * `tests/phase8/reset-completes.test.ts`.
   */

  it('ends the session and undoes enforcement', async () => {
    const { engine, enforcer } = harness();
    await start(engine, 60 * MIN);
    expect(enforcer.applied).toBe(true);

    expect(await engine.endForMasterReset()).toBe(true);
    expect(engine.locked).toBe(false);
    expect(engine.machineState).toBe('idle');
    expect(enforcer.applied).toBe(false);
  });

  it('journals it as cancelled, because that is what happened', async () => {
    // Not a new outcome name. `cancelled` already meant "ended before its time,
    // deliberately", which is exactly this; inventing a sixth outcome would have
    // meant every reader of the journal learning about it, including the
    // statistics screen, to describe a session that ended early either way.
    const { engine, store } = harness();
    await start(engine, 60 * MIN);
    await engine.endForMasterReset();

    const { entries } = store.readJournal();
    expect(entries.some((e) => e.event === 'session-cancelled')).toBe(true);
  });

  it('reaches into the failed state, which is most of the reason it exists', async () => {
    /*
     * `failed` is where a session lands when the restore itself broke, and under
     * design rule R4 it keeps every restriction applied. A way out that did not
     * work from here would be missing from the one state where nothing else is
     * left: the stop code's own path goes through the same restore that just
     * failed.
     */
    const enforcer = new RecordingEnforcer();
    const { engine } = harness({ enforcer });
    await start(engine, 60 * MIN);

    enforcer.failRestore = true;
    await engine.endWithStopCode(HARNESS_CODE).catch(() => undefined);
    expect(engine.machineState).toBe('failed');

    enforcer.failRestore = false;
    expect(await engine.endForMasterReset()).toBe(true);
    expect(engine.machineState).toBe('idle');
  });

  it('says false rather than throwing when there is nothing to end', async () => {
    // The daemon calls this unconditionally, including when the state file was
    // too damaged to produce a session at all. Throwing here would abort a reset
    // in the situation the reset is most needed, so the answer is a boolean.
    const { engine, enforcer } = harness();
    expect(await engine.endForMasterReset()).toBe(false);
    expect(enforcer.calls).not.toContain('restore');
  });

  it('forgets the stop code without being told what it was', () => {
    // The whole premise: the reset exists because the code was forgotten, so it
    // cannot be asked for. `clearStopCode` requires it and is the wrong method.
    const { engine } = harness();
    expect(engine.stopCodeStatus().configured).toBe(true);
    expect(() => engine.clearStopCode('0000')).toThrow();

    engine.forgetStopCode();
    expect(engine.stopCodeStatus().configured).toBe(false);
  });

  it('reports the countdown in every state, and can do nothing else to it', async () => {
    /*
     * The engine is handed a getter, not the `MasterReset`. That is design rule
     * R9 expressed in the type system rather than as a rule somebody has to
     * remember: there is no reachable path from here to `start`, `cancel` or
     * `durationMs`, so no future edit to this class can slow an exit down.
     */
    const store = new SessionStore(dir, key);
    let status: ResetStatus = { kind: 'not-started', reason: 'nobody started one' };
    const engine = new SessionEngine({
      store,
      enforcer: new RecordingEnforcer(),
      wallClock: new FakeWallClock(1_700_000_000_000),
      monotonic: new FakeMonotonicClock(0),
      uptime: new FakeUptimeSource(3600),
      resetStatus: () => status,
      onEvent: () => undefined,
    });
    engine.setStopCode(HARNESS_CODE, 'pin');

    // Idle: still reported, never null. A countdown outlives any one session and
    // can be running before one starts.
    expect(engine.state().reset).toEqual(status);

    status = {
      kind: 'running',
      progress: {
        startedWall: 1_700_000_000_000,
        creditedMs: 60_000,
        remainingMs: 172_740_000,
        durationMs: 172_800_000,
        fraction: 60_000 / 172_800_000,
        complete: false,
        offlineCreditedMs: 0,
        offlineRemainingMs: 86_400_000,
      },
    };
    await start(engine, 60 * MIN);
    expect(engine.state().reset).toEqual(status);
    expect(engine.state().sessionState).toBe('locked');
  });

  it('defaults to a countdown-shaped answer when given no getter at all', () => {
    // `main.ts` always passes one; the watchdog's smoke harness and half the
    // tests in this file do not. `null` would have been the other option and is
    // worse: every screen would need a branch for "the question does not apply",
    // and the answer is never actually that.
    const { engine } = harness();
    expect(engine.state().reset.kind).toBe('not-started');
  });
});

describe('composite enforcement', () => {
  it('rolls back what it applied when a later member fails', async () => {
    const a = new RecordingEnforcer();
    const b = new RecordingEnforcer();
    b.failNextApply = 'firewall refused';
    const composite = new CompositeEnforcer([a, b]);

    await expect(composite.apply(planFor(STUDY_POLICY, 's1'))).rejects.toThrow(
      'firewall refused',
    );
    // The first member must not be left holding half an enforcement.
    expect(a.calls).toContain('restore');
    expect(a.applied).toBe(false);
  });

  it('restores every member even when one throws', async () => {
    const a = new RecordingEnforcer();
    a.failRestore = true;
    const b = new RecordingEnforcer();
    const composite = new CompositeEnforcer([a, b]);

    await expect(composite.restore()).rejects.toThrow(/could not be restored/);
    // b still got its chance — one stubborn adapter must not strand the rest.
    expect(b.calls).toContain('restore');
  });

  it('reports which member is unhealthy', async () => {
    const a = new RecordingEnforcer();
    a.unhealthy = 'hosts block missing';
    const composite = new CompositeEnforcer([a, new RecordingEnforcer()]);
    const health = await composite.verify(planFor(STUDY_POLICY, 's1'));
    expect(health.healthy).toBe(false);
    expect(health.detail).toContain('hosts block missing');
  });

  it('the no-op enforcer is healthy and harmless', async () => {
    const n = new NoopEnforcer();
    await expect(n.apply()).resolves.toBeUndefined();
    await expect(n.verify()).resolves.toMatchObject({ healthy: true });
    await expect(n.restore()).resolves.toBeUndefined();
  });
});

describe('keeping the anchor fresh', () => {
  it('re-persists elapsed time as the session runs, not only at its ends', async () => {
    // A crash between start and finish used to cost the whole session's credit,
    // because the anchor was written twice and never in between.
    const { engine, store, passTime } = harness();
    await start(engine, 60 * MIN);

    for (let i = 0; i < 40; i++) {
      passTime(1_000);
      await engine.tick();
    }

    const outcome = store.load();
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    expect(outcome.state.anchor?.elapsedMs ?? 0).toBeGreaterThanOrEqual(25_000);
  });
});

describe('the health check', () => {
  it('leaves a session it cannot read in `failed`, still enforcing, with a way out', async () => {
    // The store catches a policy whose hash no longer matches it and reports
    // tampering, so recovery has nothing trustworthy to restore from.
    //
    // Reporting `idle` here was a way to get permanently stuck: the interface
    // showed no session, the emergency unlock refused with "no session to
    // unlock", and nothing had undone the last run's hosts entries or firewall
    // rules. Restricted, with no way out.
    const { engine, store, passTime } = harness();
    await start(engine, 60 * MIN);
    passTime(1_000);
    engine.persistNow();

    const outcome = store.load();
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok' || outcome.state.snapshot === null) return;

    // Re-seal a state whose policy was widened but whose hash was left behind.
    store.save({
      ...outcome.state,
      snapshot: {
        ...outcome.state.snapshot,
        policy: {
          ...outcome.state.snapshot.policy,
          websites: {
            ...outcome.state.snapshot.policy.websites,
            allow: ['anything-at-all.example'],
          },
        },
      },
    });
    expect(store.load().kind).toBe('tampered');

    const revived = harnessOn(store);
    await revived.engine.initialise();

    // Fail closed: `failed` is an enforcing state, so nothing was released.
    expect(revived.engine.machineState).toBe('failed');
    expect(revived.engine.state().sessionState).toBe('failed');
    expect(revived.engine.state().protection).toBe('unknown');

    // R1: and there is a way out of it.
    await revived.engine.retryRestore();
    expect(revived.enforcer.calls).toContain('restore');
    expect(revived.engine.machineState).toBe('idle');
  });

  it('is healthy and silent when there is no session', async () => {
    const { engine, enforcer } = harness();
    await expect(engine.checkHealth()).resolves.toBe('healthy');
    expect(enforcer.calls).not.toContain('verify');
  });

  it('stays degraded when putting the machine back also fails', async () => {
    // R4: fail closed. A machine that cannot be re-secured is reported as
    // degraded and stays locked — it is never quietly released.
    const enforcer = new RecordingEnforcer();
    const { engine } = harness({ enforcer });
    await start(engine);

    enforcer.unhealthy = 'the firewall rule is gone';
    enforcer.failNextApply = 'access denied';
    await expect(engine.checkHealth()).resolves.toBe('degraded');
    expect(engine.locked).toBe(true);
  });
});

describe('the engine refusing what it cannot do', () => {
  it('will not expire a session that is not running', async () => {
    const { engine, enforcer } = harness();
    await expect(engine.expire()).resolves.toBeUndefined();
    expect(enforcer.calls).toHaveLength(0);
  });

  it('will not end a session with the stop code when none is running', async () => {
    // The emergency unlock's version of this threw `/no session/i`. The reset's
    // equivalent deliberately does not throw — see `endForMasterReset` above —
    // so the stop code is the one left that still should.
    const { engine } = harness();
    await expect(engine.endWithStopCode(HARNESS_CODE)).rejects.toThrow(/no session/i);
  });

  it('will not retry a restore that never failed', async () => {
    const { engine } = harness();
    await start(engine);
    await engine.retryRestore();
    expect(engine.locked).toBe(true);
  });
});

describe('blocked attempts', () => {
  it('keeps the newest and lets the oldest fall off', async () => {
    // Unbounded, this list is a memory leak on a machine left locked all day.
    const { engine } = harness();
    await start(engine);
    for (let i = 0; i < 520; i++) {
      engine.recordBlocked({
        atWallClock: 1_700_000_000_000 + i,
        kind: 'website',
        target: `host-${String(i)}.example`,
        decision: { verdict: 'block', reason: 'default-block', rule: null },
      });
    }

    const recent = engine.recentBlocked(3);
    expect(recent.map((b) => b.target)).toEqual([
      'host-519.example',
      'host-518.example',
      'host-517.example',
    ]);
    expect(engine.recentBlocked(10_000)).toHaveLength(500);
  });

  it('defaults to the most recent fifty', async () => {
    const { engine } = harness();
    await start(engine);
    for (let i = 0; i < 80; i++) {
      engine.recordBlocked({
        atWallClock: 1_700_000_000_000 + i,
        kind: 'application',
        target: 'game.exe',
        decision: { verdict: 'block', reason: 'default-block', rule: null },
      });
    }
    expect(engine.recentBlocked()).toHaveLength(50);
  });
});

describe('R1 — no policy can produce a session with no way out', () => {
  /*
   * Both tests here were about the emergency unlock's password: one proved a
   * hash set after construction was demanded, the other proved that demanding a
   * password nobody had ever set granted the unlock anyway rather than becoming
   * a lockout.
   *
   * That second test is the interesting one to lose, because it was guarding a
   * lockout the design had made possible: `requirePassword: true` plus no hash
   * on disk is a policy whose only exit needs a credential that does not exist.
   * It needed a special case in the unlock state machine to stay safe.
   *
   * Phase 8.4 removed the possibility rather than the special case. Neither exit
   * takes a credential the user might not have — the stop code is set before the
   * session and refuses to start without one, and the reset takes nothing at all
   * — so a policy has no field left with which to build that lockout. This test
   * asserts the property directly, over every shipped profile.
   */

  it('every built-in profile starts a session that both doors can open', async () => {
    for (const profile of BUILT_IN_PROFILES) {
      const { engine } = harness();
      await engine.start({
        profileId: profile.id,
        profileName: profile.name,
        policy: profile.policy,
        origin: { kind: 'instant', durationMs: 25 * MIN },
      });

      // Door one: the code, which the session could not have started without.
      // Asserted by using it — `configured` alone would pass for a code that
      // the guard then refuses to verify.
      expect(engine.stopCodeStatus().configured).toBe(true);
      await expect(engine.endWithStopCode('0000')).rejects.toMatchObject({
        code: 'E_WRONG_STOP_CODE',
      });
      expect(engine.locked).toBe(true);

      // Door two: the reset, which needs no credential at all.
      expect(await engine.endForMasterReset()).toBe(true);
      expect(engine.machineState).toBe('idle');
    }
  });

  it('refuses to start at all rather than start without a door', async () => {
    // The replacement for the lockout special case, and a better bargain: a
    // session that never began costs the user nothing, while a session running
    // with no exit costs them the machine.
    const { engine } = harness({ stopCode: null });
    await expect(start(engine)).rejects.toMatchObject({
      code: 'E_STOP_CODE_REQUIRED',
    });
    expect(engine.machineState).toBe('idle');
  });
});

describe('how long a session lasts', () => {
  it('takes its length from a wall-clock end time when given one', async () => {
    const { engine, wall } = harness();
    await engine.start({
      profileId: null,
      policy: STUDY_POLICY,
      origin: { kind: 'until', endWallClock: wall.now() + 45 * MIN },
    });
    expect(engine.state().snapshot?.durationMs).toBe(45 * MIN);
  });

  it('refuses an end time that has already passed', async () => {
    const { engine, wall } = harness();
    await expect(
      engine.start({
        profileId: null,
        policy: STUDY_POLICY,
        origin: { kind: 'until', endWallClock: wall.now() - MIN },
      }),
    ).rejects.toThrow();
  });
});

// ── breaks ──────────────────────────────────────────────────────────────────

describe('breaks', () => {
  it('stops the countdown, and starts it again where it left off', async () => {
    const { engine, passTime } = harness();
    await start(engine, 60 * MIN);

    passTime(30 * MIN);
    await engine.tick();
    expect(engine.state().progress?.remainingMs).toBe(30 * MIN);

    await engine.startBreak(5 * MIN);
    passTime(5 * MIN);
    await engine.tick();
    // Five minutes of wall time passed and the countdown did not move.
    expect(engine.state().progress?.remainingMs).toBe(30 * MIN);
    expect(engine.state().breaks.active).toBe(false); // the tick ended it

    passTime(10 * MIN);
    await engine.tick();
    expect(engine.state().progress?.remainingMs).toBe(20 * MIN);
  });

  it('makes a session end later — never sooner', async () => {
    const { engine, passTime } = harness();
    await start(engine, 30 * MIN);

    // Twenty-five minutes of work earns exactly five, so the break is granted in
    // full rather than trimmed and the arithmetic below is exact.
    passTime(25 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);
    passTime(5 * MIN);
    await engine.tick();

    // Thirty minutes of wall time have passed on a thirty-minute session and it
    // is still running, because five of them were a break.
    passTime(4 * MIN);
    await engine.tick();
    expect(engine.locked).toBe(true);

    passTime(1 * MIN);
    await engine.tick();
    expect(engine.machineState).toBe('idle');
  });

  it('leaves enforcement completely alone', async () => {
    // The whole argument for breaks not being a weakening: nothing is applied,
    // nothing is restored, the machine is exactly as locked down as it was.
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN);
    passTime(30 * MIN);
    await engine.tick();

    const before = [...enforcer.calls];
    await engine.startBreak(5 * MIN);
    passTime(2 * MIN);
    await engine.tick();
    await engine.endBreak();

    expect(enforcer.calls).toEqual(before);
    expect(enforcer.applied).toBe(true);
  });

  it('does not count break time as focused time in the history', async () => {
    const { engine, passTime, events } = harness();
    await start(engine, 30 * MIN);
    passTime(25 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);
    passTime(5 * MIN);
    await engine.tick();
    passTime(5 * MIN);
    await engine.tick();

    const ended = events.find((e) => e.type === 'session-ended');
    expect(ended?.type === 'session-ended' && ended.record.actualFocusedMs).toBe(
      30 * MIN,
    );
  });

  it('refuses a break before one has been earned', async () => {
    const { engine, passTime } = harness();
    await start(engine, 60 * MIN);
    passTime(MIN);
    await engine.tick();
    await expect(engine.startBreak(5 * MIN)).rejects.toThrow(/earned as you work/);
  });

  it('refuses one when there is no session at all', async () => {
    const { engine } = harness();
    await expect(engine.startBreak(5 * MIN)).rejects.toThrow(/no session/);
    expect(engine.breakStatus().enabled).toBe(false);
  });

  it('ending a break that is not running is harmless', async () => {
    const { engine, passTime } = harness();
    await start(engine, 60 * MIN);
    passTime(30 * MIN);
    await engine.endBreak(); // would reject if this were not harmless
  });

  it('survives a restart mid-break, and does not lose the session to it', async () => {
    // The failure this guards against: `decideRecovery` compares elapsed time
    // against the session's duration, so forgetting to subtract break credit at
    // startup would end a session the moment the service came back.
    const { engine, store, passTime } = harness();
    await start(engine, 40 * MIN);
    passTime(35 * MIN);
    await engine.tick();
    await engine.startBreak(10 * MIN);
    passTime(6 * MIN);
    await engine.tick();
    engine.persistNow();

    const resumed = harnessOn(store);
    await resumed.engine.initialise();
    expect(resumed.engine.locked).toBe(true);
    const state = resumed.engine.state();
    expect(state.breaks.active).toBe(true);
    expect(state.breaks.usedMs).toBe(6 * MIN);
    expect(state.progress?.remainingMs).toBe(5 * MIN);
  });

  it('records both ends of a break in the journal', async () => {
    const { engine, store, passTime } = harness();
    await start(engine, 60 * MIN);
    passTime(30 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);
    passTime(5 * MIN);
    await engine.tick();

    const events = store.readJournal().entries.map((e) => e.event);
    expect(events).toContain('break-start');
    expect(events).toContain('break-end');
  });
});

// ── relief (parity plan phase 12) ────────────────────────────────────────────

const RELIEVING_STUDY: Policy = {
  ...STUDY_POLICY,
  breaks: { ...STUDY_POLICY.breaks, relief: 'full' },
};

describe('relief', () => {
  it('opens websites and application termination while the break runs', async () => {
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN, RELIEVING_STUDY);
    passTime(30 * MIN);
    await engine.tick();

    expect(engine.relieved).toBe(false);
    await engine.startBreak(5 * MIN);
    expect(engine.relieved).toBe(true);

    const relieved = enforcer.lastPlan;
    expect(relieved?.capabilities.websiteAllowlist).toBe(false);
    expect(relieved?.capabilities.appTermination).toBe(false);
    expect(relieved?.capabilities.firewallRules).toBe(false);
    expect(relieved?.capabilities.dnsLock).toBe(false);
    expect(relieved?.policy.websites.defaultAction).toBe('allow');
    expect(relieved?.policy.websites.deny).toEqual([]);

    // Strict lockdown's anti-tampering capabilities are untouched by relief.
    expect(relieved?.capabilities.blockTaskManager).toBe(true);
    expect(relieved?.capabilities.blockUninstaller).toBe(true);
    expect(relieved?.capabilities.blockInstaller).toBe(true);
    expect(relieved?.capabilities.frozenPolicy).toBe(true);
    expect(relieved?.capabilities.noPause).toBe(true);
  });

  it('re-applies the real plan when the break ends early', async () => {
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN, RELIEVING_STUDY);
    passTime(30 * MIN);
    await engine.tick();

    await engine.startBreak(5 * MIN);
    expect(engine.relieved).toBe(true);
    await engine.endBreak();

    expect(engine.relieved).toBe(false);
    const real = enforcer.lastPlan;
    expect(real?.capabilities.websiteAllowlist).toBe(true);
    expect(real?.capabilities.appTermination).toBe(true);
  });

  it('re-applies the real plan when the break runs its full length', async () => {
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN, RELIEVING_STUDY);
    passTime(30 * MIN);
    await engine.tick();

    await engine.startBreak(5 * MIN);
    passTime(5 * MIN);
    await engine.tick(); // the tick that ends the break

    expect(engine.relieved).toBe(false);
    expect(enforcer.lastPlan?.capabilities.websiteAllowlist).toBe(true);
  });

  it('apply → relief → re-apply → session end leaves nothing outstanding', async () => {
    // Exit test 1, at the unit level: R2 through a break. The real-hosts-file
    // half of the same claim is `scripts/check-relief.mjs` — see
    // tests/phase12/WINDOWS.md — because a `RecordingEnforcer` has no bytes to
    // compare. What this level can prove is that the *sequence* of apply and
    // restore calls leaves the enforcer in exactly the state a session that
    // never took a break would: applied through the middle, restored at the
    // end, and nothing extra left running.
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN, RELIEVING_STUDY);
    passTime(30 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);
    passTime(5 * MIN);
    await engine.tick(); // the tick that ends the break and re-applies the real plan
    passTime(30 * MIN);
    await engine.tick();

    expect(engine.machineState).toBe('idle');
    expect(enforcer.applied).toBe(false);
    expect(enforcer.calls.at(-1)).toBe('restore');
    expect(engine.relieved).toBe(false);
  });

  it('leaves a break that was never relieved exactly as before', async () => {
    // The eleven-phase behaviour must still exist for `relief: 'none'` — this
    // is the same assertion as "leaves enforcement completely alone" above,
    // repeated here because relief's arrival is exactly the kind of change
    // that could quietly regress it for the default case.
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN); // STUDY_POLICY — relief: 'none'
    passTime(30 * MIN);
    await engine.tick();

    const before = [...enforcer.calls];
    await engine.startBreak(5 * MIN);
    expect(engine.relieved).toBe(false);
    await engine.endBreak();

    expect(enforcer.calls).toEqual(before);
  });

  it('comes back blocked, not relieved, after the service is killed mid-break', async () => {
    // Exit test 2. Nothing in `#restoreFrom` knows how to reconstruct
    // `#reliefPlan` — deliberately, since that field is never persisted — so
    // a resumed engine always re-arms the real plan regardless of what the
    // break's own (persisted) clock says.
    const { engine, store, passTime } = harness();
    await start(engine, 40 * MIN, RELIEVING_STUDY);
    passTime(10 * MIN);
    await engine.tick();
    await engine.startBreak(10 * MIN);
    expect(engine.relieved).toBe(true);
    engine.persistNow();

    const resumed = harnessOn(store);
    await resumed.engine.initialise();

    expect(resumed.engine.locked).toBe(true);
    expect(resumed.engine.relieved).toBe(false);
    expect(resumed.engine.breakStatus().active).toBe(true);
    const applied = resumed.enforcer.lastPlan;
    expect(applied?.capabilities.websiteAllowlist).toBe(true);
    expect(applied?.capabilities.appTermination).toBe(true);
  });

  it('marks protection degraded, without throwing, when relief fails to apply', async () => {
    const enforcer = new RecordingEnforcer();
    const { engine, passTime } = harness({ enforcer });
    await start(engine, 60 * MIN, RELIEVING_STUDY);
    passTime(30 * MIN);
    await engine.tick();

    enforcer.failNextApply = 'the firewall is unreachable';
    const status = await engine.startBreak(5 * MIN);

    // The break still started — it can still buy back time — but enforcement
    // did not relieve for it, and says so rather than pretending otherwise.
    expect(status.active).toBe(true);
    expect(engine.relieved).toBe(false);
    expect(engine.state().protection).toBe('degraded');
  });

  it('marks protection degraded, without extending the break, when re-apply fails at break end', async () => {
    const enforcer = new RecordingEnforcer();
    const { engine, passTime } = harness({ enforcer });
    await start(engine, 60 * MIN, RELIEVING_STUDY);
    passTime(30 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);
    expect(engine.relieved).toBe(true);

    enforcer.failNextApply = 'the hosts file is locked';
    const status = await engine.endBreak();

    expect(status.active).toBe(false); // the break ended on schedule regardless
    expect(engine.state().protection).toBe('degraded');
  });

  it('exit test 4 — cannot be started after the session has ended, and cannot outlive it', async () => {
    const { engine, passTime } = harness();
    await start(engine, 30 * MIN, RELIEVING_STUDY);
    passTime(30 * MIN);
    await engine.tick(); // the session expires here — nothing was earned to break with anyway

    expect(engine.machineState).toBe('idle');
    await expect(engine.startBreak(5 * MIN)).rejects.toMatchObject({
      code: 'E_NO_SESSION',
    });
  });

  it('exit test 4 — a break in progress still yields to the session actually ending', async () => {
    // Relief does not change the hard cap or the earn/spend arithmetic
    // `decideBreak`/`BreakTimer` already enforce — it only changes what
    // enforcement does while a break both `decideBreak` and the earlier
    // "makes a session end later" test already agree is legitimate.
    const { engine, passTime } = harness();
    await start(engine, 30 * MIN, RELIEVING_STUDY);
    passTime(25 * MIN); // earns exactly 5 minutes at the Study ratio
    await engine.tick();
    await engine.startBreak(5 * MIN);
    expect(engine.relieved).toBe(true);

    passTime(5 * MIN);
    await engine.tick(); // the break's own length ends it — relief with it
    expect(engine.relieved).toBe(false);
    expect(engine.locked).toBe(true); // the 5 minutes of work still remain

    passTime(5 * MIN);
    await engine.tick();
    expect(engine.machineState).toBe('idle');
  });

  it('exit test 5 — the frozen-break rule: relief cannot be turned on for a session already running', async () => {
    // `breaks.relief` lives in `policy.breaks`, and the whole policy is frozen
    // into the snapshot at commit — there is no RPC that edits a running
    // session's policy at all (`profiles.save` and everything else that could
    // is refused by `FROZEN_WHILE_LOCKED`/`frozenPolicy` while locked). This
    // asserts the consequence directly: the snapshot a locked session reports
    // is not the live policy object, so mutating the one you passed to
    // `start()` after the fact cannot reach it.
    const { engine, passTime } = harness();
    const policy: Policy = { ...STUDY_POLICY, breaks: { ...STUDY_POLICY.breaks } };
    await start(engine, 60 * MIN, policy);
    passTime(30 * MIN);
    await engine.tick();

    // Simulates the only way a caller could try: mutating the object it
    // happened to still hold a reference to after `start()` returned.
    (policy.breaks as { relief: string }).relief = 'full';

    await engine.startBreak(5 * MIN);
    expect(engine.relieved).toBe(false); // the frozen snapshot's 'none' governed
  });
});

// ── start gates (parity plan phase 12b) ──────────────────────────────────────

const DELAY_GATED_STUDY: Policy = {
  ...STUDY_POLICY,
  breaks: { ...STUDY_POLICY.breaks, gate: { kind: 'delay', delayMs: 60_000 } },
};

const TEXT_GATED_STUDY: Policy = {
  ...STUDY_POLICY,
  breaks: { ...STUDY_POLICY.breaks, gate: { kind: 'randomText', length: 10 } },
};

describe('start gates', () => {
  it('arms a delay gate rather than starting immediately, and applies no relief yet', async () => {
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN, DELAY_GATED_STUDY);
    passTime(30 * MIN);
    await engine.tick();

    const before = [...enforcer.calls];
    const status = await engine.startBreak(5 * MIN);

    expect(status.active).toBe(false);
    expect(status.pendingGate).toEqual({
      kind: 'delay',
      remainingMs: 60_000,
      challenge: null,
    });
    expect(enforcer.calls).toEqual(before); // no apply — nothing has started yet
  });

  it('starts the break and applies relief once the delay elapses, via tick', async () => {
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN, {
      ...DELAY_GATED_STUDY,
      breaks: { ...DELAY_GATED_STUDY.breaks, relief: 'full' },
    });
    passTime(30 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);

    passTime(60_000);
    await engine.tick();

    expect(engine.breakStatus().active).toBe(true);
    expect(engine.breakStatus().pendingGate).toBeNull();
    expect(engine.relieved).toBe(true);
    expect(enforcer.lastPlan?.capabilities.websiteAllowlist).toBe(false);
  });

  it('cancels a pending delay gate on endBreak, with no relief and no residue', async () => {
    const { engine, enforcer, passTime } = harness();
    await start(engine, 60 * MIN, DELAY_GATED_STUDY);
    passTime(30 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);

    const before = [...enforcer.calls];
    const status = await engine.endBreak();
    expect(status.pendingGate).toBeNull();
    expect(status.active).toBe(false);
    expect(enforcer.calls).toEqual(before);

    // The wait passing after cancellation starts nothing — it was cancelled,
    // not merely paused.
    passTime(120_000);
    await engine.tick();
    expect(engine.breakStatus().active).toBe(false);
  });

  it('arms a randomText gate and starts the break once confirmed', async () => {
    const { engine, passTime } = harness();
    await start(engine, 60 * MIN, TEXT_GATED_STUDY);
    passTime(30 * MIN);
    await engine.tick();

    const status = await engine.startBreak(5 * MIN);
    const challenge = status.pendingGate?.challenge;
    expect(challenge).toHaveLength(10);
    expect(engine.breakStatus().active).toBe(false);

    const confirmed = await engine.confirmBreakGate(challenge ?? undefined);
    expect(confirmed.active).toBe(true);
    expect(confirmed.plannedMs).toBe(5 * MIN);
  });

  it('refuses a wrong randomText answer without discarding the gate', async () => {
    const { engine, passTime } = harness();
    await start(engine, 60 * MIN, TEXT_GATED_STUDY);
    passTime(30 * MIN);
    await engine.tick();
    const status = await engine.startBreak(5 * MIN);

    await expect(engine.confirmBreakGate('definitely wrong')).rejects.toMatchObject({
      code: 'E_BREAK_GATE_WRONG_TEXT',
    });
    expect(engine.breakStatus().pendingGate?.challenge).toBe(
      status.pendingGate?.challenge,
    );

    const confirmed = await engine.confirmBreakGate(
      status.pendingGate?.challenge ?? undefined,
    );
    expect(confirmed.active).toBe(true);
  });

  it('never lets a randomText gate resolve on its own, however long the tick loop runs', async () => {
    // A pending gate does not pause the clock — only an active break does —
    // so this stays well short of the session's own duration; expiring the
    // session out from under the gate is a different behaviour, not this one.
    const { engine, passTime } = harness();
    await start(engine, 60 * MIN, TEXT_GATED_STUDY);
    passTime(30 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN);

    passTime(10 * MIN);
    await engine.tick();
    expect(engine.breakStatus().active).toBe(false);
    expect(engine.breakStatus().pendingGate).not.toBeNull();
  });

  it('a pending gate does not pause the clock — the session can still end while one waits', async () => {
    const { engine, passTime } = harness();
    await start(engine, 60 * MIN, TEXT_GATED_STUDY);
    passTime(30 * MIN);
    await engine.tick();
    await engine.startBreak(5 * MIN); // armed, never confirmed

    passTime(30 * MIN); // reaches the session's own 60-minute duration
    await engine.tick();
    expect(engine.machineState).toBe('idle');
  });

  it('refuses confirmBreakGate when there is no session at all', async () => {
    const { engine } = harness();
    await expect(engine.confirmBreakGate('anything')).rejects.toMatchObject({
      code: 'E_NO_SESSION',
    });
  });

  it('journals the armed gate and, separately, the eventual start', async () => {
    const { engine, store, passTime } = harness();
    await start(engine, 60 * MIN, TEXT_GATED_STUDY);
    passTime(30 * MIN);
    await engine.tick();
    const status = await engine.startBreak(5 * MIN);
    await engine.confirmBreakGate(status.pendingGate?.challenge ?? undefined);

    const events = store.readJournal().entries.map((e) => e.event);
    expect(events).toContain('break-gate-armed');
    expect(events).toContain('break-start');
  });

  it('exit test 5 — the break type and its gate are frozen with the rest of the policy', async () => {
    // The same frozen-snapshot mechanism §"exit test 5" already proved for
    // `relief` — `structuredClone` inside `freezePolicy` means a caller's own
    // reference cannot reach a running session's policy at all. Restated for
    // `spec`/`gate` specifically, since those are the fields 12b added.
    const { engine, passTime } = harness();
    const policy: Policy = {
      ...STUDY_POLICY,
      breaks: { ...STUDY_POLICY.breaks, gate: { kind: 'none' } },
    };
    await start(engine, 60 * MIN, policy);
    passTime(30 * MIN);
    await engine.tick();

    (policy.breaks as { gate: unknown }).gate = { kind: 'delay', delayMs: 999_999 };
    (policy.breaks as { spec: unknown }).spec = {
      kind: 'sessions',
      allowedUses: 99,
      useMs: 1,
    };

    // The frozen snapshot's original 'none' gate and 'accrual' spec still
    // govern — an immediate start, earned by the ratio, not a 99-use grant.
    const status = await engine.startBreak(5 * MIN);
    expect(status.pendingGate).toBeNull();
    expect(status.active).toBe(true);
  });
});

// ── the stop code ───────────────────────────────────────────────────────────

describe('a session needs a way out before it starts', () => {
  /*
   * The stop code is the ordinary door and the 48-hour reset is the other one.
   * Starting without a code makes the slow door the only door, and the slow door
   * is two days long. That is not "there is always a way out"; it is "there is
   * always a punishing way out".
   *
   * The rule predates phase 8.4 and the retirement made it sharper rather than
   * changing it. Before, the only-door case was a five-minute hold and a typed
   * reason every time you wanted to stop early — bad. Now it is 48 hours, so the
   * check earns its keep several hundred times over.
   */
  it('refuses to start when no stop code is set', async () => {
    const { engine } = harness({ stopCode: null });
    await expect(start(engine)).rejects.toMatchObject({ code: 'E_STOP_CODE_REQUIRED' });
    expect(engine.locked).toBe(false);
  });

  it('says what to do about it, not just that it refused', async () => {
    const { engine } = harness({ stopCode: null });
    await expect(start(engine)).rejects.toThrow(/Settings/);
    await expect(start(engine)).rejects.toThrow(/48-hour reset/);
  });

  it('enforces nothing when it refuses', async () => {
    const { engine, enforcer } = harness({ stopCode: null });
    await expect(start(engine)).rejects.toThrow();
    // A refusal that had already touched the machine would be worse than one
    // that started the session.
    expect(enforcer.applied).toBe(false);
  });

  it('starts once a code is set, without being asked twice', async () => {
    const { engine } = harness({ stopCode: null });
    await expect(start(engine)).rejects.toThrow();
    engine.setStopCode('7788', 'pin');
    const { sessionId } = await start(engine);
    expect(sessionId).toMatch(/[0-9a-f-]{36}/);
  });

  it('reuses the code that is already there across sessions', async () => {
    // Set once. The second session asks for nothing: the code is stored, and
    // `settings.setStopCode` is refused while locked precisely so it stays put.
    const { engine, passTime } = harness();
    await start(engine, 5 * MIN);
    await engine.endWithStopCode(HARNESS_CODE);
    passTime(1_000);
    expect(engine.state().stopCode.configured).toBe(true);
    await expect(start(engine, 5 * MIN)).resolves.toBeDefined();
    await engine.endWithStopCode(HARNESS_CODE);
  });
});

describe('the stop code', () => {
  function withCode(code = '4821') {
    const store = new SessionStore(dir, key);
    const wall = new FakeWallClock(1_700_000_000_000);
    const monotonic = new FakeMonotonicClock(0);
    const uptime = new FakeUptimeSource(3600);
    const enforcer = new RecordingEnforcer();
    const events: CoreEvent[] = [];
    const engine = new SessionEngine({
      store,
      enforcer,
      wallClock: wall,
      monotonic,
      uptime,
      onEvent: (e) => events.push(e),
    });
    engine.setStopCode(code, 'pin');
    const passTime = (ms: number): void => {
      monotonic.advance(ms);
      wall.advance(ms);
      uptime.advance(ms / 1000);
    };
    return { engine, enforcer, events, store, passTime, monotonic };
  }

  it('ends the session, and says so in the history', async () => {
    const { engine, enforcer, events } = withCode();
    await start(engine, 60 * MIN);
    await engine.endWithStopCode('4821');

    expect(engine.machineState).toBe('idle');
    expect(enforcer.applied).toBe(false);
    const ended = events.find((e) => e.type === 'session-ended');
    // Not `emergency-unlocked`: the two doors are worth telling apart when you
    // look back at a month of them.
    expect(ended?.type === 'session-ended' && ended.record.outcome).toBe('stopped');
  });

  it('leaves the session exactly as it was when the code is wrong', async () => {
    const { engine, enforcer } = withCode();
    await start(engine, 60 * MIN);
    await expect(engine.endWithStopCode('0000')).rejects.toMatchObject({
      code: 'E_WRONG_STOP_CODE',
    });
    expect(engine.locked).toBe(true);
    expect(enforcer.applied).toBe(true);
    expect(engine.machineState).toBe('locked');
  });

  it('works while a reset countdown is running', async () => {
    /*
     * Someone who started the two-day wait and then remembered their code should
     * not have to cancel out of one door to use the other.
     *
     * This used to need `beginUnlock()` and a machine in `unlocking`, and the
     * test was really asking whether the emergency unlock's state had made the
     * stop code illegal. A countdown is not a state the machine enters at all
     * now, so the question becomes whether the *read model* carrying one changes
     * anything — and it cannot, which is the point of handing the engine a
     * getter. Asserted rather than assumed, because "cannot" is a claim about
     * code that will be edited later.
     */
    const store = new SessionStore(dir, key);
    const engine = new SessionEngine({
      store,
      enforcer: new RecordingEnforcer(),
      wallClock: new FakeWallClock(1_700_000_000_000),
      monotonic: new FakeMonotonicClock(0),
      uptime: new FakeUptimeSource(3600),
      resetStatus: () => ({
        kind: 'running',
        progress: {
          startedWall: 1_700_000_000_000,
          creditedMs: 3_600_000,
          remainingMs: 169_200_000,
          durationMs: 172_800_000,
          fraction: 3_600_000 / 172_800_000,
          complete: false,
          offlineCreditedMs: 0,
          offlineRemainingMs: 86_400_000,
        },
      }),
      onEvent: () => undefined,
    });
    engine.setStopCode('4821', 'pin');
    await start(engine, 60 * MIN);

    expect(engine.state().reset.kind).toBe('running');
    await engine.endWithStopCode('4821');
    expect(engine.machineState).toBe('idle');
    // And the countdown is still running, because ending a session is not what
    // cancels one — only the user is, through `reset.cancel`.
    expect(engine.state().reset.kind).toBe('running');
  });

  it('refuses when no session is running', async () => {
    const { engine } = withCode();
    await expect(engine.endWithStopCode('4821')).rejects.toMatchObject({
      code: 'E_NO_SESSION',
    });
  });

  it('leaves the other door working when the code is gone', async () => {
    /*
     * A session running with no stop code is still reachable, just not by
     * starting one: the code lives in `settings.json`, the session in its own
     * file, and a settings file that is missing or tampered reads as *no code*
     * (fail closed toward the harder answer). A service restarted into that
     * state resumes the session with the ordinary door gone.
     *
     * R1 is what this is about: when that happens the other exit must be exactly
     * where it was. Reached here the way the product reaches it — a session
     * started normally, then resumed by an engine with no stored code.
     *
     * The old version of this test walked the emergency unlock's staircase from
     * here, and it is worth saying what changed: back then the exit that had to
     * survive this took a reason, a typed phrase, a held button and sometimes a
     * password. Every one of those was something this situation could take away
     * too — the same damaged settings file held the password hash. What survives
     * now takes nothing, so there is nothing left for the damage to reach.
     */
    const first = harness();
    await start(first.engine, 60 * MIN);
    const { engine, enforcer } = harnessOn(first.store, undefined, { stopCode: null });
    await engine.initialise();
    expect(engine.locked).toBe(true);
    expect(engine.state().stopCode.configured).toBe(false);

    await expect(engine.endWithStopCode('4821')).rejects.toMatchObject({
      code: 'E_NO_STOP_CODE',
    });

    // Design rule R1: the other door is still exactly where it was.
    expect(await engine.endForMasterReset()).toBe(true);
    expect(engine.machineState).toBe('idle');
    expect(enforcer.applied).toBe(false);
  });

  it('rate limits guesses on the monotonic clock', async () => {
    const { engine, monotonic } = withCode();
    await start(engine, 60 * MIN);
    for (let i = 0; i < 3; i++) {
      await expect(engine.endWithStopCode('0000')).rejects.toThrow();
    }
    await expect(engine.endWithStopCode('4821')).rejects.toMatchObject({
      code: 'E_STOP_CODE_LOCKED_OUT',
    });
    monotonic.advance(5_000);
    await engine.endWithStopCode('4821');
    expect(engine.machineState).toBe('idle');
  });

  it('publishes whether a code exists, and never the code', () => {
    const { engine } = withCode();
    const state = engine.state();
    expect(state.stopCode).toEqual({
      configured: true,
      kind: 'pin',
      setAtWallClock: 1_700_000_000_000,
      failedAttempts: 0,
      lockoutRemainingMs: 0,
    });
    expect(JSON.stringify(state)).not.toContain('4821');
  });

  it('hands a changed code to whoever is storing it', () => {
    const saved: (string | null)[] = [];
    const engine = new SessionEngine({
      store: new SessionStore(dir, key),
      enforcer: new NoopEnforcer(),
      monotonic: new FakeMonotonicClock(0),
      wallClock: new FakeWallClock(),
      onStopCodeChanged: (stored) => saved.push(stored?.kind ?? null),
    });
    engine.setStopCode('4821', 'pin');
    engine.clearStopCode('4821');
    expect(saved).toEqual(['pin', null]);
  });
});

describe('lock types (parity plan phase 10)', () => {
  const withLock = (lock: Policy['lock']): Policy => ({ ...STUDY_POLICY, lock });

  it('password: unchanged from today — the code ends the session outright', async () => {
    const { engine } = harness();
    await start(engine, 25 * MIN, withLock({ kind: 'password' }));
    const result = await engine.endWithStopCode(HARNESS_CODE);
    expect(result).toEqual({ kind: 'ended' });
    expect(engine.machineState).toBe('idle');
  });

  it('timer: refuses even the correct code, and leaves the session running', async () => {
    const { engine } = harness();
    await start(engine, 25 * MIN, withLock({ kind: 'timer' }));
    await expect(engine.endWithStopCode(HARNESS_CODE)).rejects.toMatchObject({
      code: 'E_LOCK_REFUSED',
    });
    expect(engine.locked).toBe(true);
  });

  it('timer: the 48-hour reset is untouched — R1 still holds', async () => {
    // The point of the whole design: a lock type governs the everyday door
    // only. It must never be able to reach the guaranteed one.
    const { engine } = harness();
    await start(engine, 25 * MIN, withLock({ kind: 'timer' }));
    expect(await engine.endForMasterReset()).toBe(true);
    expect(engine.machineState).toBe('idle');
  });

  it('timer: still ends on its own when the timer runs out', async () => {
    const { engine, passTime } = harness();
    await start(engine, 5 * MIN, withLock({ kind: 'timer' }));
    passTime(5 * MIN);
    await engine.tick();
    expect(engine.machineState).toBe('idle');
  });

  describe('timeRange', () => {
    // Wall clock starts at 1_700_000_000_000 = 2023-11-14T22:13:20Z. Read in
    // local time by `lock.ts`, so the exact window depends on the machine
    // running the test — the fixture below is built from `wall.now()`'s own
    // local reading instead of a hard-coded hour, so it is not.
    it('refuses the code outside the permitted window', async () => {
      const { engine, wall } = harness();
      const closedWindow: Policy['lock'] = {
        kind: 'timeRange',
        // A day of the week the fixture's start time is not, so the window
        // can never be open regardless of what hour it is.
        daysOfWeek: [(new Date(wall.now()).getDay() + 3) % 7],
        startMinuteOfDay: 0,
        endMinuteOfDay: 1,
      };
      await start(engine, 25 * MIN, withLock(closedWindow));
      await expect(engine.endWithStopCode(HARNESS_CODE)).rejects.toMatchObject({
        code: 'E_LOCK_REFUSED',
      });
      expect(engine.locked).toBe(true);
    });

    it('permits the code inside the window', async () => {
      const { engine, wall } = harness();
      const now = new Date(wall.now());
      const minuteOfDay = now.getHours() * 60 + now.getMinutes();
      const openWindow: Policy['lock'] = {
        kind: 'timeRange',
        daysOfWeek: [now.getDay()],
        startMinuteOfDay: minuteOfDay,
        endMinuteOfDay: (minuteOfDay + 5) % 1440,
      };
      await start(engine, 25 * MIN, withLock(openWindow));
      const result = await engine.endWithStopCode(HARNESS_CODE);
      expect(result).toEqual({ kind: 'ended' });
    });
  });

  describe('delay', () => {
    it('arms on a correct code without ending the session', async () => {
      const { engine } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 10 * MIN }));
      const result = await engine.endWithStopCode(HARNESS_CODE);
      expect(result).toEqual({ kind: 'armed', remainingMs: 10 * MIN });
      expect(engine.locked).toBe(true);
      expect(engine.machineState).toBe('locked');
    });

    it('still refuses a wrong code while armed', async () => {
      const { engine } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 10 * MIN }));
      await engine.endWithStopCode(HARNESS_CODE);
      await expect(engine.endWithStopCode('0000')).rejects.toMatchObject({
        code: 'E_WRONG_STOP_CODE',
      });
      expect(engine.locked).toBe(true);
    });

    it('ends on its own once the delay elapses — no second submission needed', async () => {
      const { engine, passTime } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 10 * MIN }));
      await engine.endWithStopCode(HARNESS_CODE);
      expect(engine.locked).toBe(true);

      passTime(10 * MIN);
      await engine.tick();
      expect(engine.machineState).toBe('idle');
    });

    it('does not end early — the wait is the mechanism', async () => {
      const { engine, passTime } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 10 * MIN }));
      await engine.endWithStopCode(HARNESS_CODE);

      passTime(9 * MIN + 59_000);
      await engine.tick();
      expect(engine.locked).toBe(true);
    });

    it('reports the remaining time through state()', async () => {
      const { engine, passTime } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 10 * MIN }));
      await engine.endWithStopCode(HARNESS_CODE);
      passTime(4 * MIN);
      await engine.tick(); // remainingMs only moves on a tick — see tick()'s own comment
      expect(engine.state().pendingStop).toEqual({ remainingMs: 6 * MIN });
    });

    it('reports null pendingStop for every other lock type', async () => {
      const { engine } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'password' }));
      expect(engine.state().pendingStop).toBeNull();
    });

    it('survives a SIGKILL of the service with its state intact — exit test 2', async () => {
      const { engine, store, passTime } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 10 * MIN }));
      await engine.endWithStopCode(HARNESS_CODE);
      passTime(4 * MIN);
      await engine.tick();
      // Forces the write `tick()`'s own 30-tick batching would otherwise defer —
      // the same real daemon would call `persistNow()` far more often than a
      // single test tick can simulate. Without it, this test would be
      // asserting against whatever the *previous* persist wrote, which is
      // exactly the "up to thirty seconds lost to a crash" tradeoff the anchor
      // already accepts, not a reason to weaken this assertion.
      engine.persistNow();
      expect(engine.state().pendingStop).toEqual({ remainingMs: 6 * MIN });

      // A fresh engine over the same store, as a restart after a crash would be.
      // Its own monotonic clock starts at 0 — `process.hrtime` does not
      // survive a real restart either, which is the entire reason
      // `pendingStop` is a remaining duration rather than a stored instant.
      const revived = harnessOn(store);
      await revived.engine.initialise();
      revived.passTime(6 * MIN);
      await revived.engine.tick();
      expect(revived.engine.machineState).toBe('idle');
    });

    it('clears pendingStop once the session actually ends', async () => {
      const { engine, passTime } = harness();
      await start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 10 * MIN }));
      await engine.endWithStopCode(HARNESS_CODE);
      passTime(10 * MIN);
      await engine.tick();
      expect(engine.state().pendingStop).toBeNull();
    });
  });

  describe('schedule', () => {
    it('refuses the code during the protected block', async () => {
      const { engine, wall } = harness();
      const now = new Date(wall.now());
      const minuteOfDay = now.getHours() * 60 + now.getMinutes();
      const activeBlock: Policy['lock'] = {
        kind: 'schedule',
        daysOfWeek: [now.getDay()],
        startMinuteOfDay: minuteOfDay,
        endMinuteOfDay: (minuteOfDay + 30) % 1440,
        leadMs: 24 * 60 * 60_000,
      };
      await start(engine, 25 * MIN, withLock(activeBlock));
      await expect(engine.endWithStopCode(HARNESS_CODE)).rejects.toMatchObject({
        code: 'E_LOCK_REFUSED',
      });
    });

    it('permits the code well outside the block and its lead-in', async () => {
      const { engine, wall } = harness();
      const farAwayBlock: Policy['lock'] = {
        kind: 'schedule',
        daysOfWeek: [(new Date(wall.now()).getDay() + 3) % 7],
        startMinuteOfDay: 0,
        endMinuteOfDay: 1,
        leadMs: 24 * 60 * 60_000,
      };
      await start(engine, 25 * MIN, withLock(farAwayBlock));
      const result = await engine.endWithStopCode(HARNESS_CODE);
      expect(result).toEqual({ kind: 'ended' });
    });
  });

  it('rejects an invalid lock spec before the session can start', async () => {
    const { engine } = harness();
    await expect(
      start(engine, 25 * MIN, withLock({ kind: 'delay', delayMs: 1 })),
    ).rejects.toMatchObject({ code: 'E_INVALID_POLICY' });
  });

  it('a refused attempt does not cost the stop-code guard’s rate limit', async () => {
    // Regression for the ordering `endWithStopCode` documents: the lock gate
    // is checked before the guard ever sees the attempt, correct code or not.
    const { engine } = harness();
    await start(engine, 25 * MIN, withLock({ kind: 'timer' }));
    for (let i = 0; i < 3; i++) {
      await expect(engine.endWithStopCode('0000')).rejects.toMatchObject({
        code: 'E_LOCK_REFUSED',
      });
    }
    expect(engine.state().stopCode.failedAttempts).toBe(0);
  });
});
