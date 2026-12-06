/**
 * The only sanctioned reader of the system wall clock.
 *
 * `Date.now()` is banned everywhere else by an ESLint rule, because a focus timer
 * that trusts the wall clock ends the moment the user changes it (blueprint §15).
 * Wall-clock values are for *display and history* — "this session started at 10:00" —
 * never for measuring how much of a session has elapsed. That is `MonotonicClock`'s job.
 */
export interface WallClock {
  /** Milliseconds since the Unix epoch, per the operating system. */
  now(): number;
}

export const systemWallClock: WallClock = {
  now: () => Date.now(),
};

/** A wall clock the tests drive by hand, including jumping it around. */
export class FakeWallClock implements WallClock {
  #now: number;
  constructor(start = 1_700_000_000_000) {
    this.#now = start;
  }
  now(): number {
    return this.#now;
  }
  advance(ms: number): void {
    this.#now += ms;
  }
  /** Simulates the user setting the system clock. */
  jumpTo(ms: number): void {
    this.#now = ms;
  }
}
