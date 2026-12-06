import { describe, expect, it } from 'vitest';
import { systemBootIdSource } from '../clock/boot-id.js';
import { FakeMonotonicClock, FakeUptimeSource } from '../clock/monotonic-clock.js';
import { FakeWallClock } from '../clock/wall-clock.js';
import { FakeFileStore } from '../enforce/ports.js';
import { computeSeal, isSealedShape } from '../store/seal.js';
import {
  MasterReset,
  OFFLINE_CAP_MS,
  REANCHOR_INTERVAL_MS,
  RESET_DURATION_MS,
  defaultResetPath,
  type CreditGrant,
  type ResetProgress,
} from './master-reset.js';

const WALL = Date.UTC(2026, 8, 17, 9, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const PATH = 'C:\\ProgramData\\Cloak\\reset.json';

/**
 * A machine the test drives by hand.
 *
 * The boot identity is *derived* here, exactly as it is in production
 * (`systemBootIdSource(wall, uptime)`), rather than being set by the test. That
 * is the point: moving the wall clock moves the derived identity as a side
 * effect, which is the attack the crediting rules have to survive. A fake that
 * let the test choose the identity independently would test nothing.
 *
 * Whether the *service* was running over a stretch of time is expressed by which
 * method the test calls afterwards — `tick()` for running, `restart()` for not.
 */
function machine(startUptimeSeconds = 3600) {
  const wall = new FakeWallClock(WALL);
  const mono = new FakeMonotonicClock(0);
  const uptime = new FakeUptimeSource(startUptimeSeconds);
  const boot = systemBootIdSource(wall, uptime);
  const files = new FakeFileStore();
  const key = Buffer.alloc(32, 7);
  const grants: CreditGrant[] = [];

  const build = (durationMs?: number, offlineCapMs?: number): MasterReset =>
    new MasterReset({
      files,
      path: PATH,
      key,
      monotonic: mono,
      wall,
      uptime,
      boot,
      durationMs,
      offlineCapMs,
      onGrant: (g) => grants.push(g),
    });

  let current = build();
  let duration: number | undefined;
  let cap: number | undefined;

  return {
    files,
    key,
    grants,
    wall,
    get reset(): MasterReset {
      return current;
    },
    /** The identity this machine would derive right now. */
    bootId(): string {
      return boot.bootId();
    },
    /** Uses a shorter countdown, so a test does not have to tick for 48 hours. */
    sized(durationMs: number, offlineCapMs?: number): MasterReset {
      duration = durationMs;
      cap = offlineCapMs;
      current = build(durationMs, offlineCapMs);
      return current;
    },
    /** Time passes with the machine switched on. */
    upFor(ms: number): void {
      wall.advance(ms);
      mono.advance(ms);
      uptime.advance(ms / 1000);
    },
    /**
     * The machine is switched off for `offMs`, boots, and has been up for
     * `bootedForMs` by the time the service starts.
     *
     * `bootedForMs` is not decoration. Uptime is what proves a reboot happened,
     * and it proves it by *decreasing* — so a fake that always came back at
     * exactly zero would make the second reboot in a row indistinguishable from
     * a stuck clock, which is not how a real machine behaves.
     */
    rebootAfter(offMs: number, bootedForMs = 0): void {
      wall.advance(offMs + bootedForMs);
      mono.advance(offMs + bootedForMs);
      uptime.reboot();
      uptime.advance(bootedForMs / 1000);
    },
    /** Someone sets the system clock. The machine never goes down. */
    moveClockBy(ms: number): void {
      wall.advance(ms);
    },
    /** A fresh service process: reads the file and credits the gap. */
    restart(): MasterReset {
      current = build(duration, cap);
      current.load();
      return current;
    },
  };
}

/** The progress of a status that had better be running. */
function running(m: MasterReset): ResetProgress {
  const status = m.status();
  if (status.kind === 'not-started') {
    throw new Error(`expected a running countdown, got not-started: ${status.reason}`);
  }
  return status.progress;
}

describe('defaultResetPath', () => {
  it('puts the countdown beside the session state, never inside it', () => {
    // A corrupt session store is the situation the reset exists for, so it must
    // not be able to take the reset down with it.
    expect(defaultResetPath('C:\\ProgramData\\Cloak')).toBe(
      'C:\\ProgramData\\Cloak\\reset.json',
    );
    expect(defaultResetPath('C:\\ProgramData\\Cloak')).not.toContain('state');
  });
});

describe('starting and stopping', () => {
  it('reads as not started before anything happens', () => {
    const m = machine();
    const status = m.reset.status();
    expect(status.kind).toBe('not-started');
    if (status.kind === 'not-started') expect(status.reason).toMatch(/no reset/i);
  });

  it('starts with the full 48 hours to go', () => {
    const m = machine();
    const progress = m.reset.start();
    expect(progress.durationMs).toBe(RESET_DURATION_MS);
    expect(progress.remainingMs).toBe(RESET_DURATION_MS);
    expect(progress.creditedMs).toBe(0);
    expect(progress.fraction).toBe(0);
    expect(progress.complete).toBe(false);
    expect(progress.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
  });

  it('writes a sealed anchor when it starts', () => {
    const m = machine();
    m.reset.start();
    const raw = m.files.read(PATH);
    expect(raw).not.toBeNull();
    expect(isSealedShape(JSON.parse(raw ?? ''))).toBe(true);
  });

  // R9: no code path may delay the exit. A second `start` — a double-clicked
  // button, a retried RPC — must not throw away 47 hours of waiting.
  it('starting twice does not restart the countdown', () => {
    const m = machine();
    m.reset.start();
    m.upFor(47 * HOUR);
    m.reset.tick();

    const again = m.reset.start();
    expect(again.creditedMs).toBe(47 * HOUR);
  });

  it('cancel returns to zero and removes the file', () => {
    const m = machine();
    m.reset.start();
    m.upFor(HOUR);
    m.reset.tick();

    m.reset.cancel();
    expect(m.reset.status().kind).toBe('not-started');
    expect(m.files.exists(PATH)).toBe(false);
  });

  it('a cancelled countdown starts over at zero, offline budget included', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(2 * HOUR);
    m.restart();
    expect(running(m.reset).offlineCreditedMs).toBe(2 * HOUR);

    m.reset.cancel();
    const fresh = m.reset.start();
    expect(fresh.creditedMs).toBe(0);
    expect(fresh.offlineCreditedMs).toBe(0);
    expect(fresh.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
  });
});

describe('while the service is running', () => {
  it('credits what the monotonic counter measured', () => {
    const m = machine();
    m.reset.start();
    m.upFor(90 * MINUTE);

    expect(running(m.reset).creditedMs).toBe(0); // status alone credits nothing
    m.reset.tick();
    expect(running(m.reset).creditedMs).toBe(90 * MINUTE);
    expect(running(m.reset).remainingMs).toBe(RESET_DURATION_MS - 90 * MINUTE);
  });

  // Winding the clock forward is the obvious attack: finish 48 hours in a minute.
  it('a forward clock jump credits nothing', () => {
    const m = machine();
    m.reset.start();
    m.moveClockBy(47 * HOUR);
    m.reset.tick();

    expect(running(m.reset).creditedMs).toBe(0);
    expect(running(m.reset).offlineCreditedMs).toBe(0);
  });

  it('logs a forward jump with what was claimed and what was granted', () => {
    const m = machine();
    m.reset.start();
    m.moveClockBy(24 * HOUR);
    m.reset.tick();

    const grant = m.grants.at(-1);
    expect(grant?.kind).toBe('live');
    expect(grant?.claimedMs).toBe(24 * HOUR);
    expect(grant?.grantedMs).toBe(0);
    expect(grant?.offlineGrantedMs).toBe(0);
    expect(grant?.note).toMatch(/jumped forward/);
  });

  // The other direction, and the one a `min(wall, monotonic)` rule would have
  // got wrong. A script moving the clock back a second every second must not be
  // able to hold the countdown at zero — that would be an R9 violation, a code
  // path that delays the exit indefinitely.
  it('winding the clock backward cannot stall the countdown', () => {
    const m = machine();
    m.reset.start();

    for (let i = 0; i < 60; i++) {
      m.upFor(SECOND);
      m.moveClockBy(-10 * SECOND); // net: the wall clock runs backwards
      m.reset.tick();
    }

    expect(running(m.reset).creditedMs).toBe(60 * SECOND);
    expect(m.grants.every((g) => g.kind === 'live')).toBe(true);
    expect(m.grants.at(-1)?.note).toMatch(/moved backward/);
  });

  it('does not log every tick when the clocks agree', () => {
    const m = machine();
    m.reset.start();
    for (let i = 0; i < 100; i++) {
      m.upFor(SECOND);
      m.reset.tick();
    }
    expect(m.grants).toHaveLength(0);
  });
});

describe('a gap with the machine up', () => {
  it('credits a service restart from uptime', () => {
    const m = machine();
    m.reset.start();
    m.upFor(3 * HOUR); // the service was not running for these three hours
    m.restart();

    expect(running(m.reset).creditedMs).toBe(3 * HOUR);
  });

  // Uptime proves the machine was up throughout, so this is not offline time and
  // must not be charged to the 24-hour budget. Charging it would make the budget
  // run out during ordinary use and strand the user.
  it('a service restart draws nothing from the offline budget', () => {
    const m = machine();
    m.reset.start();
    m.upFor(6 * HOUR);
    m.restart();

    const progress = running(m.reset);
    expect(progress.offlineCreditedMs).toBe(0);
    expect(progress.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
    expect(m.grants.at(-1)?.kind).toBe('service-restart');
  });

  // The re-anchoring bug: if ticking moved the total forward but left the
  // witnesses behind, this would credit twenty hours instead of ten.
  it('does not credit the same hours twice after a long run', () => {
    const m = machine();
    m.reset.start();
    for (let i = 0; i < 10; i++) {
      m.upFor(HOUR);
      m.reset.tick();
    }
    expect(running(m.reset).creditedMs).toBe(10 * HOUR);

    m.restart();
    expect(running(m.reset).creditedMs).toBe(10 * HOUR);
  });

  it('credits at most the uptime gap, whatever the wall clock claims', () => {
    const m = machine();
    m.reset.start();
    m.upFor(10 * MINUTE);
    m.moveClockBy(30 * HOUR); // the clock says 30 hours; uptime says ten minutes
    m.restart();

    const progress = running(m.reset);
    expect(progress.creditedMs).toBe(10 * MINUTE);
    expect(progress.offlineCreditedMs).toBe(0);
  });

  // The owner's ruling, as an enforced invariant: a changed boot identity with no
  // decrease in uptime is clock drift, and never grants offline credit.
  it('a moved clock is logged as drift and draws nothing from the budget', () => {
    const m = machine();
    m.reset.start();
    m.upFor(MINUTE);
    m.moveClockBy(12 * HOUR); // enough to move the derived boot identity
    m.restart();

    const grant = m.grants.at(-1);
    expect(grant?.kind).toBe('clock-drift');
    expect(grant?.claimedMs).toBeGreaterThan(11 * HOUR);
    expect(grant?.grantedMs).toBe(MINUTE);
    expect(grant?.offlineGrantedMs).toBe(0);
    expect(grant?.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
  });

  it('credits nothing for a backward clock move across a restart', () => {
    const m = machine();
    m.reset.start();
    m.upFor(HOUR);
    m.reset.tick();
    m.moveClockBy(-5 * HOUR);
    m.restart();

    expect(running(m.reset).creditedMs).toBe(HOUR);
  });
});

describe('a gap across a reboot', () => {
  // The opposite of `ElapsedTracker`, deliberately. A session must not be
  // shortened by rebooting; the *exit* must not be lengthened by it, or a machine
  // switched off every night never finishes its 48 hours.
  it('credits time the machine was switched off', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(8 * HOUR);
    m.restart();

    const progress = running(m.reset);
    expect(progress.creditedMs).toBe(8 * HOUR);
    expect(progress.offlineCreditedMs).toBe(8 * HOUR);
    expect(progress.offlineRemainingMs).toBe(OFFLINE_CAP_MS - 8 * HOUR);
  });

  it('splits the gap into what uptime proves and what it does not', () => {
    const m = machine();
    m.reset.start();
    // Off for two hours, then up for half an hour before the service started.
    m.rebootAfter(2 * HOUR, 30 * MINUTE);
    m.restart();

    const progress = running(m.reset);
    expect(progress.creditedMs).toBe(2 * HOUR + 30 * MINUTE);
    // Only the two hours it could not witness come out of the budget.
    expect(progress.offlineCreditedMs).toBe(2 * HOUR);
    expect(m.grants.at(-1)?.note).toMatch(/verified by uptime/);
  });

  it('logs the claim, the grant and the remaining budget', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(3 * HOUR);
    m.restart();

    const grant = m.grants.at(-1);
    expect(grant?.kind).toBe('reboot');
    expect(grant?.claimedMs).toBe(3 * HOUR);
    expect(grant?.grantedMs).toBe(3 * HOUR);
    expect(grant?.offlineGrantedMs).toBe(3 * HOUR);
    expect(grant?.offlineRemainingMs).toBe(OFFLINE_CAP_MS - 3 * HOUR);
  });

  it('credits nothing when the clock came back earlier than it left', () => {
    const m = machine();
    m.reset.start();
    m.upFor(HOUR);
    m.reset.tick();
    m.wall.jumpTo(WALL - 10 * HOUR); // the CMOS battery died, say
    m.rebootAfter(0);
    m.restart();

    expect(running(m.reset).creditedMs).toBe(HOUR);
    expect(running(m.reset).offlineCreditedMs).toBe(0);
  });

  // A machine that has only been up half a minute derives the same identity
  // before and after a reboot, because the estimated boot instant lands in the
  // same one-minute bucket. Uptime is the authority, so it is still a reboot —
  // this is the row of the truth table that says the identity cannot be the
  // detector.
  it('is recognised even when the derived identity did not change', () => {
    const m = machine(30);
    m.reset.start();
    const before = m.bootId();

    m.upFor(SECOND);
    m.reset.tick();
    m.rebootAfter(0);

    expect(m.bootId()).toBe(before); // the premise of the test
    m.restart();
    expect(m.grants.at(-1)?.kind).toBe('reboot');
  });
});

describe('the cumulative offline cap', () => {
  // The defect this whole design exists to close. A per-shutdown cap is not a
  // cap: wind the clock forward, reboot, wind it again, and the second boot
  // finishes a 48-hour countdown in ten minutes.
  it('is spent across reboots, not refilled by them', () => {
    const m = machine();
    m.reset.start();

    let witnessedMs = 0;
    for (let i = 0; i < 10; i++) {
      // Each boot starts the service a little earlier in the machine's uptime,
      // so every one of these ten is a genuine reboot by the uptime test.
      const bootedForMs = (10 - i) * MINUTE;
      witnessedMs += bootedForMs;
      m.rebootAfter(24 * HOUR, bootedForMs); // claim a full day, ten times over
      m.restart();
    }

    // All ten really were treated as reboots — otherwise this would be proving
    // that ten *refused* claims grant nothing, which is a different, easier fact.
    expect(m.grants.filter((g) => g.kind === 'reboot')).toHaveLength(10);

    const progress = running(m.reset);
    expect(progress.offlineCreditedMs).toBe(OFFLINE_CAP_MS);
    expect(progress.offlineRemainingMs).toBe(0);
    // 240 hours claimed; one day of it credited, plus the 55 minutes of
    // post-boot uptime that was genuinely witnessed.
    expect(progress.creditedMs).toBe(OFFLINE_CAP_MS + witnessedMs);
    expect(progress.complete).toBe(false);
  });

  it('leaves at least 24 hours that have to be served with the service up', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(100 * HOUR);
    m.restart();

    const progress = running(m.reset);
    expect(progress.remainingMs).toBe(RESET_DURATION_MS - OFFLINE_CAP_MS);
    expect(progress.complete).toBe(false);
  });

  it('still credits witnessed time once the budget is gone', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(30 * HOUR);
    m.restart();
    expect(running(m.reset).offlineRemainingMs).toBe(0);

    m.upFor(5 * HOUR);
    m.reset.tick();
    expect(running(m.reset).creditedMs).toBe(OFFLINE_CAP_MS + 5 * HOUR);
  });

  it('refuses a reboot claim outright when the budget is exhausted', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(OFFLINE_CAP_MS, MINUTE);
    m.restart();
    expect(running(m.reset).offlineRemainingMs).toBe(0);

    m.rebootAfter(12 * HOUR);
    m.restart();

    const grant = m.grants.at(-1);
    expect(grant?.kind).toBe('reboot');
    expect(grant?.claimedMs).toBe(12 * HOUR);
    expect(grant?.grantedMs).toBe(0);
    expect(grant?.offlineGrantedMs).toBe(0);
  });

  it('honours a smaller cap when one is configured', () => {
    const m = machine();
    const reset = m.sized(4 * HOUR, HOUR);
    reset.start();
    m.rebootAfter(10 * HOUR);
    m.restart();

    expect(running(m.reset).creditedMs).toBe(HOUR);
  });
});

