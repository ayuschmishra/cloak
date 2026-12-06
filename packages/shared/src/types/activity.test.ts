import { describe, expect, it } from 'vitest';
import {
  advanceDwell,
  durationOf,
  parseActivityEntry,
  searchActivity,
  topTargets,
  type ActiveDwell,
  type ActivityEntry,
} from './activity.js';

const MIN = 60_000;

function entry(over: Partial<ActivityEntry> = {}): ActivityEntry {
  return {
    kind: 'site',
    sessionId: 's1',
    target: 'reddit.com',
    startedAtWallClock: 0,
    endedAtWallClock: 5 * MIN,
    incognito: false,
    ...over,
  };
}

describe('durationOf', () => {
  it('is the gap between start and end', () => {
    expect(durationOf(entry({ startedAtWallClock: 0, endedAtWallClock: 5 * MIN }))).toBe(
      5 * MIN,
    );
  });

  it('floors at zero rather than going negative', () => {
    expect(durationOf(entry({ startedAtWallClock: 5 * MIN, endedAtWallClock: 0 }))).toBe(
      0,
    );
  });
});

describe('topTargets', () => {
  it('sums time per target and sorts by total descending', () => {
    const entries = [
      entry({ target: 'reddit.com', startedAtWallClock: 0, endedAtWallClock: 3 * MIN }),
      entry({
        target: 'reddit.com',
        startedAtWallClock: 10 * MIN,
        endedAtWallClock: 12 * MIN,
      }),
      entry({ target: 'github.com', startedAtWallClock: 0, endedAtWallClock: 10 * MIN }),
    ];
    expect(topTargets(entries, 'site')).toEqual([
      { target: 'github.com', totalMs: 10 * MIN, visits: 1 },
      { target: 'reddit.com', totalMs: 5 * MIN, visits: 2 },
    ]);
  });

  it('keeps site and app entries entirely separate', () => {
    const entries = [
      entry({ kind: 'site', target: 'x', endedAtWallClock: 5 * MIN }),
      entry({ kind: 'app', target: 'x', endedAtWallClock: 9 * MIN }),
    ];
    expect(topTargets(entries, 'site')).toEqual([
      { target: 'x', totalMs: 5 * MIN, visits: 1 },
    ]);
    expect(topTargets(entries, 'app')).toEqual([
      { target: 'x', totalMs: 9 * MIN, visits: 1 },
    ]);
  });

  it('filters by when a dwell started, not when it ended', () => {
    const entries = [
      // Started before the cutoff, even though it runs past it.
      entry({ target: 'a', startedAtWallClock: 0, endedAtWallClock: 20 * MIN }),
      entry({ target: 'b', startedAtWallClock: 15 * MIN, endedAtWallClock: 20 * MIN }),
    ];
    expect(topTargets(entries, 'site', { sinceWallClock: 10 * MIN })).toEqual([
      { target: 'b', totalMs: 5 * MIN, visits: 1 },
    ]);
  });

  it('respects a limit, keeping the biggest totals', () => {
    const entries = [
      entry({ target: 'a', endedAtWallClock: MIN }),
      entry({ target: 'b', endedAtWallClock: 3 * MIN }),
      entry({ target: 'c', endedAtWallClock: 2 * MIN }),
    ];
    expect(topTargets(entries, 'site', { limit: 2 }).map((t) => t.target)).toEqual([
      'b',
      'c',
    ]);
  });

  it('breaks a tie alphabetically, so the order is stable rather than insertion-dependent', () => {
    const entries = [
      entry({ target: 'zeta', endedAtWallClock: 5 * MIN }),
      entry({ target: 'alpha', endedAtWallClock: 5 * MIN }),
    ];
    expect(topTargets(entries, 'site').map((t) => t.target)).toEqual(['alpha', 'zeta']);
  });

  it('returns nothing for an empty log', () => {
    expect(topTargets([], 'site')).toEqual([]);
  });
});

describe('searchActivity', () => {
  it('matches case-insensitively, anywhere in the target', () => {
    const entries = [entry({ target: 'Reddit.com' }), entry({ target: 'github.com' })];
    expect(searchActivity(entries, 'RED').map((e) => e.target)).toEqual(['Reddit.com']);
  });

  it('returns nothing for a blank keyword rather than the whole list', () => {
    const entries = [entry(), entry()];
    expect(searchActivity(entries, '   ')).toEqual([]);
    expect(searchActivity(entries, '')).toEqual([]);
  });

  it('orders matches most recent first', () => {
    const entries = [
      entry({ target: 'a.com', startedAtWallClock: 0 }),
      entry({ target: 'a.com', startedAtWallClock: 10 * MIN }),
    ];
    expect(searchActivity(entries, 'a.com').map((e) => e.startedAtWallClock)).toEqual([
      10 * MIN,
      0,
    ]);
  });

  it('respects a limit', () => {
    const entries = [entry(), entry(), entry()];
    expect(searchActivity(entries, 'reddit', { limit: 1 })).toHaveLength(1);
  });

  it('finds app entries too, not just sites', () => {
    const entries = [entry({ kind: 'app', target: 'discord.exe' })];
    expect(searchActivity(entries, 'discord')).toHaveLength(1);
  });
});

