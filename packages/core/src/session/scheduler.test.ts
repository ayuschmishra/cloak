import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ScheduleRule } from '@cloak/shared';
import { MINIMUM_WINDOW_MS, Scheduler } from './scheduler.js';
import { FakeWallClock } from '../clock/wall-clock.js';

/** Local time is what a schedule is written in, so the tests need a real zone. */
const ORIGINAL_TZ = process.env['TZ'];
beforeAll(() => {
  process.env['TZ'] = 'Europe/London';
});
afterAll(() => {
  if (ORIGINAL_TZ === undefined) delete process.env['TZ'];
  else process.env['TZ'] = ORIGINAL_TZ;
});

const HOUR = 60;
const MIN = 60_000;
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

function rig(startAt: number, handled: readonly string[] = []) {
  const wall = new FakeWallClock(startAt);
  const scheduler = new Scheduler({ wall, handled });
  return { wall, scheduler };
}

describe('firing', () => {
  it('starts a block when its window opens', () => {
    const { scheduler } = rig(at(2026, 9, 7, 9, 0));
    const decision = scheduler.evaluate([rule()], false);
    expect(decision).toMatchObject({
      action: 'start',
      key: 'sch-1@2026-09-07',
      durationMs: 3 * HOUR * MIN,
      late: false,
    });
  });

  it('does not fire again for the rest of the window', () => {
    // The check runs every fifteen seconds. Without the handled set this would
    // restart the session on every one of them for three hours.
    const { scheduler, wall } = rig(at(2026, 9, 7, 9, 0));
    const first = scheduler.evaluate([rule()], false);
    expect(first?.action).toBe('start');
    scheduler.markHandled(first?.key ?? '');

    for (const minutes of [1, 30, 90, 179]) {
      wall.jumpTo(at(2026, 9, 7, 9, 0) + minutes * MIN);
      expect(scheduler.evaluate([rule()], false)).toBeNull();
    }
  });

  it('fires on five consecutive weekdays, once each', () => {
    const { scheduler, wall } = rig(at(2026, 9, 7, 8, 0));
    const fired: string[] = [];
    // A fortnight of quarter-hourly checks, which is how the service really runs.
    for (let quarter = 0; quarter < 5 * 24 * 4; quarter++) {
      wall.jumpTo(at(2026, 9, 7, 8, 0) + quarter * 15 * MIN);
      const decision = scheduler.evaluate([rule()], false);
      if (decision === null) continue;
      scheduler.markHandled(decision.key);
      if (decision.action === 'start') fired.push(decision.key);
    }
    expect(fired).toEqual([
      'sch-1@2026-09-07',
      'sch-1@2026-09-08',
      'sch-1@2026-09-09',
      'sch-1@2026-09-10',
      'sch-1@2026-09-11',
    ]);
  });

  it('leaves the weekend alone', () => {
    const { scheduler } = rig(at(2026, 9, 12, 10, 0));
    expect(scheduler.evaluate([rule()], false)).toBeNull();
  });

  it('ignores a disabled rule', () => {
    const { scheduler } = rig(at(2026, 9, 7, 10, 0));
    expect(scheduler.evaluate([rule({ enabled: false })], false)).toBeNull();
  });

  it('takes the first of two overlapping rules, since only one session can exist', () => {
    const { scheduler } = rig(at(2026, 9, 7, 10, 0));
    const decision = scheduler.evaluate(
      [rule({ id: 'first' }), rule({ id: 'second' })],
      false,
    );
    expect(decision?.key).toBe('first@2026-09-07');
  });
});

describe('the missed-fire policy', () => {
  it('starts late with what is left, when there is enough left to be worth it', () => {
    // The machine was asleep from nine until half past eleven. Half an hour of
    // the block remains, which is a real focus session.
    const { scheduler } = rig(at(2026, 9, 7, 11, 30));
    expect(scheduler.evaluate([rule()], false)).toMatchObject({
      action: 'start',
      durationMs: 30 * MIN,
      late: true,
    });
  });

  it('skips when less than five minutes are left', () => {
    // A two-minute session applies enforcement, warms up every adapter, and ends
    // before the machine has settled. Worse than nothing.
    const { scheduler } = rig(at(2026, 9, 7, 11, 58));
    const decision = scheduler.evaluate([rule()], false);
    expect(decision?.action).toBe('skip');
    expect(decision?.reason).toContain('2 minutes');
  });

  it('takes the boundary on both sides', () => {
    const justEnough = rig(at(2026, 9, 7, 12, 0) - MINIMUM_WINDOW_MS);
    expect(justEnough.scheduler.evaluate([rule()], false)?.action).toBe('start');

    const justShort = rig(at(2026, 9, 7, 12, 0) - MINIMUM_WINDOW_MS + 1000);
    expect(justShort.scheduler.evaluate([rule()], false)?.action).toBe('skip');
  });

  it('does not call a punctual start late', () => {
    // Fifteen seconds after the window opened is the scheduler doing its job, not
    // a missed fire, and reporting it as one would put "started late" in the log
    // every single morning.
    const { scheduler } = rig(at(2026, 9, 7, 9, 0) + 15_000);
    expect(scheduler.evaluate([rule()], false)).toMatchObject({
      action: 'start',
      late: false,
    });
  });
});

