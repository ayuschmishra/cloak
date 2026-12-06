import { afterAll, describe, expect, it } from 'vitest';
import {
  MAX_RANGE_DAYS,
  aggregateRange,
  aggregateWeek,
  dayIndexInWeek,
  detailOf,
  outcomeOf,
  startedAtOf,
  weekStartOf,
  type HistoryEntry,
  type HistoryLine,
} from './stats.js';
import { localStampOf } from './schedule.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

/**
 * Every test here runs in Europe/London, for the reason schedule.test.ts does:
 * the container is UTC, where daylight saving does not exist, so a DST test run
 * there passes without ever exercising a clock change. Node re-reads
 * `process.env.TZ` on each `Date` construction on Linux.
 *
 * Statistics are a local-time question — "how much did I focus on Tuesday" means
 * Tuesday where the user is — so this is not incidental to the tests, it is what
 * they are about.
 */
const ORIGINAL_TZ = process.env['TZ'];
// Set here, at module scope, and NOT in a `beforeAll`. The `at(...)` constants in
// the describes below are evaluated while this file is being collected, which
// happens before any hook runs — so a `beforeAll` would build them in the
// container's UTC and then compare them against London. 23:00 on a Sunday in UTC
// is Monday in London, which is exactly the instant the week-boundary tests turn
// on: they would have passed while testing the opposite of what they claim.
process.env['TZ'] = 'Europe/London';
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env['TZ'];
  else process.env['TZ'] = ORIGINAL_TZ;
});

/**
 * A local instant. `new Date(y, m, d, h, min)` resolves in local time, which is
 * what every number in this file is about.
 */
const at = (y: number, m: number, d: number, h = 0, min = 0): number =>
  new Date(y, m - 1, d, h, min).getTime();

const session = (
  outcome: string,
  startedAt: number,
  endedAt: number,
  extra: Record<string, unknown> = {},
): HistoryLine => ({
  at: endedAt,
  event: `session-${outcome}`,
  detail: JSON.stringify({ startedAt, focusedMs: endedAt - startedAt, ...extra }),
});

describe('reading a history line', () => {
  it('recognises the five session outcomes and nothing else', () => {
    for (const o of [
      'completed',
      'stopped',
      'emergency-unlocked',
      'cancelled',
      'failed',
    ]) {
      expect(outcomeOf({ at: 0, event: `session-${o}` })).toBe(o);
    }
    expect(outcomeOf({ at: 0, event: 'session-start' })).toBeNull();
    expect(outcomeOf({ at: 0, event: 'break-start' })).toBeNull();
    expect(outcomeOf({ at: 0, event: 'session-completed-ish' })).toBeNull();
  });

  it('survives a detail that is not the shape it expects', () => {
    expect(detailOf({ at: 0, event: 'x' })).toEqual({});
    expect(detailOf({ at: 0, event: 'x', detail: 'not json' })).toEqual({});
    expect(detailOf({ at: 0, event: 'x', detail: 'null' })).toEqual({});
    expect(detailOf({ at: 0, event: 'x', detail: '[1,2]' })).toEqual([1, 2]);
    expect(detailOf({ at: 0, event: 'x', detail: '{"focusedMs":5}' })).toEqual({
      focusedMs: 5,
    });
  });

  it('falls back to the end time when the line predates startedAt', () => {
    const old: HistoryLine = {
      at: 1_700_000_000_000,
      event: 'session-completed',
      detail: JSON.stringify({ focusedMs: HOUR }),
    };
    expect(startedAtOf(old)).toBe(1_700_000_000_000);
    expect(startedAtOf(session('completed', 100, 200))).toBe(100);
  });

  it('ignores a startedAt that is not a finite number', () => {
    const line: HistoryLine = {
      at: 999,
      event: 'session-completed',
      detail: JSON.stringify({ startedAt: 'yesterday' }),
    };
    expect(startedAtOf(line)).toBe(999);
  });
});