describe('advanceDwell', () => {
  const dwell = (over: Partial<ActiveDwell> = {}): ActiveDwell => ({
    id: 1,
    target: 'reddit.com',
    startedAtWallClock: 0,
    incognito: false,
    ...over,
  });

  it('opens a dwell from nothing, with nothing completed', () => {
    const result = advanceDwell(
      null,
      { id: 1, target: 'reddit.com', incognito: false },
      0,
    );
    expect(result.completed).toBeNull();
    expect(result.current).toEqual(dwell());
  });

  it('closes the current dwell when attention moves to nothing at all', () => {
    const result = advanceDwell(dwell(), null, 5 * MIN);
    expect(result.completed).toEqual({
      target: 'reddit.com',
      startedAtWallClock: 0,
      endedAtWallClock: 5 * MIN,
      incognito: false,
    });
    expect(result.current).toBeNull();
  });

  it('closes the old dwell and opens a new one when the id changes', () => {
    const result = advanceDwell(
      dwell(),
      { id: 2, target: 'reddit.com', incognito: false },
      5 * MIN,
    );
    expect(result.completed?.target).toBe('reddit.com');
    expect(result.completed?.endedAtWallClock).toBe(5 * MIN);
    expect(result.current).toEqual(dwell({ id: 2, startedAtWallClock: 5 * MIN }));
  });

  it('closes the old dwell and opens a new one when the target changes on the same id', () => {
    const result = advanceDwell(
      dwell(),
      { id: 1, target: 'github.com', incognito: false },
      5 * MIN,
    );
    expect(result.completed?.target).toBe('reddit.com');
    expect(result.current).toEqual(
      dwell({ target: 'github.com', startedAtWallClock: 5 * MIN }),
    );
  });

  it('does nothing when the same id and target are reported again', () => {
    const result = advanceDwell(
      dwell(),
      { id: 1, target: 'reddit.com', incognito: false },
      5 * MIN,
    );
    expect(result.completed).toBeNull();
    // The original start time survives — this was not a new dwell.
    expect(result.current).toEqual(dwell());
  });

  it('does nothing when there was nothing and there still is nothing', () => {
    const result = advanceDwell(null, null, 5 * MIN);
    expect(result).toEqual({ completed: null, current: null });
  });

  it('uses the id alone to distinguish two tabs on the same host', () => {
    // Two tabs, both on reddit.com, is still a real switch worth splitting —
    // the id (tab, or 0 for an app) is part of "the same thing", not just target.
    const result = advanceDwell(
      dwell({ id: 5, target: 'reddit.com' }),
      { id: 6, target: 'reddit.com', incognito: false },
      5 * MIN,
    );
    expect(result.completed).not.toBeNull();
    expect(result.current?.id).toBe(6);
  });

  it('carries the new incognito flag, not the old one', () => {
    const result = advanceDwell(
      dwell({ incognito: false }),
      { id: 2, target: 'reddit.com', incognito: true },
      5 * MIN,
    );
    expect(result.current?.incognito).toBe(true);
  });
});

describe('parseActivityEntry', () => {
  it('round-trips a well-formed entry', () => {
    const e = entry({ incognito: true });
    expect(parseActivityEntry(e)).toEqual(e);
  });

  it('rejects anything missing a required field', () => {
    const e = entry() as unknown as Record<string, unknown>;
    for (const key of [
      'kind',
      'sessionId',
      'target',
      'startedAtWallClock',
      'endedAtWallClock',
    ]) {
      const { [key]: _dropped, ...rest } = e;
      expect(parseActivityEntry(rest)).toBeNull();
    }
  });

  it('rejects an unknown kind', () => {
    expect(parseActivityEntry({ ...entry(), kind: 'tab' })).toBeNull();
  });

  it('rejects a non-finite timestamp', () => {
    expect(parseActivityEntry({ ...entry(), startedAtWallClock: Number.NaN })).toBeNull();
  });

  it('forces incognito false for an app entry, whatever the raw value claims', () => {
    const parsed = parseActivityEntry({ ...entry({ kind: 'app' }), incognito: true });
    expect(parsed?.incognito).toBe(false);
  });

  it('rejects primitives and null', () => {
    expect(parseActivityEntry(null)).toBeNull();
    expect(parseActivityEntry('x')).toBeNull();
    expect(parseActivityEntry(5)).toBeNull();
  });

  it('rejects an empty sessionId or target', () => {
    expect(parseActivityEntry({ ...entry(), sessionId: '' })).toBeNull();
    expect(parseActivityEntry({ ...entry(), target: '' })).toBeNull();
  });
});
