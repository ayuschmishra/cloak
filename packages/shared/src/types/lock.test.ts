import { describe, expect, it } from 'vitest';
import {
  canAttemptStop,
  validateLockSpec,
  DELAY_MIN_MS,
  DELAY_MAX_MS,
  LEAD_MIN_MS,
  LEAD_MAX_MS,
} from './lock.js';
import type { LockSpec } from './lock.js';

/** A local instant. `new Date(y, m-1, d, h, min)` resolves in local time, matching `lock.ts`. */
function at(y: number, m: number, d: number, h: number, min = 0): number {
  return new Date(y, m - 1, d, h, min).getTime();
}

describe('canAttemptStop', () => {
  it('password: always allowed', () => {
    expect(canAttemptStop({ kind: 'password' }, at(2026, 9, 20, 3, 0)).allowed).toBe(
      true,
    );
  });

  it('timer: never allowed', () => {
    const result = canAttemptStop({ kind: 'timer' }, at(2026, 9, 20, 3, 0));
    expect(result.allowed).toBe(false);
  });

  it('delay: always allowed to attempt — arming is the point', () => {
    const lock: LockSpec = { kind: 'delay', delayMs: 10 * 60_000 };
    expect(canAttemptStop(lock, at(2026, 9, 20, 3, 0)).allowed).toBe(true);
  });

  describe('timeRange — permitted inside the window, refused outside it', () => {
    // Sunday 22:00 (2026-09-20 is a Sunday).
    const lock: LockSpec = {
      kind: 'timeRange',
      daysOfWeek: [0],
      startMinuteOfDay: 6 * 60,
      endMinuteOfDay: 7 * 60,
    };

    it('inside the window', () => {
      expect(canAttemptStop(lock, at(2026, 9, 20, 6, 30)).allowed).toBe(true);
    });

    it('before the window', () => {
      expect(canAttemptStop(lock, at(2026, 9, 20, 5, 59)).allowed).toBe(false);
    });

    it('after the window', () => {
      expect(canAttemptStop(lock, at(2026, 9, 20, 7, 0)).allowed).toBe(false);
    });

    it('right at the boundary — end is exclusive', () => {
      expect(canAttemptStop(lock, at(2026, 9, 20, 6, 59)).allowed).toBe(true);
    });

    it('on a day the window does not apply to', () => {
      // Monday, same time of day.
      expect(canAttemptStop(lock, at(2026, 9, 21, 6, 30)).allowed).toBe(false);
    });

    it('a window that crosses midnight', () => {
      const overnight: LockSpec = {
        kind: 'timeRange',
        daysOfWeek: [0],
        startMinuteOfDay: 23 * 60,
        endMinuteOfDay: 1 * 60,
      };
      // Sunday 23:30 — inside, first half of the wrap.
      expect(canAttemptStop(overnight, at(2026, 9, 20, 23, 30)).allowed).toBe(true);
      // Monday 00:30 — inside, second half, reached via the "yesterday" candidate.
      expect(canAttemptStop(overnight, at(2026, 9, 21, 0, 30)).allowed).toBe(true);
      // Monday 01:30 — outside.
      expect(canAttemptStop(overnight, at(2026, 9, 21, 1, 30)).allowed).toBe(false);
    });
  });

  describe('schedule — the opposite polarity: refused inside the window and the day before', () => {
    // Sunday 22:00–23:00, a "protected block".
    const lock: LockSpec = {
      kind: 'schedule',
      daysOfWeek: [0],
      startMinuteOfDay: 22 * 60,
      endMinuteOfDay: 23 * 60,
      leadMs: LEAD_MAX_MS,
    };

    it('well before the block: allowed', () => {
      // More than 24h before Sunday 22:00 — e.g. Friday.
      expect(canAttemptStop(lock, at(2026, 9, 18, 12, 0)).allowed).toBe(true);
    });

    it('inside the 24-hour lead-in: refused', () => {
      // Saturday 23:00 is exactly 23h before Sunday 22:00.
      expect(canAttemptStop(lock, at(2026, 9, 19, 23, 0)).allowed).toBe(false);
    });

    it('inside the block itself: refused', () => {
      expect(canAttemptStop(lock, at(2026, 9, 20, 22, 30)).allowed).toBe(false);
    });

    it('after the block ends: allowed again', () => {
      expect(canAttemptStop(lock, at(2026, 9, 20, 23, 0)).allowed).toBe(true);
    });

    it('the moment the lead-in starts: refused', () => {
      // Exactly 24h before Sunday 22:00 is Saturday 22:00.
      expect(canAttemptStop(lock, at(2026, 9, 19, 22, 0)).allowed).toBe(false);
    });

    it('just before the lead-in starts: allowed', () => {
      expect(canAttemptStop(lock, at(2026, 9, 19, 21, 59)).allowed).toBe(true);
    });
  });

  describe('schedule — a custom lead time (Cold Turkey 15 min–1 day)', () => {
    // Same Sunday 22:00 block, but the door closes only one hour ahead.
    const lock: LockSpec = {
      kind: 'schedule',
      daysOfWeek: [0],
      startMinuteOfDay: 22 * 60,
      endMinuteOfDay: 23 * 60,
      leadMs: 60 * 60_000,
    };

    it('more than an hour before: still allowed, unlike the 24-hour default', () => {
      // Two hours before the block — refused under a 24h lead, allowed under 1h.
      expect(canAttemptStop(lock, at(2026, 9, 20, 20, 0)).allowed).toBe(true);
    });

    it('inside the one-hour lead-in: refused', () => {
      expect(canAttemptStop(lock, at(2026, 9, 20, 21, 30)).allowed).toBe(false);
    });
  });
});

