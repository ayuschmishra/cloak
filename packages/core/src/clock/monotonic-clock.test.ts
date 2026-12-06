import { describe, expect, it } from 'vitest';
import {
  ElapsedTracker,
  FakeMonotonicClock,
  FakeUptimeSource,
  progressFor,
  systemMonotonicClock,
} from './monotonic-clock.js';
import { FakeWallClock } from './wall-clock.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

function harness(startElapsed = 0) {
  const mono = new FakeMonotonicClock(1_000);
  const wall = new FakeWallClock(1_700_000_000_000);
  const uptime = new FakeUptimeSource(3600);
  const tracker = new ElapsedTracker(mono, wall, uptime, startElapsed);
  /** Time passing normally: all three sources advance together. */
  const passTime = (ms: number): void => {
    mono.advance(ms);
    wall.advance(ms);
    uptime.advance(ms / 1000);
  };
  return { mono, wall, uptime, tracker, passTime };
}

describe('systemMonotonicClock', () => {
  it('never goes backwards', () => {
    const a = systemMonotonicClock.nowMs();
    const b = systemMonotonicClock.nowMs();
    expect(b).toBeGreaterThanOrEqual(a);
  });
});

describe('FakeMonotonicClock', () => {
  it('refuses to go backwards, because a real one cannot', () => {
    expect(() => new FakeMonotonicClock().advance(-1)).toThrow();
  });
});

describe('elapsed time while running', () => {
  it('accumulates from the monotonic counter', () => {
    const { tracker, passTime } = harness();
    passTime(30 * MIN);
    expect(tracker.tick()).toBe(30 * MIN);
    passTime(15 * MIN);
    expect(tracker.tick()).toBe(45 * MIN);
  });

  it('records no anomaly when the clocks agree', () => {
    const { tracker, passTime } = harness();
    for (let i = 0; i < 10; i++) {
      passTime(MIN);
      tracker.tick();
    }
    expect(tracker.anomalyCount).toBe(0);
  });
});

describe('clock tampering while the session runs', () => {
  it('setting the clock forward six hours does not shorten the session', () => {
    // Blueprint §15. The user opens date & time settings mid-session and jumps
    // the clock past the end time. Elapsed must not move.
    const { tracker, wall, mono, uptime } = harness();
    mono.advance(MIN);
    wall.advance(MIN);
    uptime.advance(60);
    tracker.tick();
    expect(tracker.elapsedMs).toBe(MIN);

    wall.advance(6 * HOUR); // the tamper — only the wall clock moves
    tracker.tick();

    expect(tracker.elapsedMs).toBe(MIN);
    expect(tracker.anomalyCount).toBe(1);
    expect(tracker.anomalies[0]?.kind).toBe('wall-clock-jumped-forward');
  });

  it('setting the clock backward does not extend it either', () => {
    const { tracker, wall, mono, uptime } = harness();
    mono.advance(10 * MIN);
    wall.advance(10 * MIN);
    uptime.advance(600);
    tracker.tick();

    wall.jumpTo(1_700_000_000_000 - 6 * HOUR);
    tracker.tick();

    expect(tracker.elapsedMs).toBe(10 * MIN);
    expect(tracker.anomalies.at(-1)?.kind).toBe('wall-clock-moved-backward');
  });

  it('tolerates ordinary NTP drift without crying tamper', () => {
    const { tracker, wall, mono, uptime } = harness();
    mono.advance(MIN);
    uptime.advance(60);
    wall.advance(MIN + 2_000); // 2s correction, well inside tolerance
    tracker.tick();
    expect(tracker.anomalyCount).toBe(0);
  });
});

