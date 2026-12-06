import { join } from 'node:path';
import { TamperedStateError, type ResetProgress, type ResetStatus } from '@cloak/shared';
import type { BootIdSource } from '../clock/boot-id.js';
import { classifyBoot } from '../clock/boot-id.js';
import type { MonotonicClock, UptimeSource } from '../clock/monotonic-clock.js';
import type { WallClock } from '../clock/wall-clock.js';
import type { FileStore } from '../enforce/ports.js';
import { readSealed } from '../store/migrate.js';
import { isSealedShape, seal } from '../store/seal.js';

/**
 * The 48-hour master reset (parity plan phase 8).
 *
 * This is the guaranteed way out — design rule R1, and after this phase R9 as
 * well: no code path may block it, delay it, shorten its availability, or make
 * it conditional on any state. It is therefore written to depend on as little as
 * possible. It does not know about `SessionEngine`, it does not read the session
 * store, and it keeps its countdown in its own file.
 *
 * ## Why its own file
 *
 * A corrupt session store is precisely the situation this feature exists for, so
 * it must not take the reset down with it. `reset.json` sits beside `state/`,
 * never inside it.
 *
 * ## Why it fails open
 *
 * If the seal does not verify, the countdown reads as **not started** and a
 * fresh one may begin. That is the opposite of the stop code's rule, and the
 * direction is chosen deliberately: for the exit, uncertainty must make leaving
 * possible rather than impossible. It costs the user their progress, which is
 * the right price — the alternative is a machine nobody can leave.
 *
 * Note what that does *not* open. Reading as not-started means starting over at
 * zero, so corrupting the file can only ever make the wait longer. Forging a
 * nearly-finished countdown needs the seal key, which lives under the same ACL
 * as the service itself.
 *
 * ## The timing rules, and what each one is defending
 *
 * Credit is only ever given for time that some witness can vouch for. There are
 * four cases and they are genuinely different:
 *
 * | Case | Witness | Credit | Offline budget |
 * |---|---|---|---|
 * | Service running | the monotonic counter | the monotonic delta | untouched |
 * | Service restarted, same boot | uptime | `min(wallGap, uptimeGap)` | untouched |
 * | Boot identity moved, uptime did not | uptime | `min(wallGap, uptimeGap)` | untouched |
 * | Genuine reboot | uptime, then the wall clock alone | verified + capped claim | **drawn on** |
 *
 * **While the service runs the wall clock contributes nothing** — it is kept only
 * as a witness that logs disagreements. This is what `ElapsedTracker.tick` does
 * for sessions, and it matters in both directions: winding the clock forward
 * buys no credit, and winding it *backward* cannot stall the countdown. A
 * `min(wall, monotonic)` rule would have allowed the second, and a script moving
 * the clock back one second per second would then hold the reset at zero for
 * ever — which R9 forbids.
 *
 * **Across a reboot the direction reverses from `ElapsedTracker`, on purpose.**
 * That code credits zero across a reboot because "rebooting must never shorten a
 * session" (`monotonic-clock.ts:188`). For the exit the opposite is required, or
 * a machine that is switched off every night never finishes its 48 hours and the
 * guarantee is not a guarantee.
 *
 * **The offline cap is cumulative, and that is the whole design.** A per-shutdown
 * cap is not a cap: wind the clock forward 24h, boot, shut down, wind it again,
 * and the second boot finishes a 48-hour reset in ten minutes. At most
 * {@link OFFLINE_CAP_MS} may ever be credited for time the service was not
 * running, across the entire countdown, however many times the machine restarts.
 * So at least 24 hours must be served with the service up, and the most a clock
 * attack can ever buy is 24 hours — once.
 */

/** The reset takes this much credited time. Fixed; deliberately not configurable. */
export const RESET_DURATION_MS = 48 * 60 * 60 * 1000;

/** Of {@link RESET_DURATION_MS}, at most this much may be credited offline, in total. */
export const OFFLINE_CAP_MS = 24 * 60 * 60 * 1000;

