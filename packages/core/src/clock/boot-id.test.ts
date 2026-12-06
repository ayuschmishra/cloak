import { describe, expect, it } from 'vitest';
import {
  BOOT_BUCKET_MS,
  FakeBootIdSource,
  bootIdFor,
  classifyBoot,
  systemBootIdSource,
  type BootWitness,
} from './boot-id.js';
import { FakeWallClock } from './wall-clock.js';
import { FakeUptimeSource } from './monotonic-clock.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const WALL = 1_700_000_000_000;

const witness = (bootId: string, uptimeSeconds: number): BootWitness => ({
  bootId,
  uptimeSeconds,
});

describe('bootIdFor', () => {
  it('is stable while the machine merely runs', () => {
    // An hour later, wall and uptime have both advanced by an hour, so the
    // estimated boot instant has not moved at all.
    const a = bootIdFor(WALL, 3600);
    const b = bootIdFor(WALL + HOUR, 3600 + 3600);
    expect(b).toBe(a);
  });

  it('absorbs sub-bucket skew between the two readings', () => {
    // The two readings are never taken at the same instant, and NTP nudges the
    // clock. A few seconds of disagreement must not look like a new boot.
    const a = bootIdFor(WALL, 3600);
    const b = bootIdFor(WALL + 4_000, 3600);
    expect(b).toBe(a);
  });

  it('changes when the machine boots at a different instant', () => {
    // Same wall clock, but the machine has only been up a minute: it must have
    // booted much more recently.
    expect(bootIdFor(WALL, 60)).not.toBe(bootIdFor(WALL, 3600));
  });

  it('rounds to the bucket, so a bucket-sized shift is the smallest change', () => {
    const base = bootIdFor(WALL, 0);
    expect(bootIdFor(WALL + BOOT_BUCKET_MS, 0)).not.toBe(base);
  });
});

describe('systemBootIdSource', () => {
  it('reads the wall clock and uptime it is given', () => {
    const wall = new FakeWallClock(WALL);
    const uptime = new FakeUptimeSource(3600);
    const source = systemBootIdSource(wall, uptime);

    const first = source.bootId();
    wall.advance(HOUR);
    uptime.advance(3600);
    expect(source.bootId()).toBe(first);
  });

  it('reports a new identity after a reboot', () => {
    const wall = new FakeWallClock(WALL);
    const uptime = new FakeUptimeSource(3600);
    const source = systemBootIdSource(wall, uptime);
    const before = source.bootId();

    // The machine was off for two hours and came back up.
    wall.advance(2 * HOUR);
    uptime.reboot();

    expect(source.bootId()).not.toBe(before);
  });

  it('is callable with no arguments, against the real machine', () => {
    // Guards the default parameters, which are what the service actually uses.
    expect(systemBootIdSource().bootId()).toMatch(/^boot--?\d+$/);
  });
});

describe('FakeBootIdSource', () => {
  it('holds one identity until told to reboot', () => {
    const boot = new FakeBootIdSource();
    expect(boot.bootId()).toBe(boot.bootId());
    const before = boot.bootId();
    boot.reboot();
    expect(boot.bootId()).not.toBe(before);
  });

  it('never repeats an identity across successive reboots', () => {
    const boot = new FakeBootIdSource();
    const seen = new Set<string>([boot.bootId()]);
    for (let i = 0; i < 10; i++) {
      boot.reboot();
      seen.add(boot.bootId());
    }
    expect(seen.size).toBe(11);
  });

  it('takes a named identity, so a test can reboot into the same boot twice', () => {
    const boot = new FakeBootIdSource('boot-a');
    boot.reboot('boot-b');
    expect(boot.bootId()).toBe('boot-b');
  });
});

describe('classifyBoot', () => {
  it('calls a rising uptime with an unchanged id the same boot', () => {
    expect(classifyBoot(witness('boot-1', 3600), witness('boot-1', 7200))).toBe(
      'same-boot',
    );
  });

  it('calls falling uptime a reboot', () => {
    expect(classifyBoot(witness('boot-1', 7200), witness('boot-2', 30))).toBe('rebooted');
  });

  it('trusts uptime over the id when two reboots land in one bucket', () => {
    // Both reboots estimate the same boot instant, so the derived id is the
    // same. Uptime dropping is still proof that the machine restarted, and it
    // is uptime that decides.
    expect(classifyBoot(witness('boot-1', 7200), witness('boot-1', 30))).toBe('rebooted');
  });

  it('refuses to call a wall-clock jump a reboot', () => {
    // This is the attack the two witnesses exist to stop: move the clock, and
    // the derived identity moves with it — but uptime kept climbing, so the
    // machine plainly never went down.
    expect(classifyBoot(witness('boot-1', 3600), witness('boot-999', 3660))).toBe(
      'identity-changed-without-reboot',
    );
  });

  it('treats unchanged uptime as the same boot, not a reboot', () => {
    // Two readings inside the same second.
    expect(classifyBoot(witness('boot-1', 3600), witness('boot-1', 3600))).toBe(
      'same-boot',
    );
  });
});
