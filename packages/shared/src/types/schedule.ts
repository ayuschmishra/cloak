/**
 * Recurring and one-shot session schedules (blueprint §12).
 *
 * ## Why this is the one place the wall clock is trusted
 *
 * Everywhere else in Cloak the system clock is treated as hostile input: elapsed
 * time comes from a monotonic counter, break credit is the stingier of two
 * clocks, and the emergency hold cannot be shortened by opening the date and time
 * settings. A *schedule* is different in kind. "Every weekday at nine" is a
 * statement about the calendar, and there is no monotonic answer to "is it nine
 * o'clock yet". So schedules read the wall clock, deliberately, and the boundary
 * is worth stating plainly:
 *
 *   Moving the system clock can make a scheduled session start early, late, or
 *   not at all. It cannot shorten a session that has already started.
 *
 * That is the honest trade. Once a schedule fires, the session it creates is
 * measured by the same tamper-resistant machinery as any other, so the worst a
 * clock change can do is skip a block you asked for — never escape one you are in.
 *
 * ## Local time, not UTC
 *
 * A rule is written in *local* time, because that is what people mean: "nine in
 * the morning" follows you across a daylight-saving boundary rather than becoming
 * eight. Everything here therefore converts a wall-clock instant into local
 * fields and compares minute-of-day, which is what makes the DST cases below fall
 * out correctly instead of needing special cases.
 */

/** Minutes in a day. Named because it appears in every wrap-around calculation. */
export const MINUTES_PER_DAY = 1440;

export interface ScheduleRule {
  readonly id: string;
  readonly enabled: boolean;
  readonly profileId: string;
  /** 0 = Sunday. Empty means one-shot on `date`. */
  readonly daysOfWeek: readonly number[];
  readonly startMinuteOfDay: number;
  /**
   * End of the window, also local minute-of-day.
   *
   * A value at or below `startMinuteOfDay` means the window crosses midnight —
   * `22:00–02:00` is four hours, not a negative one. Evening blocks that run past
   * midnight are an ordinary thing to want, and rejecting them would push people
   * into two rules that do not quite join up.
   */
  readonly endMinuteOfDay: number;
  /** `YYYY-MM-DD` for a one-shot. Null for a recurring rule. */
  readonly date: string | null;
  readonly label: string;
}