describe('where a week begins', () => {
  it('is the Monday midnight before any instant in it', () => {
    // 2025-06-11 is a Wednesday.
    const monday = at(2025, 6, 9);
    for (let d = 9; d <= 15; d++) {
      expect(weekStartOf(at(2025, 6, d, 13, 45))).toBe(monday);
    }
    expect(weekStartOf(at(2025, 6, 16))).toBe(at(2025, 6, 16));
  });

  it('treats Sunday as the end of the week, not the start', () => {
    // 2025-06-15 is a Sunday: it belongs to the week starting the 9th.
    expect(weekStartOf(at(2025, 6, 15, 23, 59))).toBe(at(2025, 6, 9));
  });

  it('is idempotent', () => {
    const w = weekStartOf(at(2025, 6, 11, 9, 0));
    expect(weekStartOf(w)).toBe(w);
  });

  it('lands on local midnight, on a Monday', () => {
    for (const [m, d] of [
      [1, 15],
      [3, 26],
      [3, 30],
      [6, 11],
      [10, 26],
      [11, 3],
    ] as const) {
      const stamp = localStampOf(weekStartOf(at(2025, m, d, 12, 0)));
      expect(stamp.minuteOfDay).toBe(0);
      expect(stamp.dayOfWeek).toBe(1);
    }
  });
});

describe('a week that contains a daylight-saving change', () => {
  /**
   * Chile, not London.
   *
   * In Europe and North America the clocks change at 01:00 or 02:00 on a Sunday,
   * and Sunday is the last day of a Monday-first week — so walking back from any
   * local midnight to the week's Monday never crosses the change, and a week
   * built by subtracting 86_400_000 per day comes out right by accident. Testing
   * DST there proves nothing, which is worth saying out loud: the first version
   * of this test used London and passed against a deliberately broken
   * implementation.
   *
   * Chile ends its summer time at 24:00 on a Saturday. That puts the change
   * inside the week rather than at its edge, and a week built on a fixed day
   * length loses Sunday and repeats Saturday.
   */
  const ZONE = 'America/Santiago';
  const inZone = <T>(fn: () => T): T => {
    const before = process.env['TZ'];
    process.env['TZ'] = ZONE;
    try {
      return fn();
    } finally {
      process.env['TZ'] = before;
    }
  };

  it('is still seven distinct consecutive days', () => {
    inZone(() => {
      // Monday 31 March 2025; the clocks go back at midnight on Saturday the 5th.
      const week = weekStartOf(new Date(2025, 3, 1, 12).getTime());
      const seen = new Set<number>();
      for (let i = 0; i < 7; i++) {
        const noon = new Date(week);
        noon.setDate(noon.getDate() + i);
        noon.setHours(12, 0, 0, 0);
        const idx = dayIndexInWeek(week, noon.getTime());
        expect(idx).toBe(i);
        seen.add(i);
      }
      expect(seen.size).toBe(7);
    });
  });

  it('counts a session on each of those seven days', () => {
    inZone(() => {
      const week = weekStartOf(new Date(2025, 3, 1, 12).getTime());
      const lines = Array.from({ length: 7 }, (_, i) => {
        const start = new Date(week);
        start.setDate(start.getDate() + i);
        start.setHours(12, 0, 0, 0);
        return session('completed', start.getTime(), start.getTime() + HOUR);
      });
      const w = aggregateWeek(lines, week);
      expect(w.sessions).toBe(7);
      expect(w.byDay).toEqual(Array.from({ length: 7 }, () => HOUR));
    });
  });
});

describe('which day of the week an instant falls on', () => {
  const week = at(2025, 6, 9);

  it('numbers Monday to Sunday as 0 to 6', () => {
    for (let i = 0; i < 7; i++) {
      expect(dayIndexInWeek(week, at(2025, 6, 9 + i, 12, 0))).toBe(i);
    }
  });

  it('rejects instants outside the week on either side', () => {
    expect(dayIndexInWeek(week, at(2025, 6, 8, 23, 59))).toBeNull();
    expect(dayIndexInWeek(week, at(2025, 6, 16, 0, 1))).toBeNull();
  });

  it('places the first and last minute of the week inside it', () => {
    expect(dayIndexInWeek(week, at(2025, 6, 9, 0, 0))).toBe(0);
    expect(dayIndexInWeek(week, at(2025, 6, 15, 23, 59))).toBe(6);
  });
});