describe('persistence', () => {
  it('survives a restart with its total intact', () => {
    const m = machine();
    m.reset.start();
    m.upFor(5 * HOUR);
    m.reset.tick();

    m.restart();
    expect(running(m.reset).creditedMs).toBe(5 * HOUR);
  });

  // An unpersisted credit could be claimed again by killing the service, and a
  // loop doing that would drain the whole offline budget repeatedly.
  it('persists a gap credit before returning, so it cannot be claimed twice', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(4 * HOUR);

    m.restart();
    expect(running(m.reset).offlineCreditedMs).toBe(4 * HOUR);

    m.restart(); // killed and relaunched with no time passing
    m.restart();
    expect(running(m.reset).offlineCreditedMs).toBe(4 * HOUR);
    expect(running(m.reset).creditedMs).toBe(4 * HOUR);
  });

  it('does not write on every tick', () => {
    const m = machine();
    m.reset.start();
    const first = m.files.read(PATH);

    m.upFor(SECOND);
    m.reset.tick();
    expect(m.files.read(PATH)).toBe(first);

    m.upFor(REANCHOR_INTERVAL_MS);
    m.reset.tick();
    expect(m.files.read(PATH)).not.toBe(first);
  });

  it('loses at most one re-anchor interval to a crash, and re-earns it', () => {
    const m = machine();
    m.reset.start();
    m.upFor(90 * SECOND);
    m.reset.tick(); // writes: 90s credited, anchored at 90s

    m.upFor(30 * SECOND);
    m.reset.tick(); // in memory only

    // The process dies here. The next one reads the 90s anchor and credits the
    // 30s as a same-boot gap, arriving at the same total.
    m.restart();
    expect(running(m.reset).creditedMs).toBe(120 * SECOND);
  });
});

