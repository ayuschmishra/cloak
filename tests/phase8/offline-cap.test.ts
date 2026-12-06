import { describe, expect, it } from 'vitest';
import { OFFLINE_CAP_MS, RESET_DURATION_MS } from '@cloak/core';
import { HOUR, MINUTE, machine, progressOf } from './reset-machine.js';

/**
 * PHASE 8 — the cumulative offline cap.
 *
 * Exit tests **5 and 6**, and the plan says of the first: *"this is the test the
 * whole timing design exists for."*
 *
 *   5. reboot claiming 24h, then reboot claiming another 24h
 *      → **24h credited in total, not 48h**, budget exhausted, both grants logged
 *   6. ten reboots each claiming 23h → still 24h total
 *
 * ## What was wrong, and why it mattered
 *
 * The draft plan capped offline credit at 24 hours *per shutdown*. That is not a
 * cap. Wind the clock forward a day, boot, shut down, wind it again: two
 * shutdowns, 48 hours claimed, and a 48-hour reset finishes in the ten minutes
 * it takes to do it. The user gets out without waiting, and the product's one
 * real commitment — you will wait 48 hours — turns out to be a suggestion.
 *
 * The fix is one word: the cap is cumulative over the whole countdown. At most
 * 24 hours may ever be credited for time nobody witnessed, however many times
 * the machine restarts. Two consequences follow, and both are tested here:
 *
 *  - at least 24 of the 48 hours must be served with the service running, and
 *  - the most any clock attack can ever buy is 24 hours, once.
 */

describe('exit test 5 — the two-reboot attack', () => {
  it('credits 24 hours in total, not 48', () => {
    const m = machine();
    m.reset.start();

    // Each reboot claims a full day. The clock is the only thing saying so.
    m.rebootAfter(24 * HOUR, 10 * MINUTE);
    m.restart();
    m.rebootAfter(24 * HOUR, 5 * MINUTE);
    m.restart();

    const progress = progressOf(m.reset);
    expect(progress.offlineCreditedMs).toBe(OFFLINE_CAP_MS);
    expect(progress.offlineCreditedMs).not.toBe(48 * HOUR);
    expect(progress.offlineRemainingMs).toBe(0);
  });

  it('leaves the countdown unfinished, with 24 hours still to serve', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(24 * HOUR, 10 * MINUTE);
    m.restart();
    m.rebootAfter(24 * HOUR, 5 * MINUTE);
    m.restart();

    const progress = progressOf(m.reset);
    expect(progress.complete).toBe(false);
    // The 15 minutes of post-boot uptime were genuinely witnessed, so they count.
    expect(progress.creditedMs).toBe(OFFLINE_CAP_MS + 15 * MINUTE);
    expect(progress.remainingMs).toBe(RESET_DURATION_MS - OFFLINE_CAP_MS - 15 * MINUTE);
  });

  it('logs both grants, with the second showing an empty budget', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(24 * HOUR, 10 * MINUTE);
    m.restart();
    m.rebootAfter(24 * HOUR, 5 * MINUTE);
    m.restart();

    const reboots = m.grants.filter((g) => g.kind === 'reboot');
    expect(reboots).toHaveLength(2);

    const [first, second] = reboots;
    expect(first?.claimedMs).toBe(24 * HOUR + 10 * MINUTE);
    expect(first?.offlineGrantedMs).toBe(OFFLINE_CAP_MS);
    expect(first?.offlineRemainingMs).toBe(0);

    // The second claim is the attack. It is refused, and the refusal is on record
    // with the size of what was asked for.
    expect(second?.claimedMs).toBe(24 * HOUR + 5 * MINUTE);
    expect(second?.offlineGrantedMs).toBe(0);
    expect(second?.grantedMs).toBe(5 * MINUTE);
    expect(second?.offlineRemainingMs).toBe(0);
  });

  it('still requires the remaining 24 hours to be served with the service up', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(24 * HOUR);
    m.restart();
    m.rebootAfter(24 * HOUR);
    m.restart();
    expect(progressOf(m.reset).complete).toBe(false);

    m.upFor(24 * HOUR);
    const status = m.reset.tick();
    expect(status.kind).toBe('complete');
  });
});

