import { occurrenceAt, type DueOccurrence, type ScheduleRule } from '@cloak/shared';
import type { WallClock } from '../clock/wall-clock.js';

/**
 * Decides when a scheduled session should start.
 *
 * It lives in the core and is driven from the service tick, which is the whole
 * point: a block set for nine in the morning has to fire whether or not anybody
 * has opened the application. Design rule R8 again — the interface is a viewer.
 *
 * This class decides and remembers; it does not start anything. The daemon
 * resolves the profile and calls the engine. Keeping the decision separate from
 * the action is what makes every branch below testable without a session store,
 * an enforcer, or a machine to lock down.
 *
 * ## The missed-fire policy
 *
 * A laptop is asleep far more often than a scheduler is running, so "the window
 * opened while we were not watching" is the normal case rather than the
 * exception. On waking:
 *
 *   • more than five minutes of the window left → start, with the remainder
 *   • less than that → skip, and say so in the log
 *
 * The threshold exists because a two-minute focus session is worse than none: it
 * applies enforcement, warms up every adapter, and ends before the machine has
 * settled. Five minutes is the blueprint's figure.
 *
 * ## Why an occurrence can only fire once
 *
 * Each firing is identified by `<ruleId>@<local start date>`, and handled keys are
 * remembered across restarts. That is what stops a rule re-firing every second
 * for the whole length of its window, and it is also — for free — what handles
 * the autumn daylight-saving hour that happens twice: both passes produce the
 * same key.
 */

/** How much of a window must remain for a late start to be worth making. */
export const MINIMUM_WINDOW_MS = 5 * 60_000;

/** Handled keys older than this are forgotten, so the set cannot grow for ever. */
const REMEMBER_DAYS = 7;

export type ScheduleAction =
  | {
      readonly action: 'start';
      readonly rule: ScheduleRule;
      readonly key: string;
      /** What is left of the window, which is the session's length. */
      readonly durationMs: number;
      readonly late: boolean;
      readonly reason: string;
    }
  | {
      readonly action: 'skip';
      readonly rule: ScheduleRule;
      readonly key: string;
      readonly reason: string;
    };

export interface SchedulerOptions {
  readonly wall: WallClock;
  /** Occurrence keys already dealt with, from disk. */
  readonly handled?: readonly string[] | undefined;
  readonly minimumWindowMs?: number | undefined;
}

export class Scheduler {
  readonly #wall: WallClock;
  readonly #minimumWindowMs: number;
  #handled: Set<string>;

  constructor(options: SchedulerOptions) {
    this.#wall = options.wall;
    this.#minimumWindowMs = options.minimumWindowMs ?? MINIMUM_WINDOW_MS;
    this.#handled = new Set(options.handled ?? []);
  }

  /** The handled-occurrence set, for persisting. */
  handled(): readonly string[] {
    return [...this.#handled];
  }

  /** True once this occurrence has been started or deliberately skipped. */
  isHandled(key: string): boolean {
    return this.#handled.has(key);
  }

  /**
   * What should happen right now.
   *
   * `busy` is whether a session is already running. A schedule that comes due
   * mid-session is skipped rather than queued: you are already focusing, and a
   * session that silently replaced the one you chose would be the interface
   * taking a decision that is not its to take.
   *
   * Returns at most one action — the first rule whose window is open. Two rules
   * overlapping is a configuration the user can make and only one session can
   * exist, so picking the first in order is a rule they can predict.
   */
  evaluate(rules: readonly ScheduleRule[], busy: boolean): ScheduleAction | null {
    const now = this.#wall.now();
    for (const rule of rules) {
      const due: DueOccurrence | null = occurrenceAt(rule, now);
      if (due === null) continue;
      if (this.#handled.has(due.key)) continue;

      if (busy) {
        return {
          action: 'skip',
          rule,
          key: due.key,
          reason: 'a session was already running when this block came due',
        };
      }
      if (due.late && due.remainingMs < this.#minimumWindowMs) {
        return {
          action: 'skip',
          rule,
          key: due.key,
          reason: `only ${String(Math.round(due.remainingMs / 60_000))} minutes of the block were left`,
        };
      }
      return {
        action: 'start',
        rule,
        key: due.key,
        durationMs: due.remainingMs,
        late: due.late,
        reason: due.late
          ? `started late with ${String(Math.round(due.remainingMs / 60_000))} minutes of the block remaining`
          : 'started on time',
      };
    }
    return null;
  }

  /**
   * Records an occurrence as dealt with.
   *
   * Called *before* the session is started, deliberately. Crashing between the
   * two loses one scheduled start; crashing the other way round would leave an
   * occurrence that starts a session, ends, and starts again — for the rest of
   * its window. Losing a block beats a session that will not stay ended, which
   * is the same ordering design rule R3 uses for enforcement.
   */
  markHandled(key: string): void {
    this.#handled.add(key);
  }

  /**
   * Forgets occurrences older than a week.
   *
   * The set is persisted, so without this it grows by one entry per firing for
   * the life of the install. A week is far longer than any window and far shorter
   * than for ever.
   */
  prune(): number {
    const cutoff = new Date(this.#wall.now());
    cutoff.setDate(cutoff.getDate() - REMEMBER_DAYS);
    const cutoffDate = isoDate(cutoff);
    const kept = new Set<string>();
    for (const key of this.#handled) {
      const date = key.slice(key.lastIndexOf('@') + 1);
      // An unparseable key is kept rather than dropped: forgetting one wrongly
      // means a session that fires twice, which is worse than a stale entry.
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= cutoffDate) kept.add(key);
    }
    const dropped = this.#handled.size - kept.size;
    this.#handled = kept;
    return dropped;
  }
}

function isoDate(d: Date): string {
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