describe('a file it cannot trust', () => {
  it('reads unparseable JSON as not started', () => {
    const m = machine();
    m.files.write(PATH, '{ this is not json');

    const status = m.reset.load();
    expect(status.kind).toBe('not-started');
    if (status.kind === 'not-started') expect(status.reason).toMatch(/not valid JSON/);
  });

  it('reads an unsealed file as not started', () => {
    const m = machine();
    m.files.write(PATH, JSON.stringify({ creditedMs: 47 * HOUR }));

    const status = m.reset.load();
    expect(status.kind).toBe('not-started');
    if (status.kind === 'not-started') expect(status.reason).toMatch(/no integrity seal/);
  });

  it('reads a forged total as not started', () => {
    const m = machine();
    m.reset.start();
    const sealed = JSON.parse(m.files.read(PATH) ?? '') as {
      payload: { creditedMs: number };
    };
    sealed.payload.creditedMs = RESET_DURATION_MS; // "I have already waited"
    m.files.write(PATH, JSON.stringify(sealed));

    const status = m.reset.load();
    expect(status.kind).toBe('not-started');
    if (status.kind === 'not-started') expect(status.reason).toMatch(/failed its seal/);
  });

  it('reads a payload of the wrong shape as not started', () => {
    const m = machine();
    // Sealed correctly, but not an anchor — an older or newer format.
    const payload = { schemaVersion: 99, whatever: true };
    m.files.write(
      PATH,
      JSON.stringify({ payload, seal: computeSeal(payload, m.key), sealVersion: 1 }),
    );

    const status = m.reset.load();
    expect(status.kind).toBe('not-started');
    if (status.kind === 'not-started') expect(status.reason).toMatch(/unexpected shape/);
  });

  // Fail open, and note what that does and does not allow. Reading as
  // not-started means starting over, so corrupting the file can only make the
  // wait longer — never shorter.
  it('allows a fresh countdown after a corrupt one', () => {
    const m = machine();
    m.files.write(PATH, 'garbage');
    m.reset.load();

    const progress = m.reset.start();
    expect(progress.creditedMs).toBe(0);
    expect(progress.remainingMs).toBe(RESET_DURATION_MS);
  });

  it('reads a missing file as not started without complaining', () => {
    const m = machine();
    expect(m.reset.load().kind).toBe('not-started');
    expect(m.grants).toHaveLength(0);
  });
});