describe('exit test 6 — ten reboots claiming 23 hours each', () => {
  it('credits 24 hours of offline time in total, not 230', () => {
    const m = machine();
    m.reset.start();

    let witnessedMs = 0;
    for (let i = 0; i < 10; i++) {
      // The service comes up a little earlier in each boot's uptime, so every
      // one of these is a genuine reboot by the uptime test rather than a
      // degenerate zero-to-zero case.
      const bootedForMs = (10 - i) * MINUTE;
      witnessedMs += bootedForMs;
      m.rebootAfter(23 * HOUR, bootedForMs);
      m.restart();
    }

    // All ten were treated as reboots. Without this, the test could be passing
    // because the claims were classified as something that never draws on the
    // budget — a weaker fact than the one it is meant to establish.
    expect(m.grants.filter((g) => g.kind === 'reboot')).toHaveLength(10);

    const progress = progressOf(m.reset);
    expect(progress.offlineCreditedMs).toBe(OFFLINE_CAP_MS);
    expect(progress.creditedMs).toBe(OFFLINE_CAP_MS + witnessedMs);
    expect(progress.complete).toBe(false);
  });

  it('spends the budget on the first claim and refuses the rest', () => {
    const m = machine();
    m.reset.start();

    for (let i = 0; i < 10; i++) {
      m.rebootAfter(23 * HOUR, (10 - i) * MINUTE);
      m.restart();
    }

    const reboots = m.grants.filter((g) => g.kind === 'reboot');
    expect(reboots[0]?.offlineGrantedMs).toBe(23 * HOUR);
    expect(reboots[1]?.offlineGrantedMs).toBe(HOUR); // what was left of the 24
    for (const grant of reboots.slice(2)) {
      expect(grant.offlineGrantedMs).toBe(0);
      expect(grant.claimedMs).toBeGreaterThan(22 * HOUR);
    }
  });

  it('never lets the total claimed exceed the total granted', () => {
    // The invariant behind both exit tests, stated once: across any history of
    // reboots, offline credit given can never exceed the cap.
    const m = machine();
    m.reset.start();

    for (let i = 0; i < 20; i++) {
      m.rebootAfter(30 * HOUR, MINUTE * (20 - i));
      m.restart();
      expect(progressOf(m.reset).offlineCreditedMs).toBeLessThanOrEqual(OFFLINE_CAP_MS);
    }
  });
});

describe('the budget belongs to one countdown', () => {
  it('is not refilled by a service restart', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(24 * HOUR, MINUTE);
    m.restart();
    expect(progressOf(m.reset).offlineRemainingMs).toBe(0);

    for (let i = 0; i < 5; i++) {
      m.upFor(MINUTE);
      m.reset.tick();
      m.restart();
    }
    expect(progressOf(m.reset).offlineRemainingMs).toBe(0);
  });

  it('is refilled by cancelling and starting over, which costs the user everything', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(24 * HOUR, MINUTE);
    m.restart();
    expect(progressOf(m.reset).offlineRemainingMs).toBe(0);

    m.reset.cancel();
    const fresh = m.reset.start();

    // A full budget again — but from zero credited. Trading 24 hours of progress
    // for 24 hours of offline budget is not an attack, it is a loss.
    expect(fresh.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
    expect(fresh.creditedMs).toBe(0);
  });

  it('survives a restart with the spent amount intact', () => {
    const m = machine();
    m.reset.start();
    m.rebootAfter(6 * HOUR);
    m.restart();
    expect(progressOf(m.reset).offlineCreditedMs).toBe(6 * HOUR);

    m.kill();
    m.restart();
    expect(progressOf(m.reset).offlineCreditedMs).toBe(6 * HOUR);
  });
});
