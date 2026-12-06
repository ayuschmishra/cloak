import { localStampOf, weekStartOf, type FirstDayOfWeek } from '@cloak/shared';

/**
 * The statistics screen's date ranges — Cold Turkey's "This week, Last week,
 * This month, Last month, Last 7 days, Last 30 days, These dates".
 *
 * Every range is `[from, until)` in wall-clock milliseconds, built by stepping
 * whole local days (`setDate`) rather than adding `n * 24h`, so a range across
 * a clock change still starts and ends at local midnight. Pure, and computed
 * from the service's idea of "now" rather than the window's.
 */

export type RangePreset =
  | 'this-week'
  | 'last-week'
  | 'this-month'
  | 'last-month'
  | 'last-7'
  | 'last-30'
  | 'custom';

export const RANGE_PRESETS: readonly { value: RangePreset; label: string }[] = [
  { value: 'this-week', label: 'This week' },
  { value: 'last-week', label: 'Last week' },
  { value: 'this-month', label: 'This month' },
  { value: 'last-month', label: 'Last month' },
  { value: 'last-7', label: 'Last 7 days' },
  { value: 'last-30', label: 'Last 30 days' },
  { value: 'custom', label: 'These dates' },
];

export interface DateRange {
  readonly fromWallClock: number;
  readonly untilWallClock: number;
}

function midnight(wallClock: number): Date {
  const d = new Date(wallClock);
  d.setHours(0, 0, 0, 0);
  return d;
}

function addDays(d: Date, days: number): Date {
  const out = new Date(d);
  out.setDate(out.getDate() + days);
  out.setHours(0, 0, 0, 0);
  return out;
}

/** `YYYY-MM-DD` → local midnight, or null when it is not a real date. */
export function parseLocalDate(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (m === null) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // `new Date(2026, 1, 31)` quietly becomes 3 March; a date that moved is not one.
  return localStampOf(d.getTime()).date === text ? d.getTime() : null;
}

/** Local `YYYY-MM-DD` of an instant, for a date field. */
export function localDateOf(wallClock: number): string {
  return localStampOf(wallClock).date;
}

/**
 * The range a preset means at `now`. For `custom`, the two dates are both
 * included; null when either is not a real date or they are in the wrong order.
 */
export function rangeFor(
  preset: RangePreset,
  now: number,
  firstDay: FirstDayOfWeek,
  custom: { readonly from: string; readonly to: string } = { from: '', to: '' },
): DateRange | null {
  const today = midnight(now);
  switch (preset) {
    case 'this-week': {
      const start = new Date(weekStartOf(now, firstDay));
      return {
        fromWallClock: start.getTime(),
        untilWallClock: addDays(start, 7).getTime(),
      };
    }
    case 'last-week': {
      const thisWeek = new Date(weekStartOf(now, firstDay));
      return {
        fromWallClock: addDays(thisWeek, -7).getTime(),
        untilWallClock: thisWeek.getTime(),
      };
    }
    case 'this-month': {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      const next = new Date(today.getFullYear(), today.getMonth() + 1, 1);
      return { fromWallClock: start.getTime(), untilWallClock: next.getTime() };
    }
    case 'last-month': {
      const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const end = new Date(today.getFullYear(), today.getMonth(), 1);
      return { fromWallClock: start.getTime(), untilWallClock: end.getTime() };
    }
    case 'last-7':
      return {
        fromWallClock: addDays(today, -6).getTime(),
        untilWallClock: addDays(today, 1).getTime(),
      };
    case 'last-30':
      return {
        fromWallClock: addDays(today, -29).getTime(),
        untilWallClock: addDays(today, 1).getTime(),
      };
    case 'custom': {
      const from = parseLocalDate(custom.from);
      const to = parseLocalDate(custom.to);
      if (from === null || to === null || to < from) return null;
      return { fromWallClock: from, untilWallClock: addDays(new Date(to), 1).getTime() };
    }
  }
}

/** Short names, Sunday first — `Date.getDay()` order. */
export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** Day numbers (0 = Sunday) in the order a week starting on `firstDay` lists them. */
export function weekdayOrder(firstDay: FirstDayOfWeek): readonly number[] {
  return Array.from({ length: 7 }, (_, i) => (firstDay + i) % 7);
}

/** `Mon`…`Sun` for a Monday-first week, `Sun`…`Sat` for a Sunday-first one. */
export function weekdayLabels(firstDay: FirstDayOfWeek): readonly string[] {
  return weekdayOrder(firstDay).map((d) => WEEKDAY_SHORT[d] ?? '');
}

/** Which bar of the week is today. */
export function todayIndex(now: number, firstDay: FirstDayOfWeek): number {
  return (new Date(now).getDay() - firstDay + 7) % 7;
}