/** How often the anchor is rewritten while the service runs. */
export const REANCHOR_INTERVAL_MS = 60_000;

/** Wall and trusted readings may disagree by this much before it is worth logging. */
const DRIFT_TOLERANCE_MS = 5_000;

export const RESET_SCHEMA_VERSION = 1 as const;

/**
 * What is persisted between runs.
 *
 * There is no monotonic reading here on purpose: `hrtime` is relative to the
 * process, so a stored value means nothing to the next one. Across a gap the
 * witnesses are uptime and the wall clock, and only those.
 */
export interface ResetAnchor {
  readonly schemaVersion: typeof RESET_SCHEMA_VERSION;
  /** When the countdown began. For display; never used to compute progress. */
  readonly startedWall: number;
  readonly creditedMs: number;
  /** How much of {@link OFFLINE_CAP_MS} has been spent. Cumulative, never reset. */
  readonly offlineCreditedMs: number;
  readonly lastWall: number;
  readonly lastUptimeSeconds: number;
  readonly bootId: string;
}

/** Why a slice of time was or was not credited. */
export type CreditKind =
  /** The service was running and the monotonic counter measured it. */
  | 'live'
  /** Same boot, the service was not running. Bounded by uptime. */
  | 'service-restart'
  /** The derived boot identity moved but uptime did not: the clock was moved. */
  | 'clock-drift'
  /** A genuine reboot. The only case that may draw on the offline budget. */
  | 'reboot';

/**
 * One credit decision, recorded.
 *
 * The plan requires every offline credit to be logged with the gap claimed, the
 * gap granted and the budget remaining, "because this is the one arithmetic in
 * the product a user has an incentive to attack". Reconstructing a dispute from
 * a total is impossible; from these it is arithmetic.
 */
export interface CreditGrant {
  readonly kind: CreditKind;
  /** What the wall clock claimed had passed. Untrusted input. */
  readonly claimedMs: number;
  /** What was actually added to the countdown. */
  readonly grantedMs: number;
  /** How much of `grantedMs` came out of the offline budget. */
  readonly offlineGrantedMs: number;
  /** What is left of the offline budget afterwards. */
  readonly offlineRemainingMs: number;
  readonly atWallClock: number;
  /** Plain-language reason, for the log and for a failing test's message. */
  readonly note: string;
}

/*
 * `ResetProgress` and `ResetStatus` were declared here until phase 8.4 and now
 * come from `@cloak/shared`, re-exported so this file stays the one place the
 * reset is imported from.
 *
 * They moved because the IPC contract has to name the type the interface renders
 * a countdown from, and `@cloak/shared` is the only package both ends can import.
 * The alternative — a structurally identical interface declared twice — is the
 * mistake `WeeklyStats` documents: two copies compile happily right up to the
 * day one of them gains a field.
 */
export type { ResetProgress, ResetStatus };

export interface MasterResetOptions {
  readonly files: FileStore;
  readonly path: string;
  readonly key: Buffer;
  readonly monotonic: MonotonicClock;
  readonly wall: WallClock;
  readonly uptime: UptimeSource;
  readonly boot: BootIdSource;
  readonly durationMs?: number | undefined;
  readonly offlineCapMs?: number | undefined;
  /** Called for every credit decision worth recording. */
  readonly onGrant?: ((grant: CreditGrant) => void) | undefined;
}

/** Where the countdown lives: beside `state/`, never inside it. */
export function defaultResetPath(dataDir: string): string {
  return join(dataDir, 'reset.json');
}

export class MasterReset {
  readonly #files: FileStore;
  readonly #path: string;
  readonly #key: Buffer;
  readonly #monotonic: MonotonicClock;
  readonly #wall: WallClock;
  readonly #uptime: UptimeSource;
  readonly #boot: BootIdSource;
  readonly #durationMs: number;
  readonly #offlineCapMs: number;
  readonly #onGrant: ((grant: CreditGrant) => void) | undefined;