/** How long the window lasts, handling the midnight wrap. */
export function windowLengthMs(rule: ScheduleRule): number {
  const minutes =
    (rule.endMinuteOfDay - rule.startMinuteOfDay + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  // A rule whose start and end are the same minute is a zero-length window rather
  // than a 24-hour one. Validation rejects it; this keeps the arithmetic honest
  // for anything that slips past.
  return minutes * 60_000;
}

/** Local calendar fields of a wall-clock instant. */
export interface LocalStamp {
  readonly year: number;
  /** 1–12. */
  readonly month: number;
  /** 1–31. */
  readonly day: number;
  readonly minuteOfDay: number;
  /** 0 = Sunday. */
  readonly dayOfWeek: number;
  /** `YYYY-MM-DD`, in local time. */
  readonly date: string;
}

/**
 * Reads a wall-clock instant as local calendar fields.
 *
 * `Date` is used purely as a calendar here — it is handed a value rather than
 * asked for the time, which is why this does not trip the `Date.now()` ban. The
 * ban is about *sources* of time, and this is a formatter.
 */
export function localStampOf(wallClock: number): LocalStamp {
  const d = new Date(wallClock);
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const day = d.getDate();
  return {
    year,
    month,
    day,
    minuteOfDay: d.getHours() * 60 + d.getMinutes(),
    dayOfWeek: d.getDay(),
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/** The local date `days` before `stamp`, as `YYYY-MM-DD`. */
export function dateShifted(wallClock: number, days: number): string {
  const d = new Date(wallClock);
  d.setDate(d.getDate() + days);
  return localStampOf(d.getTime()).date;
}

/**
 * Identifies one firing of one rule.
 *
 * `<ruleId>@<local start date>` — and it is the *start* date even for a window
 * that runs past midnight, so the 22:00–02:00 block on Friday stays one
 * occurrence rather than becoming two.
 *
 * This key is what makes double-firing structurally impossible, and it is why
 * the autumn daylight-saving case needs no special handling. When the clocks go
 * back, 01:30 local happens twice — but both instants land on the same local
 * date, so both produce the same key, and the second one is recognised as
 * already fired.
 */
export function occurrenceKey(ruleId: string, startDate: string): string {
  return `${ruleId}@${startDate}`;
}

/** A rule that should be running right now, and how much of its window is left. */
export interface DueOccurrence {
  readonly rule: ScheduleRule;
  readonly key: string;
  /** Milliseconds from now to the end of the window. */
  readonly remainingMs: number;
  /** True when the start was missed and this is a partial window. */
  readonly late: boolean;
}

/**
 * Is this rule's window open at `nowWallClock`, and if so, which occurrence?
 *
 * Returns null when the rule is disabled, when today is not one of its days, or
 * when the window is closed. Nothing here decides whether to *act* — that is the
 * scheduler's job, and it has to weigh the missed-fire policy first.
 */
export function occurrenceAt(
  rule: ScheduleRule,
  nowWallClock: number,
): DueOccurrence | null {
  if (!rule.enabled) return null;
  const lengthMs = windowLengthMs(rule);
  if (lengthMs <= 0) return null;

  const now = localStampOf(nowWallClock);
  const wraps = rule.endMinuteOfDay <= rule.startMinuteOfDay;

  // Two candidate start days: today, and — for a window that crosses midnight —
  // yesterday, whose window may still be open in the small hours.
  const candidates: { startDate: string; startedMinutesAgo: number }[] = [
    { startDate: now.date, startedMinutesAgo: now.minuteOfDay - rule.startMinuteOfDay },
  ];
  if (wraps) {
    candidates.push({
      startDate: dateShifted(nowWallClock, -1),
      startedMinutesAgo: now.minuteOfDay + MINUTES_PER_DAY - rule.startMinuteOfDay,
    });
  }

  // Seconds within the current minute, which `minuteOfDay` necessarily drops.
  // Every timezone in use has a whole-minute offset from UTC, so the sub-minute
  // part of an instant is the same in local time as it is in UTC. Without this
  // the "is enough of the window left" boundary would only be accurate to a
  // minute, and a block could start with four seconds left believing it had five
  // minutes.
  const subMinuteMs = ((nowWallClock % 60_000) + 60_000) % 60_000;

  for (const candidate of candidates) {
    if (candidate.startedMinutesAgo < 0) continue;
    const elapsedMs = candidate.startedMinutesAgo * 60_000 + subMinuteMs;
    if (elapsedMs >= lengthMs) continue;
    if (!appliesOn(rule, candidate.startDate)) continue;
    return {
      rule,
      key: occurrenceKey(rule.id, candidate.startDate),
      remainingMs: lengthMs - elapsedMs,
      // "Late" means the service was not watching when the window opened. One
      // minute of slack absorbs an ordinary tick, so a punctual start is not
      // reported as a missed one.
      late: elapsedMs > 60_000,
    };
  }
  return null;
}

/** Does this rule cover the given local date? */
export function appliesOn(rule: ScheduleRule, date: string): boolean {
  if (rule.daysOfWeek.length === 0) return rule.date === date;
  const dayOfWeek = dayOfWeekOf(date);
  return dayOfWeek !== null && rule.daysOfWeek.includes(dayOfWeek);
}

/** 0–6 for a `YYYY-MM-DD` string, or null if it is not one. */
export function dayOfWeekOf(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return null;
  const [, y, m, d] = match;
  if (y === undefined || m === undefined || d === undefined) return null;
  // Constructed as local midnight, so the weekday matches what the user sees on
  // their own calendar rather than UTC's.
  const at = new Date(Number(y), Number(m) - 1, Number(d));
  return Number.isNaN(at.getTime()) ? null : at.getDay();
}

/**
 * The next instant this rule will open, at or after `fromWallClock`.
 *
 * Used only for display — "next fires Monday 09:00" — so it is allowed to be a
 * best effort. It walks forward a day at a time and gives up after a fortnight,
 * which is long enough for any weekly rule and short enough not to spin on a
 * one-shot whose date has passed.
 */
export function nextFireAt(rule: ScheduleRule, fromWallClock: number): number | null {
  if (!rule.enabled || windowLengthMs(rule) <= 0) return null;

  for (let dayOffset = 0; dayOffset <= 14; dayOffset++) {
    const probe = new Date(fromWallClock);
    probe.setDate(probe.getDate() + dayOffset);
    const date = localStampOf(probe.getTime()).date;
    if (!appliesOn(rule, date)) continue;

    // Built from local calendar fields, so the result is correct across a
    // daylight-saving boundary: `new Date(y, m, d, h, min)` resolves in local
    // time, which is the whole point of writing rules in local time.
    probe.setHours(
      Math.floor(rule.startMinuteOfDay / 60),
      rule.startMinuteOfDay % 60,
      0,
      0,
    );
    if (probe.getTime() >= fromWallClock) return probe.getTime();

    // Today's start has passed, but the window may still be open — in which case
    // "next" is now.
    if (occurrenceAt(rule, fromWallClock) !== null) return fromWallClock;
  }
  return null;
}

export interface ScheduleIssue {
  readonly field: string;
  readonly message: string;
}

/** Checks a rule before it can be saved. */
export function validateSchedule(rule: ScheduleRule): readonly ScheduleIssue[] {
  const issues: ScheduleIssue[] = [];
  const bad = (field: string, message: string): void => {
    issues.push({ field, message });
  };

  for (const [field, value] of [
    ['startMinuteOfDay', rule.startMinuteOfDay],
    ['endMinuteOfDay', rule.endMinuteOfDay],
  ] as const) {
    if (!Number.isInteger(value) || value < 0 || value >= MINUTES_PER_DAY) {
      bad(field, 'A time must be a whole number of minutes within one day.');
    }
  }
  if (rule.startMinuteOfDay === rule.endMinuteOfDay) {
    bad('endMinuteOfDay', 'A block that starts and ends at the same minute is empty.');
  }
  if (rule.daysOfWeek.length === 0) {
    if (rule.date === null || dayOfWeekOf(rule.date) === null) {
      bad('date', 'Pick at least one day of the week, or a date for a one-off block.');
    }
  } else if (rule.daysOfWeek.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    bad('daysOfWeek', 'Days of the week must be 0 (Sunday) through 6 (Saturday).');
  }
  if (rule.profileId.trim() === '') {
    bad('profileId', 'A schedule needs a profile to start.');
  }
  return issues;
}
