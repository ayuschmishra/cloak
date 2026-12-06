/**
 * PHASE 13a — website time, restated at the level the plan states it.
 *
 * The fine detail lives beside the code it tests: `packages/shared/src/types/
 * activity.test.ts` (the pure arithmetic — `topTargets`, `searchActivity`,
 * `advanceDwell`), `packages/core/src/store/activity-store.test.ts` (the
 * sealed log itself), `packages/core/src/service/fortress.test.ts` (`POST
 * /visit`'s auth), `packages/core/src/service/session-engine.test.ts`
 * (`recordActivity`'s session scoping), `packages/core/src/service/
 * daemon.test.ts` (the four `activity.*` RPC methods end to end), and
 * `packages/extension/src/extension.test.ts` (`hostToReport`,
 * `VisitReporter`). This file restates the core claims the plan's own
 * paragraph makes, in one place, the same role `decide-website.test.ts`
 * plays for phase 11a.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { searchActivity, topTargets, type ActivityEntry } from '@cloak/shared';
import { ActivityStore, generateSealKey } from '@cloak/core';

const MIN = 60_000;
let dir: string;
let key: Buffer;
let store: ActivityStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-phase13-'));
  key = generateSealKey();
  store = new ActivityStore(dir, key);
});
afterEach(() =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
);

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

describe('per-site time', () => {
  it('tracks total time per site across a session, sorted by time descending', () => {
    store.append(entry({ target: 'reddit.com', endedAtWallClock: 3 * MIN }));
    store.append(entry({ target: 'github.com', endedAtWallClock: 12 * MIN }));
    store.append(
      entry({
        target: 'reddit.com',
        startedAtWallClock: 20 * MIN,
        endedAtWallClock: 22 * MIN,
      }),
    );

    const top = topTargets(store.readAll().entries, 'site');
    expect(top).toEqual([
      { target: 'github.com', totalMs: 12 * MIN, visits: 1 },
      { target: 'reddit.com', totalMs: 5 * MIN, visits: 2 },
    ]);
  });
});

describe('incognito is included, not excluded', () => {
  it('an incognito visit counts toward the same totals as an ordinary one', () => {
    store.append(
      entry({ target: 'reddit.com', incognito: true, endedAtWallClock: 10 * MIN }),
    );
    const top = topTargets(store.readAll().entries, 'site');
    expect(top).toEqual([{ target: 'reddit.com', totalMs: 10 * MIN, visits: 1 }]);
  });

  it('the incognito flag survives the round trip through the sealed store', () => {
    store.append(entry({ incognito: true }));
    expect(store.readAll().entries[0]?.incognito).toBe(true);
  });
});

describe('keyword search across entries', () => {
  it('finds a site by a substring of its host', () => {
    store.append(entry({ target: 'reddit.com' }));
    store.append(entry({ target: 'github.com' }));
    const found = searchActivity(store.readAll().entries, 'red');
    expect(found.map((e) => e.target)).toEqual(['reddit.com']);
  });
});

describe('JSON export and deletion', () => {
  it('every entry appended is present in a round trip through JSON, and clear removes it', () => {
    store.append(entry({ target: 'a.com' }));
    store.append(entry({ target: 'b.com', kind: 'app' }));

    const exported = JSON.parse(JSON.stringify({ entries: store.readAll().entries })) as {
      entries: ActivityEntry[];
    };
    expect(exported.entries).toHaveLength(2);
    expect(exported.entries.map((e) => e.target).sort()).toEqual(['a.com', 'b.com']);

    const deleted = store.clear();
    expect(deleted).toBe(2);
    expect(store.readAll().entries).toEqual([]);
  });
});

describe('nothing leaves the machine (R7)', () => {
  it('the store is a local file, read and written with no network client anywhere in its module', async () => {
    // A structural check rather than a network-sniffing one: the module that
    // owns this data imports nothing capable of leaving the machine with it.
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync(
        new URL('../../packages/core/src/store/activity-store.ts', import.meta.url),
        'utf8',
      ),
    );
    expect(source).not.toMatch(/\bfetch\(|\bhttps?:\/\/|node:https?\b/);
  });
});

describe('tampering is detected, not silently trusted', () => {
  it('a line resealed with the wrong key is skipped, not accepted', () => {
    store.append(entry({ target: 'real.com' }));
    const wrongKeyStore = new ActivityStore(dir, generateSealKey());
    // Overwrite with an entry sealed under a different key than the file's own.
    wrongKeyStore.append(entry({ target: 'forged.com' }));

    // The original store, reading its own file back, only trusts the line it
    // sealed — the forged one (different key) is skipped.
    const { entries, skipped } = store.readAll();
    expect(entries.map((e) => e.target)).toEqual(['real.com']);
    expect(skipped).toBe(1);
  });
});
