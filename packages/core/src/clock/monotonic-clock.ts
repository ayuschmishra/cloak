import { uptime as osUptime } from 'node:os';

/**
 * Clock-tamper resistance (blueprint §15).
 *
 * A focus timer that trusts `Date.now()` ends the moment the user opens the date
 * and time settings. Cloak therefore measures elapsed time from sources the user
 * cannot move, and treats the wall clock as untrusted input.
 */

/** A counter that only ever moves forward, unrelated to the calendar. */
export interface MonotonicClock {
  /** Milliseconds since an arbitrary fixed point in this process's life. */
  nowMs(): number;
}

/** Seconds the machine has been up. Independent of the wall clock. */
export interface UptimeSource {
  uptimeSeconds(): number;
}

export const systemMonotonicClock: MonotonicClock = {
  // hrtime is backed by the platform's high-resolution counter and is unaffected
  // by anything the user can change in the settings app.
  nowMs: () => Number(process.hrtime.bigint() / 1_000_000n),
};

/**
 * The real uptime source, in one place.
 *
 * `boot-id.ts`, the session engine and the service each had their own two-line
 * copy of this until phase 8.4 wanted a fourth. Four identical literals is how a
 * fake in one of them silently stops applying to the others.
 */
export const systemUptimeSource: UptimeSource = {
  uptimeSeconds: () => osUptime(),
};

export class FakeMonotonicClock implements MonotonicClock {
  #now: number;
  constructor(start = 0) {
    this.#now = start;
  }
  nowMs(): number {
    return this.#now;
  }
  advance(ms: number): void {
    if (ms < 0) throw new Error('a monotonic clock cannot go backwards');
    this.#now += ms;
  }
}

export class FakeUptimeSource implements UptimeSource {
  #seconds: number;
  constructor(start = 3600) {
    this.#seconds = start;
  }
  uptimeSeconds(): number {
    return this.#seconds;
  }
  advance(seconds: number): void {
    this.#seconds += seconds;
  }
  /** Simulates a reboot: uptime restarts from zero. */
  reboot(): void {
    this.#seconds = 0;
  }
}

/** Why the tracker distrusted the wall clock on a given tick. */
export type ClockAnomalyKind =
  'wall-clock-moved-backward' | 'wall-clock-jumped-forward' | 'offline-gap-unverifiable';

export interface ClockAnomaly {
  readonly kind: ClockAnomalyKind;
  /** What the wall clock claimed had passed, in ms. */
  readonly wallDeltaMs: number;
  /** What the trusted source measured, in ms. */
  readonly trustedDeltaMs: number;
  readonly atWallClock: number;
}

/** Persisted between runs so elapsed time survives a restart or a reboot. */
export interface ElapsedAnchor {
  readonly elapsedMs: number;
  readonly wallClock: number;
  readonly uptimeSeconds: number;
  readonly monotonicMs: number;
}

/** Wall and monotonic readings may disagree by this much before it is suspicious. */
const DRIFT_TOLERANCE_MS = 5_000;

/**
 * Accumulates how much of a session has actually been used.
 *
 * Two rules, and the whole design follows from them:
 *
 *  1. **While the service is running**, elapsed time comes from the monotonic
 *     counter only. The wall clock is compared against it purely to notice
 *     tampering; it never contributes to the total.
 *
 *  2. **Across a gap** — the service was stopped, the machine slept or rebooted —
 *     the credit given is `min(wall-clock gap, uptime gap)`. Those two sources fail
 *     in opposite directions: winding the clock forward inflates the first but not
 *     the second, so the minimum stays honest. Winding it backward makes the first
 *     negative, and the credit becomes zero.
 *
 * When in doubt the tracker credits *less* time, so the session runs slightly long
 * rather than ending early. That is the fail-closed direction for a focus tool
 * (design rule R4): an unclear situation must not become a way out.
 */
export class ElapsedTracker {
  #elapsedMs: number;
  #lastMonotonic: number;
  #lastWall: number;
  #lastUptime: number;
  readonly #anomalies: ClockAnomaly[] = [];

  constructor(
    private readonly monotonic: MonotonicClock,
    private readonly wall: { now(): number },
    private readonly uptime: UptimeSource,
    startElapsedMs = 0,
  ) {
    this.#elapsedMs = startElapsedMs;
    this.#lastMonotonic = monotonic.nowMs();
    this.#lastWall = wall.now();
    this.#lastUptime = uptime.uptimeSeconds();
  }

