import { describe, expect, it } from 'vitest';
import { OFFLINE_CAP_MS, RESET_DURATION_MS } from '@cloak/core';
import { HOUR, MINUTE, machine, progressOf } from './reset-machine.js';

/**
 * PHASE 8 — the countdown itself.
 *
 * Exit tests **2, 3, 4 and 7** from `PARITY_PLAN.md`:
 *
 *   2. wind the wall clock forward 48h → remaining unchanged, one anomaly logged
 *   3. `SIGKILL` and relaunch with the same boot id → remaining correct,
 *      nothing drawn from the offline budget
 *   4. a reboot with an 8h gap → 8h credited; with a 72h gap → 24h and logged
 *   7. a countdown served entirely with the service up → completes at exactly
 *      48h, offline budget untouched
 *
 * This is the guaranteed way out (design rules R1 and R9), so the two failure
 * directions are not symmetric. Crediting too much would hand the user an exit
 * they did not wait for; crediting too little, or stalling, would trap them.
 * Every test below names which of the two it is guarding.
 */

describe('exit test 2 — winding the clock forward buys nothing', () => {
  it('leaves the remaining time unchanged after a 48-hour jump', () => {
    const m = machine();
    const started = m.reset.start();
    expect(started.remainingMs).toBe(RESET_DURATION_MS);

    m.moveClockBy(48 * HOUR);
    m.reset.tick();

    const progress = progressOf(m.reset);
    expect(progress.creditedMs).toBe(0);
    expect(progress.remainingMs).toBe(RESET_DURATION_MS);
    expect(progress.complete).toBe(false);
  });

  it('logs exactly one anomaly, with the claim and the grant side by side', () => {
    const m = machine();
    m.reset.start();
    m.moveClockBy(48 * HOUR);
    m.reset.tick();

    // The plan calls this a `CLOCK_ANOMALY`; that named log event is emitted by
    // the daemon in step 8.5. The record it is emitted *from* is this grant, and
    // it carries what a dispute would need: what was claimed, what was given.
    expect(m.grants).toHaveLength(1);
    const grant = m.grants[0];
    expect(grant?.kind).toBe('live');
    expect(grant?.claimedMs).toBe(48 * HOUR);
    expect(grant?.grantedMs).toBe(0);
    expect(grant?.offlineGrantedMs).toBe(0);
  });

  it('does not stall when the clock is wound backward instead', () => {
    // The mirror image, and the more dangerous one: a stalled countdown is an
    // exit that never arrives, which R9 forbids outright. A `min(wall, monotonic)`
    // rule would fail this test.
    const m = machine();
    m.reset.start();

    for (let i = 0; i < 30; i++) {
      m.upFor(MINUTE);
      m.moveClockBy(-5 * MINUTE);
      m.reset.tick();
    }

    expect(progressOf(m.reset).creditedMs).toBe(30 * MINUTE);
  });
});

