import { afterAll, describe, expect, it } from 'vitest';
import {
  localDateOf,
  parseLocalDate,
  rangeFor,
  todayIndex,
  weekdayLabels,
  weekdayOrder,
} from './ranges.js';

/** London, so the spring and autumn clock changes are real here. See `stats.test.ts`. */
const ORIGINAL_TZ = process.env['TZ'];
process.env['TZ'] = 'Europe/London';
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env['TZ'];
  else process.env['TZ'] = ORIGINAL_TZ;
});

const at = (y: number, m: number, d: number, h = 0, min = 0): number =>
  new Date(y, m - 1, d, h, min).getTime();

// Wednesday 11 June 2025, mid-afternoon.
const NOW = at(2025, 6, 11, 15, 30);

describe('the preset ranges', () => {
  it('this week and last week follow the first day of the week', () => {
    expect(rangeFor('this-week', NOW, 1)).toEqual({
      fromWallClock: at(2025, 6, 9),
      untilWallClock: at(2025, 6, 16),
    });
    expect(rangeFor('this-week', NOW, 0)?.fromWallClock).toBe(at(2025, 6, 8));
    expect(rangeFor('this-week', NOW, 6)?.fromWallClock).toBe(at(2025, 6, 7));
    expect(rangeFor('last-week', NOW, 1)).toEqual({
      fromWallClock: at(2025, 6, 2),
      untilWallClock: at(2025, 6, 9),
    });
  });

  it('this month and last month are calendar months, whatever their length', () => {
    expect(rangeFor('this-month', NOW, 1)).toEqual({
      fromWallClock: at(2025, 6, 1),
      untilWallClock: at(2025, 7, 1),
    });
    expect(rangeFor('last-month', NOW, 1)).toEqual({
      fromWallClock: at(2025, 5, 1),
      untilWallClock: at(2025, 6, 1),
    });
    // January's "last month" is the previous December.
    expect(rangeFor('last-month', at(2025, 1, 10), 1)).toEqual({
      fromWallClock: at(2024, 12, 1),
      untilWallClock: at(2025, 1, 1),
    });
  });

  it('last 7 and last 30 days include today', () => {
    expect(rangeFor('last-7', NOW, 1)).toEqual({
      fromWallClock: at(2025, 6, 5),
      untilWallClock: at(2025, 6, 12),
    });
    expect(rangeFor('last-30', NOW, 1)?.fromWallClock).toBe(at(2025, 5, 13));
  });

  it('stays on local midnights across the spring clock change', () => {
    // Clocks go forward on Sunday 30 March 2025.
    const r = rangeFor('last-7', at(2025, 4, 2, 12), 1);
    expect(r?.fromWallClock).toBe(at(2025, 3, 27));
    expect(r?.untilWallClock).toBe(at(2025, 4, 3));
  });
});

describe('a range of chosen dates', () => {
  it('includes both dates', () => {
    expect(rangeFor('custom', NOW, 1, { from: '2025-06-02', to: '2025-06-04' })).toEqual({
      fromWallClock: at(2025, 6, 2),
      untilWallClock: at(2025, 6, 5),
    });
  });

  it('is nothing when a date is missing, not real, or the order is backwards', () => {
    expect(rangeFor('custom', NOW, 1, { from: '', to: '2025-06-04' })).toBeNull();
    expect(
      rangeFor('custom', NOW, 1, { from: '2025-02-30', to: '2025-03-04' }),
    ).toBeNull();
    expect(
      rangeFor('custom', NOW, 1, { from: '2025-06-05', to: '2025-06-04' }),
    ).toBeNull();
  });

  it('round-trips a date field', () => {
    expect(parseLocalDate('2025-06-11')).toBe(at(2025, 6, 11));
    expect(localDateOf(NOW)).toBe('2025-06-11');
    expect(parseLocalDate('11/06/2025')).toBeNull();
  });
});

describe('the days of the week, in order', () => {
  it('lists them from the first day', () => {
    expect(weekdayLabels(1)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(weekdayLabels(0)).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);
    expect(weekdayOrder(6)).toEqual([6, 0, 1, 2, 3, 4, 5]);
  });

  it('finds today in that order', () => {
    // NOW is a Wednesday.
    expect(todayIndex(NOW, 1)).toBe(2);
    expect(todayIndex(NOW, 0)).toBe(3);
    expect(todayIndex(NOW, 6)).toBe(4);
    // And a Sunday ends a Monday-first week rather than starting it.
    expect(todayIndex(at(2025, 6, 15, 9), 1)).toBe(6);
  });
});
