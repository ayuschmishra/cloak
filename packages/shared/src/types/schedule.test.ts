import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MINUTES_PER_DAY,
  appliesOn,
  dayOfWeekOf,
  localStampOf,
  nextFireAt,
  occurrenceAt,
  occurrenceKey,
  validateSchedule,
  windowLengthMs,
  type ScheduleRule,
} from './schedule.js';

/**
 * Every test here runs in Europe/London.
 *
 * The container is UTC, where daylight saving does not exist and every DST test
 * would pass by accident. Node re-reads `process.env.TZ` on each `Date`
 * construction on Linux, so setting it here genuinely changes what local time
 * means for the code under test — which is the whole point, since schedules are
 * written in local time.
 */
const ORIGINAL_TZ = process.env['TZ'];
beforeAll(() => {
  process.env['TZ'] = 'Europe/London';
});
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env['TZ'];
  else process.env['TZ'] = ORIGINAL_TZ;
});

const HOUR = 60;
const at = (y: number, m: number, d: number, h: number, min = 0): number =>
  new Date(y, m - 1, d, h, min).getTime();

function rule(over: Partial<ScheduleRule> = {}): ScheduleRule {
  return {
    id: 'sch-1',
    enabled: true,
    profileId: 'builtin-study',
    daysOfWeek: [1, 2, 3, 4, 5],
    startMinuteOfDay: 9 * HOUR,
    endMinuteOfDay: 12 * HOUR,
    date: null,
    label: 'Morning study',
    ...over,
  };
}

describe('reading the local calendar', () => {
  it('reports local fields, not UTC ones', () => {
    // 2026-06-15 is British Summer Time, so UTC would say 08:30 and be an hour
    // out. Everything downstream compares minute-of-day, so this is where a
    // timezone bug would start.
    const stamp = localStampOf(at(2026, 6, 15, 9, 30));
    expect(stamp).toMatchObject({
      year: 2026,
      month: 6,
      day: 15,
      minuteOfDay: 9 * HOUR + 30,
      dayOfWeek: 1,
      date: '2026-06-15',
    });
  });

  it('pads the date so keys sort and compare as strings', () => {
    expect(localStampOf(at(2026, 1, 5, 0, 0)).date).toBe('2026-01-05');
  });

  it('reads a weekday from a date string in local time', () => {
    expect(dayOfWeekOf('2026-09-07')).toBe(1);
    expect(dayOfWeekOf('2026-09-06')).toBe(0);
    expect(dayOfWeekOf('not-a-date')).toBeNull();
  });
});

describe('window arithmetic', () => {
  it('measures an ordinary window', () => {
    expect(windowLengthMs(rule())).toBe(3 * HOUR * 60_000);
  });

  it('measures one that crosses midnight as forwards, not backwards', () => {
    // 22:00–02:00 is four hours. Treating it as minus twenty would silently make
    // the rule never fire, which is the kind of bug that looks like "the
    // scheduler is broken" rather than "this arithmetic is wrong".
    const evening = rule({ startMinuteOfDay: 22 * HOUR, endMinuteOfDay: 2 * HOUR });
    expect(windowLengthMs(evening)).toBe(4 * HOUR * 60_000);
  });

  it('treats a zero-length window as zero, not as a whole day', () => {
    expect(windowLengthMs(rule({ startMinuteOfDay: 540, endMinuteOfDay: 540 }))).toBe(0);
    expect(
      occurrenceAt(
        rule({ startMinuteOfDay: 540, endMinuteOfDay: 540 }),
        at(2026, 9, 7, 9, 30),
      ),
    ).toBeNull();
  });
});