describe('a week of totals', () => {
  const week = at(2025, 6, 9);

  it('is all zeros when there is no history', () => {
    const w = aggregateWeek([], week);
    expect(w).toEqual({
      focusedMs: 0,
      sessions: 0,
      completed: 0,
      endedEarly: 0,
      emergencyUnlocks: 0,
      blockedAttempts: 0,
      byDay: [0, 0, 0, 0, 0, 0, 0],
    });
  });

  it('accepts any instant in the week, not only its Monday', () => {
    const lines = [session('completed', at(2025, 6, 11, 9), at(2025, 6, 11, 11))];
    expect(aggregateWeek(lines, at(2025, 6, 13, 17, 22))).toEqual(
      aggregateWeek(lines, week),
    );
  });

  it('sums focused time onto the day each session started', () => {
    const w = aggregateWeek(
      [
        session('completed', at(2025, 6, 9, 9), at(2025, 6, 9, 11)), // Mon, 2h
        session('completed', at(2025, 6, 11, 14), at(2025, 6, 11, 15)), // Wed, 1h
        session('stopped', at(2025, 6, 11, 16), at(2025, 6, 11, 16, 30)), // Wed, 30m
      ],
      week,
    );
    expect(w.byDay).toEqual([2 * HOUR, 0, 90 * MIN, 0, 0, 0, 0]);
    expect(w.focusedMs).toBe(3.5 * HOUR);
    expect(w.sessions).toBe(3);
  });

  it('ignores lines that are not session records', () => {
    const w = aggregateWeek(
      [
        { at: at(2025, 6, 10, 9), event: 'session-start' },
        { at: at(2025, 6, 10, 10), event: 'break-start' },
        { at: at(2025, 6, 10, 10, 5), event: 'break-end' },
        session('completed', at(2025, 6, 10, 9), at(2025, 6, 10, 11)),
      ],
      week,
    );
    expect(w.sessions).toBe(1);
    expect(w.focusedMs).toBe(2 * HOUR);
  });

  it('ignores sessions from other weeks', () => {
    const w = aggregateWeek(
      [
        session('completed', at(2025, 6, 8, 9), at(2025, 6, 8, 10)), // week before
        session('completed', at(2025, 6, 11, 9), at(2025, 6, 11, 10)),
        session('completed', at(2025, 6, 16, 9), at(2025, 6, 16, 10)), // week after
      ],
      week,
    );
    expect(w.sessions).toBe(1);
  });

  describe('a session that crosses midnight', () => {
    // 22:30 Wednesday to 01:30 Thursday. Bucketing by end time — the obvious
    // mistake, because the end time is what the journal line is keyed on —
    // would move three hours of Wednesday evening onto Thursday.
    const crossing = session(
      'completed',
      at(2025, 6, 11, 22, 30),
      at(2025, 6, 12, 1, 30),
    );

    it('counts on the evening it began', () => {
      const w = aggregateWeek([crossing], week);
      expect(w.byDay[2]).toBe(3 * HOUR); // Wednesday
      expect(w.byDay[3]).toBe(0); // Thursday
    });

    it('is not split between the two days', () => {
      const w = aggregateWeek([crossing], week);
      expect(w.byDay.filter((ms) => ms > 0)).toHaveLength(1);
      expect(w.focusedMs).toBe(3 * HOUR);
    });
  });

  describe('a session that crosses a week boundary', () => {
    // 23:00 Sunday to 01:00 Monday: it belongs to the week that is ending.
    const crossing = session('completed', at(2025, 6, 15, 23), at(2025, 6, 16, 1));

    it('counts in the week it began, on Sunday', () => {
      const w = aggregateWeek([crossing], week);
      expect(w.sessions).toBe(1);
      expect(w.byDay[6]).toBe(2 * HOUR);
    });

    it('does not also appear in the week it ended in', () => {
      const next = aggregateWeek([crossing], at(2025, 6, 16));
      expect(next.sessions).toBe(0);
      expect(next.focusedMs).toBe(0);
    });
  });

  describe('the outcome buckets', () => {
    const lines = [
      session('completed', at(2025, 6, 9, 9), at(2025, 6, 9, 10)),
      session('completed', at(2025, 6, 9, 11), at(2025, 6, 9, 12)),
      session('stopped', at(2025, 6, 10, 9), at(2025, 6, 10, 10)),
      session('cancelled', at(2025, 6, 10, 11), at(2025, 6, 10, 12)),
      session('emergency-unlocked', at(2025, 6, 11, 9), at(2025, 6, 11, 10)),
      session('failed', at(2025, 6, 12, 9), at(2025, 6, 12, 10)),
    ];

    it('counts completions and early exits separately', () => {
      const w = aggregateWeek(lines, week);
      expect(w.completed).toBe(2);
      expect(w.endedEarly).toBe(3); // stopped, cancelled, emergency-unlocked
    });

    it('counts an emergency unlock as an early exit and as an unlock', () => {
      const w = aggregateWeek(lines, week);
      expect(w.emergencyUnlocks).toBe(1);
    });

    it('does not blame the user for a session Cloak failed', () => {
      const w = aggregateWeek(lines, week);
      // In the total, in neither bucket. `failed` means the software could not
      // hold the session up — calling that "ended early" would read back as the
      // user's own lapse.
      expect(w.sessions).toBe(6);
      expect(w.completed + w.endedEarly).toBe(5);
    });
  });

  it('sums blocked attempts across the week', () => {
    const w = aggregateWeek(
      [
        session('completed', at(2025, 6, 9, 9), at(2025, 6, 9, 10), {
          blockedAttempts: 12,
        }),
        session('stopped', at(2025, 6, 10, 9), at(2025, 6, 10, 10), {
          blockedAttempts: 30,
        }),
        session('completed', at(2025, 6, 11, 9), at(2025, 6, 11, 10)),
      ],
      week,
    );
    expect(w.blockedAttempts).toBe(42);
  });

  it('treats a missing or nonsensical focusedMs as zero rather than NaN', () => {
    const w = aggregateWeek(
      [
        { at: at(2025, 6, 9, 10), event: 'session-completed' },
        {
          at: at(2025, 6, 10, 10),
          event: 'session-completed',
          detail: JSON.stringify({ focusedMs: 'lots', blockedAttempts: null }),
        },
        {
          at: at(2025, 6, 11, 10),
          event: 'session-completed',
          detail: JSON.stringify({ focusedMs: -5 }),
        },
      ],
      week,
    );
    expect(w.sessions).toBe(3);
    expect(w.focusedMs).toBe(0);
    expect(w.blockedAttempts).toBe(0);
    expect(w.byDay.every((ms) => ms === 0)).toBe(true);
  });

  it('places a pre-startedAt line by its end time', () => {
    // The compatibility path: correct for a session inside one day, and the
    // documented cost is that one crossing midnight lands on the wrong side.
    const w = aggregateWeek(
      [
        {
          at: at(2025, 6, 11, 15),
          event: 'session-completed',
          detail: JSON.stringify({ focusedMs: HOUR }),
        },
      ],
      week,
    );
    expect(w.byDay[2]).toBe(HOUR);
  });
});