describe('when a session is already running', () => {
  it('skips rather than replacing the session the user chose', () => {
    const { scheduler } = rig(at(2026, 9, 7, 9, 0));
    const decision = scheduler.evaluate([rule()], true);
    expect(decision?.action).toBe('skip');
    expect(decision?.reason).toContain('already running');
  });

  it('does not come back for the same block once the session ends', () => {
    // Marked handled on the skip, so a manual session that ends at ten does not
    // hand the rest of the morning to a schedule the user had already overridden.
    const { scheduler, wall } = rig(at(2026, 9, 7, 9, 0));
    const skipped = scheduler.evaluate([rule()], true);
    scheduler.markHandled(skipped?.key ?? '');
    wall.jumpTo(at(2026, 9, 7, 10, 0));
    expect(scheduler.evaluate([rule()], false)).toBeNull();
  });
});

describe('daylight saving', () => {
  it('fires once on the morning the clocks go back', () => {
    // 2026-10-25: 01:30 local happens twice, an hour apart. A daily 01:00–04:00
    // block must fire once, not twice — the exit test's double-fire case.
    const overnight = rule({
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      startMinuteOfDay: HOUR,
      endMinuteOfDay: 4 * HOUR,
    });
    const { scheduler, wall } = rig(new Date('2026-10-25T00:00:00Z').getTime());
    const fired: string[] = [];
    // Every fifteen seconds across both passes of the repeated hour.
    for (let step = 0; step < 4 * 60 * 4; step++) {
      wall.jumpTo(new Date('2026-10-25T00:00:00Z').getTime() + step * 15_000);
      const decision = scheduler.evaluate([overnight], false);
      if (decision === null) continue;
      scheduler.markHandled(decision.key);
      if (decision.action === 'start') fired.push(decision.key);
    }
    expect(fired).toEqual(['sch-1@2026-10-25']);
  });

  it('still fires a block whose start hour never happened', () => {
    // 02:30 does not exist on spring-forward morning. The block opens anyway,
    // late, with what is left — rather than being skipped for the year.
    const early = rule({
      daysOfWeek: [0],
      startMinuteOfDay: 2 * HOUR + 30,
      endMinuteOfDay: 6 * HOUR,
    });
    const { scheduler } = rig(at(2026, 3, 29, 3, 0));
    expect(scheduler.evaluate([early], false)).toMatchObject({
      action: 'start',
      late: true,
    });
  });
});

describe('remembering what has been done', () => {
  it('carries handled occurrences across a restart', () => {
    const { scheduler } = rig(at(2026, 9, 7, 9, 0));
    const decision = scheduler.evaluate([rule()], false);
    scheduler.markHandled(decision?.key ?? '');

    // A new process, mid-window, loading what the last one wrote.
    const resumed = rig(at(2026, 9, 7, 10, 0), scheduler.handled());
    expect(resumed.scheduler.evaluate([rule()], false)).toBeNull();
    expect(resumed.scheduler.isHandled('sch-1@2026-09-07')).toBe(true);
  });

  it('forgets occurrences older than a week', () => {
    const { scheduler } = rig(at(2026, 9, 14, 9, 0), [
      'sch-1@2026-09-01',
      'sch-1@2026-09-06',
      'sch-1@2026-09-13',
    ]);
    expect(scheduler.prune()).toBe(2);
    expect(scheduler.handled()).toEqual(['sch-1@2026-09-13']);
  });

  it('keeps a key it cannot parse rather than risking a second firing', () => {
    const { scheduler } = rig(at(2026, 9, 14, 9, 0), ['nonsense', 'sch-1@2026-09-01']);
    scheduler.prune();
    expect(scheduler.handled()).toEqual(['nonsense']);
  });
});
