import { describe, expect, it } from 'vitest';
import {
  FakeBootIdSource,
  FakeUptimeSource,
  FakeWallClock,
  classifyBoot,
  systemBootIdSource,
} from '@cloak/core';

/**
 * PHASE 8 — boot identity.
 *
 * Foundation for exit tests **3, 4, 5, 6 and 17**. None of those can be written
 * until "was this a reboot, or was it a service restart?" has a trustworthy
 * answer, because they differ only in that answer:
 *
 *   test 3  service killed and relaunched  → no offline credit at all
 *   test 4  genuine reboot                 → the gap is credited, capped
 *   test 5  two reboots                    → 24h total, not 48h
 *   test 17 a real reboot on real Windows  → the real gap is credited
 *
 * Cloak had no boot identity before this phase. `ElapsedAnchor` inferred a
 * restart from uptime going backwards, which answers "did it restart?" but not
 * "which boot is this?", and phase 10's restart lock needs the second question
 * answered too.
 *
 * These tests are written against the `@cloak/core` package surface rather than
 * the module path, so they also prove the primitive is actually exported.
 */

const HOUR = 60 * 60 * 1000;
const WALL = 1_700_000_000_000;

/**
 * A machine whose three clocks can be driven independently.
 *
 * Independently is the whole point: every attack in this phase consists of
 * moving one of them without the others.
 */
function machine(uptimeSeconds = 3600) {
  const wall = new FakeWallClock(WALL);
  const uptime = new FakeUptimeSource(uptimeSeconds);
  const boot = systemBootIdSource(wall, uptime);

  return {
    wall,
    uptime,
    /** The pair of readings the reset persists. */
    witness: () => ({ bootId: boot.bootId(), uptimeSeconds: uptime.uptimeSeconds() }),
    /** Time passing honestly: the clock and uptime advance together. */
    runFor: (ms: number) => {
      wall.advance(ms);
      uptime.advance(ms / 1000);
    },
    /** The machine is switched off for `ms` and switched back on. */
    rebootAfter: (ms: number) => {
      wall.advance(ms);
      uptime.reboot();
    },
  };
}

describe('phase 8: a service restart is not a reboot', () => {
  it('reports the same boot after the service is killed and relaunched', () => {
    // Exit test 3 rests on this. The process dies and comes back; the machine
    // never went down, so nothing may be drawn from the offline budget.
    const m = machine();
    const before = m.witness();

    m.runFor(5 * 60 * 1000); // the service was down for five minutes

    expect(classifyBoot(before, m.witness())).toBe('same-boot');
  });

  it('reports the same boot across a long service outage', () => {
    // Twelve hours with the service stopped but the machine up. Tempting to
    // credit, and wrong to: `same-boot` keeps it bounded by uptime instead.
    const m = machine();
    const before = m.witness();

    m.runFor(12 * HOUR);

    expect(classifyBoot(before, m.witness())).toBe('same-boot');
  });
});

describe('phase 8: a reboot is recognised as one', () => {
  it('reports a reboot after the machine is switched off and on', () => {
    // Exit test 4 rests on this.
    const m = machine();
    const before = m.witness();

    m.rebootAfter(8 * HOUR);

    expect(classifyBoot(before, m.witness())).toBe('rebooted');
  });

  it('gives each reboot in a sequence its own identity', () => {
    // Exit tests 5 and 6 need to tell one reboot from ten. Uptime cannot: every
    // reboot looks like "uptime got smaller". The identity is what counts them.
    const boot = new FakeBootIdSource();
    const seen = new Set<string>();
    for (let i = 0; i < 10; i++) {
      boot.reboot();
      seen.add(boot.bootId());
    }
    expect(seen.size).toBe(10);
  });

  it('still reports a reboot when two reboots estimate the same boot instant', () => {
    // Boot up, run a minute, reboot: the second boot instant rounds into the
    // same bucket as the first, so the derived identity repeats. Uptime is the
    // authority and it dropped, so this is a reboot regardless.
    const m = machine(30);
    const before = m.witness();

    m.rebootAfter(1000);

    expect(classifyBoot(before, m.witness())).toBe('rebooted');
  });
});

describe('phase 8: a clock jump cannot forge a reboot', () => {
  /*
   * The attack this whole design exists to stop.
   *
   * Only a reboot opens the offline path, and offline time is the only time an
   * attacker can claim without waiting for it. So the profitable move is not to
   * reboot — it is to make a machine that never went down *look* like it did.
   *
   * The boot identity alone would fall for it, because it is derived from
   * `wallClock - uptime` and a clock jump moves that. Requiring uptime to agree
   * is what closes it: uptime kept climbing, so the machine plainly stayed up.
   */
  it('refuses to call a 24-hour wall-clock jump a reboot', () => {
    const m = machine();
    const before = m.witness();

    m.uptime.advance(60); // a minute really passed
    m.wall.advance(24 * HOUR); // the user claims a day did

    expect(classifyBoot(before, m.witness())).toBe('identity-changed-without-reboot');
  });

  it('refuses to call a backwards clock jump a reboot either', () => {
    const m = machine();
    const before = m.witness();

    m.uptime.advance(60);
    m.wall.jumpTo(WALL - 48 * HOUR);

    expect(classifyBoot(before, m.witness())).toBe('identity-changed-without-reboot');
  });

  it('reports a distinct outcome for the jump, so it can be logged', () => {
    // Not folded into `same-boot`. The plan requires every offline decision to
    // be logged with what was claimed and what was granted, and this is the
    // shape a clock attack makes — it should be visible in the log, not silent.
    const m = machine();
    const before = m.witness();
    m.uptime.advance(60);
    m.wall.advance(24 * HOUR);

    const verdict = classifyBoot(before, m.witness());

    expect(verdict).not.toBe('same-boot');
    expect(verdict).not.toBe('rebooted');
  });
});

describe('phase 8: the identity survives what it must survive', () => {
  it('does not drift while the machine simply runs for a week', () => {
    // A boot identity that wandered on a long-running machine would read as a
    // reboot every so often and hand out free offline credit.
    const m = machine();
    const first = m.witness().bootId;

    for (let day = 0; day < 7; day++) {
      m.runFor(24 * HOUR);
      expect(m.witness().bootId).toBe(first);
    }
  });

  it('tolerates the skew between reading the clock and reading uptime', () => {
    // The two readings are never simultaneous, and NTP nudges the clock by a
    // second or two. Neither may register as a new boot.
    const m = machine();
    const before = m.witness();

    m.uptime.advance(300);
    m.wall.advance(300_000 + 3_000); // three seconds of disagreement

    expect(classifyBoot(before, m.witness())).toBe('same-boot');
  });
});