  #anchor: ResetAnchor | null = null;
  #lastMonotonic: number;
  #lastWall: number;
  #lastWrittenMonotonic: number;
  /** Why {@link status} is reporting not-started. Loggable; never load-bearing. */
  #notStarted = 'no reset has been started';
  readonly #grants: CreditGrant[] = [];

  constructor(options: MasterResetOptions) {
    this.#files = options.files;
    this.#path = options.path;
    this.#key = options.key;
    this.#monotonic = options.monotonic;
    this.#wall = options.wall;
    this.#uptime = options.uptime;
    this.#boot = options.boot;
    this.#durationMs = options.durationMs ?? RESET_DURATION_MS;
    this.#offlineCapMs = options.offlineCapMs ?? OFFLINE_CAP_MS;
    this.#onGrant = options.onGrant;
    this.#lastMonotonic = this.#monotonic.nowMs();
    this.#lastWall = this.#wall.now();
    this.#lastWrittenMonotonic = this.#lastMonotonic;
  }

  /** Every credit decision this instance has made, oldest first. */
  get grants(): readonly CreditGrant[] {
    return this.#grants;
  }

  /**
   * Reads whatever is on disk and credits the gap since it was written.
   *
   * Call once at service start. The new total is persisted **before this
   * returns**, which is not tidiness: an unpersisted credit could be claimed
   * again by killing the service, and a loop doing that would draw the whole
   * offline budget over and over.
   */
  load(): ResetStatus {
    const found = this.#read();
    if (found === null) {
      this.#anchor = null;
      return this.status();
    }

    this.#anchor = this.#creditGap(found);
    this.#lastMonotonic = this.#monotonic.nowMs();
    this.#lastWall = this.#wall.now();
    this.#write();
    return this.status();
  }

