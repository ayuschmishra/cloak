import type { AutostartTrigger } from '@cloak/shared';

/**
 * Notices a sign-in or a wake from sleep, so the service can start the session
 * the user asked for then (`types/autostart.ts`).
 *
 * Pure: it is told the time and which sessions have a desktop, and says what,
 * if anything, just happened. The daemon does the asking and the starting.
 *
 * ## A sign-in
 *
 * A desktop session number appearing that was not there on the previous look.
 * The very first look has nothing to compare with, so someone already signed
 * in then is not a sign-in it saw happen — except within a few minutes of
 * boot, when an automatic sign-in can easily beat the service's first look.
 *
 * ## A wake
 *
 * The daemon looks every fifteen seconds. While the computer sleeps nothing
 * runs, so the first look after waking comes minutes or hours after the one
 * before it by the wall clock, whichever way Windows' tick counter treats
 * sleep. That gap, with a desktop still signed in, is a wake. A clock moved
 * forward by hand looks the same and starts the session the user asked for
 * on waking — the one false positive, and a harmless one; moving it back never
 * does. The gap is measured on every timer tick (`tick`), not only on looks
 * that succeeded, so a failed `tasklist` cannot fake one.
 */

/** Far longer than any ordinary gap between fifteen-second ticks, far shorter than a nap. */
export const WAKE_GAP_MS = 2 * 60_000;
/** How soon after boot a desktop found on the first look still counts as a sign-in. */
export const BOOT_GRACE_MS = 5 * 60_000;

export class AutostartWatcher {
  #known: ReadonlySet<number> | null = null;
  #lastTickWallClock: number | null = null;
  #wokeSinceLastLook = false;

  /** Forgets everything — when the feature is switched on, so it does not fire at once. */
  reset(): void {
    this.#known = null;
    this.#lastTickWallClock = null;
    this.#wokeSinceLastLook = false;
  }

  /** Every timer tick, whether or not the sessions can be read this time. */
  tick(nowWallClock: number): void {
    if (
      this.#lastTickWallClock !== null &&
      nowWallClock - this.#lastTickWallClock >= WAKE_GAP_MS
    ) {
      this.#wokeSinceLastLook = true;
    }
    this.#lastTickWallClock = nowWallClock;
  }

  /** A successful look. Returns what just happened, or null. */
  observe(input: {
    readonly sessions: readonly number[];
    readonly uptimeMs: number;
  }): AutostartTrigger | null {
    const current = new Set(input.sessions);
    const previous = this.#known;
    const woke = this.#wokeSinceLastLook;
    this.#known = current;
    this.#wokeSinceLastLook = false;

    if (previous === null) {
      return current.size > 0 && input.uptimeMs <= BOOT_GRACE_MS ? 'sign-in' : null;
    }
    for (const session of current) {
      if (!previous.has(session)) return 'sign-in';
    }
    return woke && current.size > 0 ? 'wake' : null;
  }
}
