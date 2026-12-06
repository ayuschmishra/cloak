import { MINUTES_PER_DAY, localStampOf } from './schedule.js';

/**
 * Lock types (parity plan phase 10).
 *
 * Cold Turkey has seven. Five ship here — `timer`, `timeRange`, `delay`,
 * `schedule`, `password` — by owner decision 20 Sep 2026: `randomText` and
 * `restart` are deferred, not cancelled, to keep what this phase has to get
 * right in one pass smaller. See `PARITY_PLAN.md` §6 and §12 for the reasoning
 * and what reopening either later costs (one new arm on this union, one new
 * exit test — nothing below changes).
 *
 * A `LockSpec` is chosen when a policy is configured and frozen into it at
 * commit, exactly like `lockdown` or `breaks` — `canonicalize` hashes it and
 * `assertOperationPermitted` already refuses any edit once locked, so nothing
 * new was needed to make the choice immutable for the session's lifetime.
 *
 * ## What a lock type actually gates
 *
 * `password` is today's only behaviour, promoted to a named choice rather than
 * assumed: the stop code is the way out, whenever it is entered correctly.
 * The other four *replace* that for the session — choosing `timer` means
 * there is no code-based way out at all, not even a correct one, until the
 * session's own duration elapses.
 *
 * This is deliberately narrower than it could be. It governs the **everyday
 * door** only (design rule R1's stop code). The 48-hour master reset is not a
 * `WeakeningOperation`, is not part of `Policy`, and does not read this file —
 * every lock type is exactly as escapable via the reset as every other one,
 * which is what keeps this feature from being a way to violate R9 by picking
 * the right lock type.
 */

export type LockKind = 'password' | 'timer' | 'delay' | 'timeRange' | 'schedule';

/** 1 minute — Cold Turkey's own floor, and short enough to be worth having at all. */
export const DELAY_MIN_MS = 60_000;
/** 40 days — Cold Turkey's own ceiling. Long enough that R9's 48-hour reset is always the shorter wait. */
export const DELAY_MAX_MS = 40 * 24 * 60 * 60_000;

/** 15 minutes — Cold Turkey's own floor for how early a schedule lock starts refusing the code. */
export const LEAD_MIN_MS = 15 * 60_000;
/** 1 day — Cold Turkey's own ceiling for that lead-in, and the value every pre-existing schedule lock keeps. */
export const LEAD_MAX_MS = 24 * 60 * 60_000;

/**
 * A window of local time: which days, and which minutes of those days.
 * Shared shape between `timeRange` and `schedule` — see the module comment on
 * why they are still two `kind`s despite it, and `docs` on each for the
 * opposite polarity that makes them different locks rather than one.
 */
export interface LockWindow {
  /** 0 = Sunday. Never empty — see `validateLockSpec`. */
  readonly daysOfWeek: readonly number[];
  readonly startMinuteOfDay: number;
  /** See `ScheduleRule.endMinuteOfDay` — at or below start means the window crosses midnight. */
  readonly endMinuteOfDay: number;
}

export type LockSpec =
  | { readonly kind: 'password' }
  | { readonly kind: 'timer' }
  /** Correct code accepted any time, but only takes effect `delayMs` later — a cooling-off period, not a refusal. */
  | { readonly kind: 'delay'; readonly delayMs: number }
  /** The code is accepted **only inside** the window — a safe hour to let yourself out, refused the rest of the day. */
  | ({ readonly kind: 'timeRange' } & LockWindow)
  /**
   * The code is refused **inside** the window, and starting from `leadMs`
   * before it opens — the opposite polarity from `timeRange`. The window here
   * is a copy of the fields at the moment the lock was chosen, not a live
   * reference to a `ScheduleRule` by id: `Policy` is frozen and hashed at
   * commit, and a schedule edited or deleted after that must not be able to
   * reach into a session already running under it.
   *
   * `leadMs` is how far ahead of the block the door closes — Cold Turkey's
   * 15-minutes-to-a-day choice. It used to be a fixed 24 hours; every policy
   * sealed before this field existed is migrated to `LEAD_MAX_MS`, so the
   * old behaviour is preserved exactly.
   */
  | ({ readonly kind: 'schedule' } & LockWindow & { readonly leadMs: number });

export const DEFAULT_LOCK: LockSpec = Object.freeze({ kind: 'password' });

export interface LockIssue {
  readonly field: string;
  readonly message: string;
}