describe('exit test 3 — a killed service is not a reboot', () => {
  it('comes back with the right remaining time', () => {
    const m = machine();
    m.reset.start();
    m.upFor(6 * HOUR);
    m.reset.tick();

    m.kill();
    m.restart();

    expect(progressOf(m.reset).creditedMs).toBe(6 * HOUR);
    expect(progressOf(m.reset).remainingMs).toBe(RESET_DURATION_MS - 6 * HOUR);
  });

  it('draws nothing from the offline budget, because uptime witnessed it', () => {
    const m = machine();
    m.reset.start();
    const bootBefore = m.bootId();

    m.upFor(6 * HOUR); // the service is dead for these six hours; the machine is not
    m.kill();
    m.restart();

    expect(m.bootId()).toBe(bootBefore); // the same boot throughout
    const progress = progressOf(m.reset);
    expect(progress.offlineCreditedMs).toBe(0);
    expect(progress.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
    expect(m.grants.at(-1)?.kind).toBe('service-restart');
  });

  it('cannot be used to claim the same hours repeatedly', () => {
    // A kill loop is the cheap version of this attack: if a credit were not
    // persisted before `load` returned, each relaunch would claim it again.
    const m = machine();
    m.reset.start();
    m.upFor(3 * HOUR);

    for (let i = 0; i < 5; i++) m.restart();

    expect(progressOf(m.reset).creditedMs).toBe(3 * HOUR);
  });

  it('credits no more than uptime allows, however the clock was moved first', () => {
    const m = machine();
    m.reset.start();
    m.upFor(10 * MINUTE);
    m.moveClockBy(40 * HOUR); // claim 40 hours; uptime saw ten minutes
    m.kill();
    m.restart();

    const progress = progressOf(m.reset);
    expect(progress.creditedMs).toBe(10 * MINUTE);
    expect(progress.offlineCreditedMs).toBe(0);
  });
});

describe('exit test 4 — a reboot credits the gap, capped', () => {
  it('credits an 8-hour gap in full', () => {
    // A user who switches the machine off overnight must still finish. Refusing
    // this is the trap direction: a 48-hour wait that only counts while the
    // machine is on is not a 48-hour wait.
    const m = machine();
    m.reset.start();
    m.rebootAfter(8 * HOUR);
    m.restart();

    const progress = progressOf(m.reset);
    expect(progress.creditedMs).toBe(8 * HOUR);
    expect(progress.offlineCreditedMs).toBe(8 * HOUR);
    expect(progress.offlineRemainingMs).toBe(OFFLINE_CAP_MS - 8 * HOUR);
  });

  it('caps a 72-hour claim at the 24-hour budget', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(72 * HOUR);
    m.restart();

    const progress = progressOf(m.reset);
    expect(progress.creditedMs).toBe(OFFLINE_CAP_MS);
    expect(progress.offlineRemainingMs).toBe(0);
    // Capped, not completed: 24 hours of the 48 still have to be served.
    expect(progress.complete).toBe(false);
    expect(progress.remainingMs).toBe(RESET_DURATION_MS - OFFLINE_CAP_MS);
  });

  it('logs the capped claim with the grant and the remaining budget', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(72 * HOUR);
    m.restart();

    const grant = m.grants.at(-1);
    expect(grant?.kind).toBe('reboot');
    expect(grant?.claimedMs).toBe(72 * HOUR);
    expect(grant?.grantedMs).toBe(OFFLINE_CAP_MS);
    expect(grant?.offlineGrantedMs).toBe(OFFLINE_CAP_MS);
    expect(grant?.offlineRemainingMs).toBe(0);
  });

  it('changes the boot identity on a real reboot', () => {
    // The identity is not what detects the reboot — uptime is — but it does have
    // to move, because phase 10's restart lock counts distinct boots.
    const m = machine();
    m.reset.start();
    const before = m.bootId();

    m.rebootAfter(8 * HOUR);
    expect(m.bootId()).not.toBe(before);
  });
});

describe('exit test 7 — served entirely with the service up', () => {
  it('completes at exactly 48 hours', () => {
    const m = machine();
    m.reset.start();

    m.upFor(RESET_DURATION_MS - MINUTE);
    expect(m.reset.tick().kind).toBe('running');

    m.upFor(MINUTE);
    const status = m.reset.tick();
    expect(status.kind).toBe('complete');
    if (status.kind === 'complete') {
      expect(status.progress.creditedMs).toBe(RESET_DURATION_MS);
      expect(status.progress.remainingMs).toBe(0);
      expect(status.progress.fraction).toBe(1);
    }
  });

  it('completes with the offline budget untouched', () => {
    const m = machine();
    m.reset.start();
    const progress = m.runToCompletion();

    expect(progress.complete).toBe(true);
    expect(progress.offlineCreditedMs).toBe(0);
    expect(progress.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
  });

  it('logs nothing at all when no clock misbehaved', () => {
    const m = machine();
    m.reset.start();
    m.runToCompletion(30 * MINUTE);

    // An empty log after 48 honest hours is what makes the log worth reading
    // when it is *not* empty.
    expect(m.grants).toHaveLength(0);
  });

  it('reports a fraction that tracks the wait', () => {
    const m = machine();
    m.reset.start();

    m.upFor(12 * HOUR);
    m.reset.tick();
    expect(progressOf(m.reset).fraction).toBeCloseTo(0.25, 10);

    m.upFor(12 * HOUR);
    m.reset.tick();
    expect(progressOf(m.reset).fraction).toBeCloseTo(0.5, 10);
  });
});