describe('is the window open', () => {
  it('opens on a matching weekday and closes at the end', () => {
    const r = rule();
    expect(occurrenceAt(r, at(2026, 9, 7, 8, 59))).toBeNull();
    expect(occurrenceAt(r, at(2026, 9, 7, 9, 0))?.key).toBe('sch-1@2026-09-07');
    expect(occurrenceAt(r, at(2026, 9, 7, 11, 59))).not.toBeNull();
    expect(occurrenceAt(r, at(2026, 9, 7, 12, 0))).toBeNull();
  });

  it('stays shut on a day the rule does not cover', () => {
    // 2026-09-06 is a Sunday; the rule is Monday to Friday.
    expect(occurrenceAt(rule(), at(2026, 9, 6, 10, 0))).toBeNull();
  });

  it('stays shut while disabled', () => {
    expect(occurrenceAt(rule({ enabled: false }), at(2026, 9, 7, 10, 0))).toBeNull();
  });

  it('reports how much of the window is left', () => {
    expect(occurrenceAt(rule(), at(2026, 9, 7, 11, 0))?.remainingMs).toBe(HOUR * 60_000);
  });

  it('marks a late start late, and a punctual one not', () => {
    expect(occurrenceAt(rule(), at(2026, 9, 7, 9, 0))?.late).toBe(false);
    expect(occurrenceAt(rule(), at(2026, 9, 7, 10, 30))?.late).toBe(true);
  });

  it('keeps a midnight-crossing window on its start date', () => {
    // Friday 22:00 to Saturday 02:00 is one Friday block, not a Friday block and
    // a Saturday one. The occurrence key is what stops the small hours being read
    // as a second firing.
    const evening = rule({
      daysOfWeek: [5],
      startMinuteOfDay: 22 * HOUR,
      endMinuteOfDay: 2 * HOUR,
    });
    expect(occurrenceAt(evening, at(2026, 9, 11, 23, 0))?.key).toBe('sch-1@2026-09-11');
    expect(occurrenceAt(evening, at(2026, 9, 12, 1, 0))?.key).toBe('sch-1@2026-09-11');
    expect(occurrenceAt(evening, at(2026, 9, 12, 2, 1))).toBeNull();
    // And Saturday is not itself a start day for this rule.
    expect(occurrenceAt(evening, at(2026, 9, 12, 23, 0))).toBeNull();
  });

  it('fires a one-shot only on its date', () => {
    const once = rule({ daysOfWeek: [], date: '2026-09-09' });
    expect(occurrenceAt(once, at(2026, 9, 9, 10, 0))).not.toBeNull();
    expect(occurrenceAt(once, at(2026, 9, 10, 10, 0))).toBeNull();
    expect(appliesOn(once, '2026-09-09')).toBe(true);
    expect(appliesOn(once, '2026-09-10')).toBe(false);
  });
});

describe('daylight saving', () => {
  it('keeps a 09:00 rule at 09:00 across the spring change', () => {
    // The clocks go forward on 2026-03-29 in the UK. A rule written in local time
    // has to follow, or every March a morning block silently moves to eight.
    const r = rule({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6] });
    expect(occurrenceAt(r, at(2026, 3, 28, 9, 30))).not.toBeNull();
    expect(occurrenceAt(r, at(2026, 3, 29, 9, 30))).not.toBeNull();
    expect(occurrenceAt(r, at(2026, 3, 29, 8, 30))).toBeNull();
  });

  it('does not skip a window whose start hour never happened', () => {
    // 02:30 does not exist on spring-forward morning — the clock jumps 01:00 to
    // 02:00 BST. A rule starting then must still open once the clock is past it,
    // with whatever is left of the window, rather than vanishing for the year.
    const early = rule({
      daysOfWeek: [0],
      startMinuteOfDay: 60 + 30,
      endMinuteOfDay: 5 * HOUR,
    });
    const due = occurrenceAt(early, at(2026, 3, 29, 3, 0));
    expect(due).not.toBeNull();
    expect(due?.key).toBe('sch-1@2026-03-29');
    expect(due?.late).toBe(true);
  });

  it('produces one occurrence key for an hour the autumn change repeats', () => {
    // On 2026-10-25 the clocks go back, so 01:30 local happens twice — once at
    // 00:30 UTC and once at 01:30 UTC. Both land on the same local date, so both
    // produce the same key, and the scheduler's already-fired check absorbs the
    // second. This is the double-fire the exit test asks about, and it is handled
    // by the key rather than by a special case.
    const overnight = rule({
      daysOfWeek: [0],
      startMinuteOfDay: HOUR,
      endMinuteOfDay: 4 * HOUR,
    });
    const firstPass = new Date('2026-10-25T00:30:00Z').getTime();
    const secondPass = new Date('2026-10-25T01:30:00Z').getTime();
    // Both are 01:30 local, an hour apart in real time.
    expect(localStampOf(firstPass).minuteOfDay).toBe(90);
    expect(localStampOf(secondPass).minuteOfDay).toBe(90);
    expect(secondPass - firstPass).toBe(HOUR * 60_000);

    expect(occurrenceAt(overnight, firstPass)?.key).toBe(
      occurrenceAt(overnight, secondPass)?.key,
    );
    expect(occurrenceAt(overnight, firstPass)?.key).toBe('sch-1@2026-10-25');
  });
});