/** Checks a lock spec before its policy can be committed. */
export function validateLockSpec(lock: LockSpec): readonly LockIssue[] {
  const issues: LockIssue[] = [];
  const bad = (field: string, message: string): void => {
    issues.push({ field, message });
  };

  if (lock.kind === 'delay') {
    if (!Number.isFinite(lock.delayMs) || lock.delayMs < DELAY_MIN_MS) {
      bad('lock.delayMs', 'A delay lock must be at least one minute.');
    } else if (lock.delayMs > DELAY_MAX_MS) {
      bad('lock.delayMs', 'A delay lock cannot exceed 40 days.');
    }
  }

  if (lock.kind === 'timeRange' || lock.kind === 'schedule') {
    for (const [field, value] of [
      ['startMinuteOfDay', lock.startMinuteOfDay],
      ['endMinuteOfDay', lock.endMinuteOfDay],
    ] as const) {
      if (!Number.isInteger(value) || value < 0 || value >= MINUTES_PER_DAY) {
        bad(`lock.${field}`, 'A time must be a whole number of minutes within one day.');
      }
    }
    if (lock.startMinuteOfDay === lock.endMinuteOfDay) {
      bad(
        'lock.endMinuteOfDay',
        'A window that starts and ends at the same minute is empty.',
      );
    }
    if (lock.daysOfWeek.length === 0) {
      bad('lock.daysOfWeek', 'Pick at least one day of the week.');
    } else if (lock.daysOfWeek.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      bad('lock.daysOfWeek', 'Days of the week must be 0 (Sunday) through 6 (Saturday).');
    }
  }

  if (lock.kind === 'schedule') {
    if (!Number.isFinite(lock.leadMs) || lock.leadMs < LEAD_MIN_MS) {
      bad(
        'lock.leadMs',
        'A schedule lock must close the door at least 15 minutes ahead.',
      );
    } else if (lock.leadMs > LEAD_MAX_MS) {
      bad('lock.leadMs', 'A schedule lock cannot close the door more than a day ahead.');
    }
  }

  return issues;
}

/** How long a window lasts today, handling the midnight wrap — mirrors `windowLengthMs`. */
function windowLengthMs(w: LockWindow): number {
  const minutes =
    (w.endMinuteOfDay - w.startMinuteOfDay + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return minutes * 60_000;
}

/**
 * Is `nowWallClock` inside this window, on a day the window applies to?
 *
 * Pure and self-contained, like `schedule.ts`'s `occurrenceAt` it is modelled
 * on — but simpler, because a lock's window does not need an occurrence key
 * or a missed-fire policy. It only ever answers "is it open right now".
 */
function isInsideWindow(w: LockWindow, nowWallClock: number): boolean {
  const lengthMs = windowLengthMs(w);
  if (lengthMs <= 0) return false;

  const now = localStampOf(nowWallClock);
  const wraps = w.endMinuteOfDay <= w.startMinuteOfDay;
  const subMinuteMs = ((nowWallClock % 60_000) + 60_000) % 60_000;

  const candidates: { dayOfWeek: number; startedMinutesAgo: number }[] = [
    { dayOfWeek: now.dayOfWeek, startedMinutesAgo: now.minuteOfDay - w.startMinuteOfDay },
  ];
  if (wraps) {
    candidates.push({
      dayOfWeek: (now.dayOfWeek + 6) % 7,
      startedMinutesAgo: now.minuteOfDay + MINUTES_PER_DAY - w.startMinuteOfDay,
    });
  }

  for (const c of candidates) {
    if (c.startedMinutesAgo < 0) continue;
    const elapsedMs = c.startedMinutesAgo * 60_000 + subMinuteMs;
    if (elapsedMs >= lengthMs) continue;
    if (!w.daysOfWeek.includes(c.dayOfWeek)) continue;
    return true;
  }
  return false;
}

/** Milliseconds until this window next opens, searching up to 8 days ahead. */
function msUntilWindowOpens(w: LockWindow, fromWallClock: number): number | null {
  if (isInsideWindow(w, fromWallClock)) return 0;
  for (let dayOffset = 0; dayOffset <= 8; dayOffset++) {
    const probe = new Date(fromWallClock);
    probe.setDate(probe.getDate() + dayOffset);
    const stamp = localStampOf(probe.getTime());
    if (!w.daysOfWeek.includes(stamp.dayOfWeek)) continue;
    probe.setHours(Math.floor(w.startMinuteOfDay / 60), w.startMinuteOfDay % 60, 0, 0);
    if (probe.getTime() >= fromWallClock) return probe.getTime() - fromWallClock;
  }
  return null;
}

/**
 * May a code-based stop even be *attempted* right now?
 *
 * The gate `endWithStopCode` checks before it ever looks at the code itself.
 * `delay` is deliberately absent from the false branches: attempting is
 * always allowed for it, because attempting is what arms the countdown —
 * whether it actually *ends* the session is a second, later question the
 * engine answers by timing the delay out, not this function.
 */
export function canAttemptStop(
  lock: LockSpec,
  nowWallClock: number,
): { readonly allowed: true } | { readonly allowed: false; readonly reason: string } {
  switch (lock.kind) {
    case 'password':
    case 'delay':
      return { allowed: true };
    case 'timer':
      return {
        allowed: false,
        reason:
          'This session is locked with a timer — there is no code that ends it early. ' +
          'It ends on its own when its time is up, or via the 48-hour reset.',
      };
    case 'timeRange':
      return isInsideWindow(lock, nowWallClock)
        ? { allowed: true }
        : {
            allowed: false,
            reason: 'The stop code only works during this session’s chosen time window.',
          };
    case 'schedule': {
      if (isInsideWindow(lock, nowWallClock)) {
        return {
          allowed: false,
          reason: 'The stop code is refused during this session’s protected block.',
        };
      }
      // The lead instant itself is inclusive — the boundary is already refused,
      // not the first moment after it.
      const msUntilOpen = msUntilWindowOpens(lock, nowWallClock);
      if (msUntilOpen !== null && msUntilOpen <= lock.leadMs) {
        return {
          allowed: false,
          reason:
            'The stop code is refused in the lead-up to this session’s protected block.',
        };
      }
      return { allowed: true };
    }
  }
}