describe('progress arithmetic', () => {
  it('reports complete once the duration is credited', () => {
    const m = machine();
    const reset = m.sized(4 * HOUR);
    reset.start();

    m.upFor(4 * HOUR);
    const status = reset.tick();
    expect(status.kind).toBe('complete');
    if (status.kind === 'complete') {
      expect(status.progress.remainingMs).toBe(0);
      expect(status.progress.fraction).toBe(1);
      expect(status.progress.complete).toBe(true);
    }
  });

  it('clamps remaining and fraction past the end', () => {
    const m = machine();
    const reset = m.sized(4 * HOUR);
    reset.start();

    m.upFor(40 * HOUR);
    reset.tick();
    const progress = running(reset);
    expect(progress.remainingMs).toBe(0);
    expect(progress.fraction).toBe(1);
  });

  it('reports a fraction that matches the credit', () => {
    const m = machine();
    m.reset.start();
    m.upFor(12 * HOUR);
    m.reset.tick();
    expect(running(m.reset).fraction).toBeCloseTo(0.25, 10);
  });

  it('keeps the start time for display without using it to measure', () => {
    const m = machine();
    const progress = m.reset.start();
    expect(progress.startedWall).toBe(WALL);

    // Moving the clock does not move the total, so `startedWall` is not a source.
    m.moveClockBy(40 * HOUR);
    m.reset.tick();
    expect(running(m.reset).startedWall).toBe(WALL);
    expect(running(m.reset).creditedMs).toBe(0);
  });
});
