import type { WallClock } from './wall-clock.js';
import { systemWallClock } from './wall-clock.js';
import { systemUptimeSource, type UptimeSource } from './monotonic-clock.js';

/**
 * Boot identity (parity plan phase 8).
 *
 * Nothing in Cloak had one of these before. `ElapsedAnchor` carries
 * `uptimeSeconds` and *infers* a restart from uptime going backwards, which is
 * enough to answer "did the machine restart?" but not "which boot is this?".
 * The master reset needs both, and so does phase 10's restart lock, so the
 * primitive is built once, here.
 *
 * ## The two witnesses do different jobs
 *
 * **Uptime is the authority on whether a restart happened.** A counter of how
 * long the machine has been up cannot go backwards while it stays up, so
 * `uptimeNow < uptimeBefore` is physical proof of a boot. Nothing the user can
 * type changes that, which is why it and not the boot id decides the question.
 *
 * **The boot id is an identity, not a detector.** It says *which* boot this is,
 * so grants can be attributed to one and counted across several. Uptime cannot
 * do that: two reboots and one reboot both look like "uptime got smaller".
 *
 * ## Why the id is derived rather than stored
 *
 * The id has to survive a service restart — a `SIGKILL` and a relaunch is not a
 * reboot and must not be credited as one — while changing across a real reboot.
 * That rules out a per-process random token. Windows offers no boot GUID that
 * is cheap to read and stable, so the id is derived from the instant the machine
 * booted, estimated as `wallClock - uptime` and snapped to a one-minute bucket
 * to absorb NTP nudges and reading skew.
 *
 * That estimate moves if the user moves the wall clock, which would otherwise
 * forge a new boot out of nothing. It does not, because {@link classifyBoot}
 * requires *uptime* to agree before it will call anything a reboot. A clock jump
 * on a machine that stayed up reports
 * `identity-changed-without-reboot` — a distinct, logged outcome, credited as
 * the same boot it really is.
 */

/** An opaque token for the running boot. Equal tokens mean the same boot. */
export interface BootIdSource {
  bootId(): string;
}

/**
 * How coarsely the estimated boot instant is rounded.
 *
 * One minute is comfortably wider than the drift between two readings of
 * `wallClock - uptime` on a machine that is merely running, and far narrower
 * than any gap worth crediting.
 */
export const BOOT_BUCKET_MS = 60_000;

/**
 * Derives a boot token from a wall-clock reading and an uptime reading.
 *
 * Exported separately from the source so the arithmetic can be tested without a
 * machine that has actually rebooted.
 */
export function bootIdFor(wallClockMs: number, uptimeSeconds: number): string {
  const bootInstantMs = wallClockMs - uptimeSeconds * 1000;
  return `boot-${String(Math.round(bootInstantMs / BOOT_BUCKET_MS))}`;
}

/** The real source: the OS boot instant, as well as it can be estimated. */
export function systemBootIdSource(
  wall: WallClock = systemWallClock,
  uptime: UptimeSource = systemUptimeSource,
): BootIdSource {
  return { bootId: () => bootIdFor(wall.now(), uptime.uptimeSeconds()) };
}

/** A boot identity the tests drive by hand. */
export class FakeBootIdSource implements BootIdSource {
  #id: string;
  #generation = 0;

  constructor(start = 'boot-0') {
    this.#id = start;
  }

  bootId(): string {
    return this.#id;
  }

  /** Simulates a reboot: a different identity from here on. */
  reboot(id?: string): void {
    this.#generation++;
    this.#id = id ?? `boot-${String(this.#generation)}`;
  }
}

/** The pair of readings that together identify a moment in a machine's life. */
export interface BootWitness {
  readonly bootId: string;
  readonly uptimeSeconds: number;
}

/**
 * What happened between two witnesses.
 *
 * `identity-changed-without-reboot` is the interesting one: the derived boot id
 * moved while uptime kept climbing, which means the wall clock was moved by at
 * least a bucket on a machine that never restarted. It is reported rather than
 * folded into `same-boot` because it is worth logging — it is the shape a clock
 * attack makes.
 */
export type BootTransition = 'same-boot' | 'rebooted' | 'identity-changed-without-reboot';

/**
 * Decides whether the machine restarted between two witnesses.
 *
 * Uptime decides; the boot id only colours the answer. A reading with uptime
 * lower than before is a reboot whatever the ids say — including two reboots
 * inside one bucket, which produce the same id and would otherwise read as no
 * reboot at all.
 */
export function classifyBoot(before: BootWitness, now: BootWitness): BootTransition {
  if (now.uptimeSeconds < before.uptimeSeconds) return 'rebooted';
  if (now.bootId !== before.bootId) return 'identity-changed-without-reboot';
  return 'same-boot';
}
