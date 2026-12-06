import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityEntry } from '@cloak/shared';
import { generateSealKey, seal } from './seal.js';
import { ActivityStore } from './activity-store.js';

const MIN = 60_000;
let dir: string;
let key: Buffer;
let store: ActivityStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-activity-'));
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

describe('append / readAll', () => {
  it('appends and reads back entries in order', () => {
    store.append(entry({ target: 'a.com' }));
    store.append(entry({ target: 'b.com' }));
    const { entries, skipped } = store.readAll();
    expect(entries.map((e) => e.target)).toEqual(['a.com', 'b.com']);
    expect(skipped).toBe(0);
  });

  it('returns nothing when there is no file yet', () => {
    expect(store.readAll()).toEqual({ entries: [], skipped: 0 });
  });

  it('skips a corrupt line rather than losing the rest of the log', () => {
    store.append(entry({ target: 'a.com' }));
    appendFileSync(store.path, 'not json at all\n');
    store.append(entry({ target: 'b.com' }));

    const { entries, skipped } = store.readAll();
    expect(entries.map((e) => e.target)).toEqual(['a.com', 'b.com']);
    expect(skipped).toBe(1);
  });

  it('skips a line whose seal does not verify, without throwing', () => {
    store.append(entry({ target: 'a.com' }));
    const tampered = JSON.parse(readFileSync(store.path, 'utf8').trim()) as {
      payload: unknown;
      seal: string;
      sealVersion: number;
    };
    // A read-back attacker's edit: change the payload, keep the old seal.
    const forged = {
      ...tampered,
      payload: { ...(tampered.payload as ActivityEntry), target: 'evil.com' },
    };
    // Overwrite the (only) line with the forgery.
    writeFileSync(store.path, `${JSON.stringify(forged)}\n`, 'utf8');

    const { entries, skipped } = store.readAll();
    expect(entries).toEqual([]);
    expect(skipped).toBe(1);
  });

  it('rejects a well-sealed line whose payload is not a valid activity entry', () => {
    // Simulates a line sealed by a future build with a shape this one cannot
    // read — the seal is genuine, the content is not what `parseActivityEntry`
    // accepts.
    const sealed = seal({ notAnEntry: true }, key);
    appendFileSync(store.path, `${JSON.stringify(sealed)}\n`, 'utf8');

    const { entries, skipped } = store.readAll();
    expect(entries).toEqual([]);
    expect(skipped).toBe(1);
  });

  it('keeps site and app entries in the same log', () => {
    store.append(entry({ kind: 'site', target: 'reddit.com' }));
    store.append(entry({ kind: 'app', target: 'discord.exe', incognito: false }));
    const { entries } = store.readAll();
    expect(entries.map((e) => e.kind)).toEqual(['site', 'app']);
  });
});

describe('clear', () => {
  it('with no argument, deletes everything', () => {
    store.append(entry({ target: 'a.com' }));
    store.append(entry({ target: 'b.com' }));
    const deleted = store.clear();
    expect(deleted).toBe(2);
    expect(store.readAll().entries).toEqual([]);
  });

  it('with a cutoff, keeps entries that ended at or after it', () => {
    store.append(entry({ target: 'old', endedAtWallClock: 10 * MIN }));
    store.append(entry({ target: 'new', endedAtWallClock: 20 * MIN }));
    const deleted = store.clear(15 * MIN);
    expect(deleted).toBe(1);
    expect(store.readAll().entries.map((e) => e.target)).toEqual(['new']);
  });

  it('keeps an entry whose end lands exactly on the cutoff', () => {
    store.append(entry({ target: 'boundary', endedAtWallClock: 15 * MIN }));
    store.clear(15 * MIN);
    expect(store.readAll().entries.map((e) => e.target)).toEqual(['boundary']);
  });

  it('is harmless when there is nothing to clear', () => {
    expect(store.clear()).toBe(0);
    expect(store.clear(100)).toBe(0);
  });

  it('leaves surviving lines byte-identical, not merely equal after reparsing', () => {
    store.append(entry({ target: 'keep', endedAtWallClock: 20 * MIN }));
    const before = readFileSync(store.path, 'utf8');
    store.append(entry({ target: 'drop', endedAtWallClock: 5 * MIN }));
    store.clear(10 * MIN);
    const after = readFileSync(store.path, 'utf8');
    expect(after).toBe(before);
  });

  it('clears a damaged line too, rather than leaving it stranded forever', () => {
    store.append(entry({ target: 'a', endedAtWallClock: 20 * MIN }));
    appendFileSync(store.path, 'garbage\n');
    const deleted = store.clear();
    expect(deleted).toBe(2);
  });

  it('a second store over the same directory sees the cleared result', () => {
    store.append(entry());
    store.clear();
    const reopened = new ActivityStore(dir, key);
    expect(reopened.readAll().entries).toEqual([]);
  });
});