describe('validateLockSpec', () => {
  it('password and timer need no fields and are always valid', () => {
    expect(validateLockSpec({ kind: 'password' })).toEqual([]);
    expect(validateLockSpec({ kind: 'timer' })).toEqual([]);
  });

  it('delay: accepts the documented range', () => {
    expect(validateLockSpec({ kind: 'delay', delayMs: DELAY_MIN_MS })).toEqual([]);
    expect(validateLockSpec({ kind: 'delay', delayMs: DELAY_MAX_MS })).toEqual([]);
  });

  it('delay: rejects below the floor and above the ceiling', () => {
    expect(validateLockSpec({ kind: 'delay', delayMs: DELAY_MIN_MS - 1 })).toHaveLength(
      1,
    );
    expect(validateLockSpec({ kind: 'delay', delayMs: DELAY_MAX_MS + 1 })).toHaveLength(
      1,
    );
  });

  it('timeRange and schedule: reject an empty window', () => {
    const empty: LockSpec = {
      kind: 'timeRange',
      daysOfWeek: [1],
      startMinuteOfDay: 60,
      endMinuteOfDay: 60,
    };
    expect(validateLockSpec(empty)).toHaveLength(1);
  });

  it('timeRange and schedule: reject no days chosen', () => {
    const noDays: LockSpec = {
      kind: 'schedule',
      daysOfWeek: [],
      startMinuteOfDay: 60,
      endMinuteOfDay: 120,
      leadMs: LEAD_MAX_MS,
    };
    expect(validateLockSpec(noDays).some((i) => i.field === 'lock.daysOfWeek')).toBe(
      true,
    );
  });

  it('timeRange and schedule: reject an out-of-range day', () => {
    const badDay: LockSpec = {
      kind: 'timeRange',
      daysOfWeek: [7],
      startMinuteOfDay: 60,
      endMinuteOfDay: 120,
    };
    expect(validateLockSpec(badDay)).toHaveLength(1);
  });

  it('schedule: accepts a lead time within the 15-minute-to-a-day range', () => {
    const base = {
      kind: 'schedule' as const,
      daysOfWeek: [1],
      startMinuteOfDay: 60,
      endMinuteOfDay: 120,
    };
    expect(validateLockSpec({ ...base, leadMs: LEAD_MIN_MS })).toEqual([]);
    expect(validateLockSpec({ ...base, leadMs: LEAD_MAX_MS })).toEqual([]);
  });

  it('schedule: rejects a lead time below 15 minutes or above a day', () => {
    const base = {
      kind: 'schedule' as const,
      daysOfWeek: [1],
      startMinuteOfDay: 60,
      endMinuteOfDay: 120,
    };
    expect(
      validateLockSpec({ ...base, leadMs: LEAD_MIN_MS - 1 }).some(
        (i) => i.field === 'lock.leadMs',
      ),
    ).toBe(true);
    expect(
      validateLockSpec({ ...base, leadMs: LEAD_MAX_MS + 1 }).some(
        (i) => i.field === 'lock.leadMs',
      ),
    ).toBe(true);
  });

  it('timeRange and schedule: reject a non-integer or out-of-range minute', () => {
    const bad: LockSpec = {
      kind: 'timeRange',
      daysOfWeek: [1],
      startMinuteOfDay: -1,
      endMinuteOfDay: 1440,
    };
    expect(validateLockSpec(bad)).toHaveLength(2);
  });
});