describe('when it next fires', () => {
  it('gives today when the window is still ahead', () => {
    expect(nextFireAt(rule(), at(2026, 9, 7, 7, 0))).toBe(at(2026, 9, 7, 9, 0));
  });

  it('gives now when the window is already open', () => {
    const now = at(2026, 9, 7, 10, 0);
    expect(nextFireAt(rule(), now)).toBe(now);
  });

  it('skips to the next covered day', () => {
    // Saturday afternoon on a Monday-to-Friday rule.
    expect(nextFireAt(rule(), at(2026, 9, 12, 14, 0))).toBe(at(2026, 9, 14, 9, 0));
  });

  it('returns null for a disabled rule or a one-shot whose date has gone', () => {
    expect(nextFireAt(rule({ enabled: false }), at(2026, 9, 7, 7, 0))).toBeNull();
    const once = rule({ daysOfWeek: [], date: '2020-01-01' });
    expect(nextFireAt(once, at(2026, 9, 7, 7, 0))).toBeNull();
  });

  it('lands on the right wall-clock instant across the spring change', () => {
    // Asked on the Saturday, a daily 09:00 rule should fire at 09:00 BST on the
    // Sunday — which is 08:00 UTC, an hour earlier in absolute terms than the
    // Saturday's 09:00 GMT. Getting this wrong is how a scheduler drifts by an
    // hour twice a year.
    const daily = rule({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6] });
    const next = nextFireAt(daily, at(2026, 3, 28, 12, 0));
    expect(next).toBe(at(2026, 3, 29, 9, 0));
    expect(new Date(next ?? 0).toISOString()).toBe('2026-03-29T08:00:00.000Z');
  });
});

describe('validation', () => {
  const fields = (r: ScheduleRule): string[] => validateSchedule(r).map((i) => i.field);

  it('accepts an ordinary rule', () => {
    expect(fields(rule())).toEqual([]);
  });

  it('accepts one that crosses midnight', () => {
    expect(
      fields(rule({ startMinuteOfDay: 22 * HOUR, endMinuteOfDay: 2 * HOUR })),
    ).toEqual([]);
  });

  it('refuses an empty window', () => {
    expect(fields(rule({ endMinuteOfDay: 9 * HOUR }))).toContain('endMinuteOfDay');
  });

  it('refuses times outside a day', () => {
    expect(fields(rule({ startMinuteOfDay: -1 }))).toContain('startMinuteOfDay');
    expect(fields(rule({ endMinuteOfDay: MINUTES_PER_DAY }))).toContain('endMinuteOfDay');
    expect(fields(rule({ startMinuteOfDay: 9.5 }))).toContain('startMinuteOfDay');
  });

  it('refuses a rule with neither weekdays nor a valid date', () => {
    expect(fields(rule({ daysOfWeek: [], date: null }))).toContain('date');
    expect(fields(rule({ daysOfWeek: [], date: 'sometime' }))).toContain('date');
  });

  it('refuses an out-of-range weekday', () => {
    expect(fields(rule({ daysOfWeek: [7] }))).toContain('daysOfWeek');
  });

  it('refuses a rule with no profile to start', () => {
    expect(fields(rule({ profileId: '  ' }))).toContain('profileId');
  });
});

describe('occurrence keys', () => {
  it('are one per rule per start date', () => {
    expect(occurrenceKey('a', '2026-09-07')).toBe('a@2026-09-07');
    expect(occurrenceKey('a', '2026-09-07')).not.toBe(occurrenceKey('b', '2026-09-07'));
    expect(occurrenceKey('a', '2026-09-07')).not.toBe(occurrenceKey('a', '2026-09-08'));
  });
});