describe('a week that starts on Sunday or Saturday (batch 4)', () => {
  // 2025-06-11 is a Wednesday; the 8th a Sunday, the 7th a Saturday.
  it('begins on the chosen day, at local midnight', () => {
    expect(weekStartOf(at(2025, 6, 11, 13), 0)).toBe(at(2025, 6, 8));
    expect(weekStartOf(at(2025, 6, 11, 13), 6)).toBe(at(2025, 6, 7));
    expect(weekStartOf(at(2025, 6, 11, 13), 1)).toBe(at(2025, 6, 9));
  });

  it('puts the first day itself at the start of its own week', () => {
    expect(weekStartOf(at(2025, 6, 8, 0, 1), 0)).toBe(at(2025, 6, 8));
    expect(weekStartOf(at(2025, 6, 7, 23, 59), 0)).toBe(at(2025, 6, 1));
    expect(weekStartOf(at(2025, 6, 7, 9), 6)).toBe(at(2025, 6, 7));
  });

  it('stays seven local days long across the spring clock change', () => {
    // 2025-03-30 is the Sunday the UK clocks go forward.
    const week = weekStartOf(at(2025, 3, 31, 12), 0);
    expect(week).toBe(at(2025, 3, 30));
    expect(localStampOf(week).minuteOfDay).toBe(0);
  });

  it('orders the totals from the chosen first day', () => {
    const lines = [
      session('completed', at(2025, 6, 8, 9), at(2025, 6, 8, 10)), // Sun, 1h
      session('completed', at(2025, 6, 9, 9), at(2025, 6, 9, 11)), // Mon, 2h
    ];
    expect(aggregateWeek(lines, at(2025, 6, 9), 0).byDay).toEqual([
      HOUR,
      2 * HOUR,
      0,
      0,
      0,
      0,
      0,
    ]);
    // Monday-first, the Sunday before belongs to the previous week.
    expect(aggregateWeek(lines, at(2025, 6, 9), 1).byDay).toEqual([
      2 * HOUR,
      0,
      0,
      0,
      0,
      0,
      0,
    ]);
  });
});

