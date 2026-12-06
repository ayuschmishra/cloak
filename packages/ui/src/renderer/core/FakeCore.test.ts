import { afterAll, describe, expect, it } from 'vitest';
import { FakeCore } from './FakeCore.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

/**
 * The fake's statistics are views of one history, the way the service's are.
 *
 * Checked in two time zones because the week is a local-time question and the
 * fake's rows are placed relative to `NOW` in UTC: UTC is the CI container,
 * Kolkata is the machine this is developed on. Set at module scope, before any
 * `Date` is read, for the reason `stats.test.ts` gives.
 */
const ORIGINAL_TZ = process.env['TZ'];
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env['TZ'];
  else process.env['TZ'] = ORIGINAL_TZ;
});

describe.each(['UTC', 'Asia/Kolkata'])('the fake week, in %s', (tz) => {
  it('adds up to the figures the dashboard has always shown', async () => {
    process.env['TZ'] = tz;
    const week = await new FakeCore().request('stats.weekly', { weekStartWallClock: 0 });
    expect(week.byDay).toEqual([
      4 * HOUR + 10 * MIN,
      3 * HOUR + 25 * MIN,
      5 * HOUR,
      2 * HOUR + 15 * MIN,
      4 * HOUR + 30 * MIN,
      HOUR + 10 * MIN,
      HOUR + 10 * MIN,
    ]);
    expect(week.focusedMs).toBe(21 * HOUR + 40 * MIN);
    expect(week.byDay.reduce((a, b) => a + b, 0)).toBe(week.focusedMs);
    expect(week).toMatchObject({
      sessions: 14,
      completed: 11,
      endedEarly: 3,
      emergencyUnlocks: 1,
      blockedAttempts: 127,
    });
  });

  it('agrees with the same week asked for as a range', async () => {
    process.env['TZ'] = tz;
    const core = new FakeCore();
    const week = await core.request('stats.weekly', { weekStartWallClock: 0 });
    const monday = new Date(core.state().nowWallClock);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const next = new Date(monday);
    next.setDate(next.getDate() + 7);
    const range = await core.request('stats.range', {
      fromWallClock: monday.getTime(),
      untilWallClock: next.getTime(),
    });
    expect(range.focusedMs).toBe(week.focusedMs);
    expect(range.byDay.map((d) => d.focusedMs)).toEqual(week.byDay);
  });

  it('starts the week on Sunday when asked to, today first', async () => {
    process.env['TZ'] = tz;
    // The fake's "now" is a Sunday: Sunday-first, this week has only today in it.
    const week = await new FakeCore().request('stats.weekly', {
      weekStartWallClock: 0,
      firstDayOfWeek: 0,
    });
    expect(week.byDay).toEqual([HOUR + 10 * MIN, 0, 0, 0, 0, 0, 0]);
    expect(week.sessions).toBe(1);
  });
});