  /**
   * Starts a countdown at zero, or returns the one already running.
   *
   * **Calling this twice must not restart the clock.** Zeroing 47 hours of
   * progress because a button was double-clicked, or because something called
   * the RPC twice, would delay the exit — which R9 forbids outright. So this is
   * idempotent: only {@link cancel} ends a countdown, and only the user can ask
   * for that.
   *
   * A cancelled-then-restarted countdown does begin at zero, offline budget
   * included. The budget is scoped to one countdown, and a countdown the user
   * abandoned is not one they took any benefit from.
   */
  start(): ResetProgress {
    if (this.#anchor !== null) {
      return progressOf(this.#anchor, this.#durationMs, this.#offlineCapMs);
    }

    const wallNow = this.#wall.now();
    this.#anchor = {
      schemaVersion: RESET_SCHEMA_VERSION,
      startedWall: wallNow,
      creditedMs: 0,
      offlineCreditedMs: 0,
      lastWall: wallNow,
      lastUptimeSeconds: this.#uptime.uptimeSeconds(),
      bootId: this.#boot.bootId(),
    };
    this.#lastMonotonic = this.#monotonic.nowMs();
    this.#lastWall = wallNow;
    this.#write();
    return progressOf(this.#anchor, this.#durationMs, this.#offlineCapMs);
  }

  /** Abandons the countdown and removes its file. Returns to zero. */
  cancel(): void {
    this.#anchor = null;
    this.#files.delete(this.#path);
  }

  /**
   * Credits however long the monotonic counter says has passed, and re-anchors.
   * Call on the service's timer.
   *
   * Re-anchoring means moving the witnesses forward together with the total.
   * Leaving `lastWall` behind would be a double-credit bug: after ten hours of
   * ticking, a restart would look at a ten-hour-old anchor and credit those ten
   * hours a second time.
   *
   * Only every {@link REANCHOR_INTERVAL_MS} does that reach the disk, and the
   * two are written as a pair, so what is on disk is always self-consistent.
   * A crash therefore loses up to a minute of monotonic credit and then earns it
   * back as a same-boot gap on the next start — not double, and not lost.
   */
  tick(): ResetStatus {
    const anchor = this.#anchor;
    if (anchor === null) return this.status();

    const mono = this.#monotonic.nowMs();
    const wallNow = this.#wall.now();
    const monoDelta = Math.max(0, mono - this.#lastMonotonic);
    const wallDelta = wallNow - this.#lastWall;

    // The wall clock is a witness here and nothing more. It is recorded when it
    // disagrees with the monotonic counter, and it never contributes.
    if (Math.abs(wallDelta - monoDelta) > DRIFT_TOLERANCE_MS) {
      this.#record({
        kind: 'live',
        claimedMs: wallDelta,
        grantedMs: monoDelta,
        offlineGrantedMs: 0,
        offlineRemainingMs: Math.max(0, this.#offlineCapMs - anchor.offlineCreditedMs),
        atWallClock: wallNow,
        note:
          wallDelta > monoDelta
            ? 'the wall clock jumped forward while the service was running; credited the monotonic delta only'
            : 'the wall clock moved backward while the service was running; credited the monotonic delta only',
      });
    }

    this.#anchor = {
      ...anchor,
      creditedMs: anchor.creditedMs + monoDelta,
      lastWall: wallNow,
      lastUptimeSeconds: this.#uptime.uptimeSeconds(),
      bootId: this.#boot.bootId(),
    };
    this.#lastMonotonic = mono;
    this.#lastWall = wallNow;

    if (mono - this.#lastWrittenMonotonic >= REANCHOR_INTERVAL_MS) this.#write();
    return this.status();
  }

  /** Reports where the countdown is, crediting nothing. */
  status(): ResetStatus {
    if (this.#anchor === null) return { kind: 'not-started', reason: this.#notStarted };
    const progress = progressOf(this.#anchor, this.#durationMs, this.#offlineCapMs);
    return progress.complete
      ? { kind: 'complete', progress }
      : { kind: 'running', progress };
  }

  /**
   * Works out what the gap since the anchor is worth.
   *
   * The transition is decided by {@link classifyBoot}, where uptime is the
   * authority and the boot identity is only an identity. A decrease in uptime is
   * always a reboot, even when the identity is unchanged; a changed identity
   * with no decrease in uptime is the clock having moved, and buys nothing.
   */
  #creditGap(anchor: ResetAnchor): ResetAnchor {
    const wallNow = this.#wall.now();
    const uptimeNow = this.#uptime.uptimeSeconds();
    const bootId = this.#boot.bootId();

    const wallGapMs = wallNow - anchor.lastWall;
    const transition = classifyBoot(
      { bootId: anchor.bootId, uptimeSeconds: anchor.lastUptimeSeconds },
      { bootId, uptimeSeconds: uptimeNow },
    );
    const budgetMs = Math.max(0, this.#offlineCapMs - anchor.offlineCreditedMs);

    let grantedMs: number;
    let offlineGrantedMs = 0;
    let kind: CreditKind;
    let note: string;

    if (transition === 'rebooted') {
      kind = 'reboot';
      // Part of the gap is provable even so: the machine has been up for
      // `uptimeNow`, and that much of the gap happened with a witness.
      const verifiedMs = Math.max(0, Math.min(uptimeNow * 1000, wallGapMs));
      const unverifiedMs = Math.max(0, wallGapMs - verifiedMs);
      offlineGrantedMs = Math.min(unverifiedMs, budgetMs);
      grantedMs = verifiedMs + offlineGrantedMs;
      note =
        `reboot: ${String(Math.round(unverifiedMs / 1000))}s claimed offline, ` +
        `${String(Math.round(offlineGrantedMs / 1000))}s granted, ` +
        `${String(Math.round(verifiedMs / 1000))}s verified by uptime since boot`;
    } else {
      // Same boot. Uptime bounds the gap, so nothing here is offline time — the
      // machine was up throughout and uptime proves it.
      const uptimeGapMs = (uptimeNow - anchor.lastUptimeSeconds) * 1000;
      grantedMs = Math.max(0, Math.min(wallGapMs, uptimeGapMs));
      if (transition === 'identity-changed-without-reboot') {
        kind = 'clock-drift';
        note =
          'the boot identity moved but uptime did not, so the wall clock was ' +
          'changed on a machine that never went down; credited as the same boot, ' +
          'bounded by uptime, and nothing drawn from the offline budget';
      } else {
        kind = 'service-restart';
        note = 'same boot: the service was not running but the machine was up';
      }
    }

    const next: ResetAnchor = {
      ...anchor,
      creditedMs: anchor.creditedMs + grantedMs,
      offlineCreditedMs: anchor.offlineCreditedMs + offlineGrantedMs,
      lastWall: wallNow,
      lastUptimeSeconds: uptimeNow,
      bootId,
    };

    // A nothing-for-nothing same-boot entry on every single service start would
    // bury the entries that matter. A refusal — a large claim granted nothing —
    // is exactly what does matter, so that is kept.
    const worthRecording =
      grantedMs !== 0 ||
      offlineGrantedMs !== 0 ||
      Math.abs(wallGapMs) > DRIFT_TOLERANCE_MS;
    if (worthRecording) {
      this.#record({
        kind,
        claimedMs: wallGapMs,
        grantedMs,
        offlineGrantedMs,
        offlineRemainingMs: Math.max(0, this.#offlineCapMs - next.offlineCreditedMs),
        atWallClock: wallNow,
        note,
      });
    }

    return next;
  }

  #record(grant: CreditGrant): void {
    this.#grants.push(grant);
    this.#onGrant?.(grant);
  }

  /** Reads and unseals the file, treating every failure as "not started". */
  #read(): ResetAnchor | null {
    const raw = this.#files.read(this.#path);
    if (raw === null || raw.trim() === '') {
      this.#notStarted = 'no reset has been started';
      return null;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.#notStarted = 'reset.json is not valid JSON; it reads as not started';
      return null;
    }

    if (!isSealedShape(parsed)) {
      this.#notStarted = 'reset.json has no integrity seal; it reads as not started';
      return null;
    }

    let payload: unknown;
    try {
      // A `ResetAnchor` has no policy in it, so there is nothing for the v1 → v2
      // transform to change. It still goes through `readSealed` so that a
      // countdown started by an older build is read rather than rejected:
      // rejecting it here would restart the 48 hours for anyone who updated
      // Cloak while waiting them out.
      payload = readSealed<unknown>(parsed, this.#key).payload;
    } catch (err) {
      // Fail open. A forged countdown is refused, and refusing it means
      // starting over — which can only ever make leaving take longer.
      this.#notStarted =
        err instanceof TamperedStateError
          ? `reset.json failed its seal (${err.message}); it reads as not started`
          : 'reset.json could not be read; it reads as not started';
      return null;
    }

    if (!isResetAnchor(payload)) {
      this.#notStarted = 'reset.json has an unexpected shape; it reads as not started';
      return null;
    }
    return payload;
  }

  #write(): void {
    if (this.#anchor === null) return;
    this.#files.write(this.#path, JSON.stringify(seal(this.#anchor, this.#key), null, 2));
    this.#lastWrittenMonotonic = this.#monotonic.nowMs();
  }
}

function progressOf(
  anchor: ResetAnchor,
  durationMs: number,
  offlineCapMs: number,
): ResetProgress {
  const creditedMs = Math.max(0, anchor.creditedMs);
  return {
    startedWall: anchor.startedWall,
    creditedMs,
    remainingMs: Math.max(0, durationMs - creditedMs),
    durationMs,
    fraction: durationMs === 0 ? 1 : Math.min(1, creditedMs / durationMs),
    complete: creditedMs >= durationMs,
    offlineCreditedMs: anchor.offlineCreditedMs,
    offlineRemainingMs: Math.max(0, offlineCapMs - anchor.offlineCreditedMs),
  };
}

function isResetAnchor(value: unknown): value is ResetAnchor {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    v['schemaVersion'] === RESET_SCHEMA_VERSION &&
    typeof v['startedWall'] === 'number' &&
    typeof v['creditedMs'] === 'number' &&
    typeof v['offlineCreditedMs'] === 'number' &&
    typeof v['lastWall'] === 'number' &&
    typeof v['lastUptimeSeconds'] === 'number' &&
    typeof v['bootId'] === 'string'
  );
}