  get elapsedMs(): number {
    return this.#elapsedMs;
  }

  get anomalies(): readonly ClockAnomaly[] {
    return this.#anomalies;
  }

  get anomalyCount(): number {
    return this.#anomalies.length;
  }

  /** The state to persist so a restart can pick up where this left off. */
  anchor(): ElapsedAnchor {
    return {
      elapsedMs: this.#elapsedMs,
      wallClock: this.#lastWall,
      uptimeSeconds: this.#lastUptime,
      monotonicMs: this.#lastMonotonic,
    };
  }

  /**
   * Advances elapsed time by however long has really passed since the last call.
   * Call this on a timer (the service uses 1s) and after any resume.
   */
  tick(): number {
    const mono = this.monotonic.nowMs();
    const wallNow = this.wall.now();
    const uptimeNow = this.uptime.uptimeSeconds();

    const monoDelta = Math.max(0, mono - this.#lastMonotonic);
    const wallDelta = wallNow - this.#lastWall;

    // The wall clock is only ever a witness here, never a source.
    if (wallDelta < -DRIFT_TOLERANCE_MS) {
      this.#record('wall-clock-moved-backward', wallDelta, monoDelta, wallNow);
    } else if (wallDelta - monoDelta > DRIFT_TOLERANCE_MS) {
      this.#record('wall-clock-jumped-forward', wallDelta, monoDelta, wallNow);
    }

    this.#elapsedMs += monoDelta;
    this.#lastMonotonic = mono;
    this.#lastWall = wallNow;
    this.#lastUptime = uptimeNow;
    return this.#elapsedMs;
  }

  /**
   * Rebuilds a tracker from a persisted anchor, crediting whatever time can be
   * proven to have passed while the service was not running.
   */
  static resume(
    anchor: ElapsedAnchor,
    monotonic: MonotonicClock,
    wall: { now(): number },
    uptime: UptimeSource,
  ): ElapsedTracker {
    const wallNow = wall.now();
    const uptimeNow = uptime.uptimeSeconds();

    const wallGapMs = wallNow - anchor.wallClock;
    const uptimeGapMs = (uptimeNow - anchor.uptimeSeconds) * 1000;

    const rebooted = uptimeNow < anchor.uptimeSeconds;

    let creditMs: number;
    let anomaly: ClockAnomalyKind | null = null;

    if (rebooted) {
      // Uptime restarted, so it cannot bound the gap. The wall clock is the only
      // witness left and it is not trustworthy on its own, so credit nothing:
      // rebooting must never shorten a session.
      creditMs = 0;
      anomaly = 'offline-gap-unverifiable';
    } else if (wallGapMs < 0) {
      // The clock was wound back. Credit nothing rather than negative time.
      creditMs = 0;
      anomaly = 'wall-clock-moved-backward';
    } else {
      // Two independent witnesses; the smaller one is the honest one.
      creditMs = Math.min(wallGapMs, Math.max(0, uptimeGapMs));
      if (wallGapMs - uptimeGapMs > DRIFT_TOLERANCE_MS) {
        anomaly = 'wall-clock-jumped-forward';
      }
    }

    const tracker = new ElapsedTracker(
      monotonic,
      wall,
      uptime,
      anchor.elapsedMs + creditMs,
    );
    if (anomaly !== null) {
      tracker.#record(anomaly, wallGapMs, creditMs, wallNow);
    }
    return tracker;
  }

  #record(
    kind: ClockAnomalyKind,
    wallDeltaMs: number,
    trustedDeltaMs: number,
    atWallClock: number,
  ): void {
    this.#anomalies.push({ kind, wallDeltaMs, trustedDeltaMs, atWallClock });
  }
}

/** Everything the UI needs to render a countdown. */
export interface SessionProgress {
  readonly elapsedMs: number;
  readonly remainingMs: number;
  readonly durationMs: number;
  readonly fraction: number;
  readonly expired: boolean;
}

export function progressFor(elapsedMs: number, durationMs: number): SessionProgress {
  const clampedElapsed = Math.max(0, Math.min(elapsedMs, durationMs));
  const remainingMs = Math.max(0, durationMs - elapsedMs);
  return {
    elapsedMs,
    remainingMs,
    durationMs,
    fraction: durationMs === 0 ? 1 : clampedElapsed / durationMs,
    expired: elapsedMs >= durationMs,
  };
}