describe('resuming after the service stopped', () => {
  it('credits a genuine gap that both witnesses agree on', () => {
    const { tracker, passTime, wall, uptime } = harness();
    passTime(10 * MIN);
    tracker.tick();
    const anchor = tracker.anchor();

    // Service down for 20 minutes; the machine stayed up.
    wall.advance(20 * MIN);
    uptime.advance(20 * 60);

    const resumed = ElapsedTracker.resume(
      anchor,
      new FakeMonotonicClock(0),
      wall,
      uptime,
    );
    expect(resumed.elapsedMs).toBe(30 * MIN);
    expect(resumed.anomalyCount).toBe(0);
  });

  it('caps the credit at the uptime gap when the wall clock is wound forward', () => {
    // The attack: stop the service, set the clock four hours ahead, restart, and
    // hope the session is credited as finished. Uptime did not move, so it isn't.
    const { tracker, passTime, wall, uptime } = harness();
    passTime(10 * MIN);
    tracker.tick();
    const anchor = tracker.anchor();

    wall.advance(4 * HOUR);
    uptime.advance(60); // only a minute really passed

    const resumed = ElapsedTracker.resume(
      anchor,
      new FakeMonotonicClock(0),
      wall,
      uptime,
    );
    expect(resumed.elapsedMs).toBe(10 * MIN + MIN);
    expect(resumed.anomalies[0]?.kind).toBe('wall-clock-jumped-forward');
  });

  it('credits nothing when the clock was wound backward', () => {
    const { tracker, passTime, wall, uptime } = harness();
    passTime(10 * MIN);
    tracker.tick();
    const anchor = tracker.anchor();

    wall.advance(-2 * HOUR);
    uptime.advance(300);

    const resumed = ElapsedTracker.resume(
      anchor,
      new FakeMonotonicClock(0),
      wall,
      uptime,
    );
    expect(resumed.elapsedMs).toBe(10 * MIN);
    expect(resumed.anomalies[0]?.kind).toBe('wall-clock-moved-backward');
  });

  it('credits nothing across a reboot, so restarting is not an escape', () => {
    // Uptime restarts at zero, so it can no longer bound the gap, and the wall
    // clock alone is not a witness Cloak trusts. Fail-closed: the session resumes
    // with the time it had.
    const { tracker, passTime, wall, uptime } = harness();
    passTime(10 * MIN);
    tracker.tick();
    const anchor = tracker.anchor();

    wall.advance(3 * HOUR);
    uptime.reboot();
    uptime.advance(120);

    const resumed = ElapsedTracker.resume(
      anchor,
      new FakeMonotonicClock(0),
      wall,
      uptime,
    );
    expect(resumed.elapsedMs).toBe(10 * MIN);
    expect(resumed.anomalies[0]?.kind).toBe('offline-gap-unverifiable');
  });

  it('handles a long sleep as ordinary elapsed time', () => {
    // A three-hour hibernate is not tampering: both witnesses move together.
    const { tracker, passTime, wall, uptime } = harness();
    passTime(5 * MIN);
    tracker.tick();
    const anchor = tracker.anchor();

    wall.advance(3 * HOUR);
    uptime.advance(3 * 3600);

    const resumed = ElapsedTracker.resume(
      anchor,
      new FakeMonotonicClock(0),
      wall,
      uptime,
    );
    expect(resumed.elapsedMs).toBe(5 * MIN + 3 * HOUR);
    expect(resumed.anomalyCount).toBe(0);
  });

  it('round-trips through an anchor without losing time', () => {
    const { tracker, passTime, wall, uptime } = harness();
    passTime(7 * MIN);
    tracker.tick();
    let anchor = tracker.anchor();

    for (let i = 0; i < 5; i++) {
      const t = ElapsedTracker.resume(anchor, new FakeMonotonicClock(0), wall, uptime);
      anchor = t.anchor();
    }
    expect(anchor.elapsedMs).toBe(7 * MIN);
  });
});

describe('elapsed time only ever increases', () => {
  it('survives an adversarial sequence of clock changes', () => {
    const { tracker, mono, wall, uptime } = harness();
    let last = 0;
    const moves = [
      () => wall.advance(-HOUR),
      () => wall.advance(5 * HOUR),
      () => wall.jumpTo(0),
      () => wall.jumpTo(2_000_000_000_000),
      () => mono.advance(MIN),
      () => uptime.advance(60),
      () => wall.advance(-1),
    ];
    const ITERATIONS = 50;
    const MONOTONIC_MOVE_INDEX = 4;
    let realMinutesElapsed = 0;
    for (let i = 0; i < ITERATIONS; i++) {
      if (i % moves.length === MONOTONIC_MOVE_INDEX) realMinutesElapsed++;
      moves[i % moves.length]!();
      tracker.tick();
      expect(tracker.elapsedMs).toBeGreaterThanOrEqual(last);
      last = tracker.elapsedMs;
    }
    // Only the monotonic advances counted; every wall-clock stunt was ignored.
    expect(tracker.elapsedMs).toBe(realMinutesElapsed * MIN);
    expect(tracker.anomalyCount).toBeGreaterThan(0);
  });
});

describe('progressFor', () => {
  it('reports remaining time and completion fraction', () => {
    expect(progressFor(15 * MIN, HOUR)).toEqual({
      elapsedMs: 15 * MIN,
      remainingMs: 45 * MIN,
      durationMs: HOUR,
      fraction: 0.25,
      expired: false,
    });
  });

  it('clamps rather than reporting negative time remaining', () => {
    const p = progressFor(2 * HOUR, HOUR);
    expect(p.remainingMs).toBe(0);
    expect(p.fraction).toBe(1);
    expect(p.expired).toBe(true);
  });

  it('treats a zero-length session as already finished', () => {
    expect(progressFor(0, 0).expired).toBe(true);
  });
});