describe('a range of days (batch 4)', () => {
  const entry = (
    profileName: string,
    outcome: HistoryEntry['outcome'],
    startedAt: number,
    focusedMs: number,
    blockedAttempts = 0,
  ): HistoryEntry => ({
    sessionId: `s-${String(startedAt)}`,
    profileName,
    outcome,
    startedAtWallClock: startedAt,
    endedAtWallClock: startedAt + focusedMs,
    focusedMs,
    plannedMs: focusedMs,
    blockedAttempts,
  });

  it('has one bucket per local day, oldest first', () => {
    const r = aggregateRange([], at(2025, 6, 1), at(2025, 7, 1));
    expect(r.byDay).toHaveLength(30);
    expect(r.byDay[0]?.dayStartWallClock).toBe(at(2025, 6, 1));
    expect(r.byDay.at(-1)?.dayStartWallClock).toBe(at(2025, 6, 30));
  });

  it('keeps a month with a clock change to its real number of days', () => {
    // March 2025 has 31 days, one of them 23 hours long in London.
    const r = aggregateRange([], at(2025, 3, 1), at(2025, 4, 1));
    expect(r.byDay).toHaveLength(31);
    for (const d of r.byDay)
      expect(localStampOf(d.dayStartWallClock).minuteOfDay).toBe(0);
  });

  it('counts sessions that started inside the range, on the day they started', () => {
    const r = aggregateRange(
      [
        entry('Study', 'completed', at(2025, 6, 2, 9), 2 * HOUR, 3),
        entry('Study', 'stopped', at(2025, 6, 2, 22, 30), HOUR, 1), // runs past midnight
        entry('Coding', 'completed', at(2025, 6, 4, 10), 90 * MIN),
        entry('Coding', 'completed', at(2025, 5, 31, 23), HOUR), // before the range
        entry('Coding', 'completed', at(2025, 6, 9, 0), HOUR), // the exclusive end
      ],
      at(2025, 6, 2),
      at(2025, 6, 9),
    );
    expect(r.sessions).toBe(3);
    expect(r.focusedMs).toBe(4.5 * HOUR);
    expect(r.blockedAttempts).toBe(4);
    expect(r.completed).toBe(2);
    expect(r.endedEarly).toBe(1);
    expect(r.byDay.map((d) => d.focusedMs)).toEqual([3 * HOUR, 0, 90 * MIN, 0, 0, 0, 0]);
    expect(r.byProfile).toEqual([
      { profileName: 'Study', focusedMs: 3 * HOUR, sessions: 2 },
      { profileName: 'Coding', focusedMs: 90 * MIN, sessions: 1 },
    ]);
  });

  it('counts a failed session in the total and in neither outcome', () => {
    const r = aggregateRange(
      [
        entry('Study', 'failed', at(2025, 6, 3, 9), HOUR),
        entry('Study', 'emergency-unlocked', at(2025, 6, 3, 12), HOUR),
      ],
      at(2025, 6, 2),
      at(2025, 6, 9),
    );
    expect(r.sessions).toBe(2);
    expect(r.completed).toBe(0);
    expect(r.endedEarly).toBe(1);
    expect(r.emergencyUnlocks).toBe(1);
  });

  it('caps an absurd range instead of building millions of days', () => {
    const r = aggregateRange([], at(2000, 1, 1), at(2025, 1, 1));
    expect(r.byDay).toHaveLength(MAX_RANGE_DAYS);
  });
});
