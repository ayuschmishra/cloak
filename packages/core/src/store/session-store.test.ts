import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionSnapshot } from '@cloak/shared';
import { TamperedStateError } from '@cloak/shared';
import {
  SCHEMA_VERSION,
  SessionStore,
  decideRecovery,
  type PersistedState,
} from './session-store.js';
import { computeSeal, generateSealKey, seal, unseal, verifySeal } from './seal.js';
import { writeFileAtomic } from './atomic-file.js';
import { freezePolicy } from '../policy/freeze.js';
import { STUDY_POLICY } from '../policy/defaults.js';

const MIN = 60_000;
let dir: string;
let key: Buffer;
let store: SessionStore;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-store-'));
  key = generateSealKey();
  store = new SessionStore(dir, key);
});
afterEach(() =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
);

function snapshot(durationMs = 25 * MIN): SessionSnapshot {
  const { policy, policyHash } = freezePolicy(STUDY_POLICY);
  return {
    id: 'sess-1',
    profileId: 'builtin-study',
    profileName: 'Study',
    origin: { kind: 'instant', durationMs },
    createdAtWallClock: 1_700_000_000_000,
    startedAtWallClock: 1_700_000_000_000,
    plannedEndWallClock: 1_700_000_000_000 + durationMs,
    durationMs,
    policy,
    policyHash,
    frozen: true,
  };
}

function state(over: Partial<PersistedState> = {}): PersistedState {
  return {
    schemaVersion: SCHEMA_VERSION,
    sessionState: 'locked',
    snapshot: snapshot(),
    anchor: {
      elapsedMs: 0,
      wallClock: 1_700_000_000_000,
      uptimeSeconds: 3600,
      monotonicMs: 0,
    },
    protection: 'healthy',
    blockedAttempts: 0,
    clockAnomalies: 0,
    breaks: null,
    pendingStop: null,
    writtenAtWallClock: 1_700_000_000_000,
    ...over,
  };
}

describe('sealing', () => {
  it('round-trips a payload', () => {
    const sealed = seal({ a: 1 }, key);
    expect(unseal(sealed, key)).toEqual({ a: 1 });
    expect(verifySeal(sealed, key)).toBe(true);
  });

  it('rejects a payload edited after sealing', () => {
    const sealed = seal({ endsAt: 100 }, key);
    const forged = { ...sealed, payload: { endsAt: 1 } };
    expect(verifySeal(forged, key)).toBe(false);
    expect(() => unseal(forged, key)).toThrow(TamperedStateError);
  });

  it('rejects a seal made with a different key', () => {
    expect(verifySeal(seal({ a: 1 }, key), generateSealKey())).toBe(false);
  });

  it('is insensitive to key order, so re-serialising is not tampering', () => {
    expect(computeSeal({ a: 1, b: 2 }, key)).toBe(computeSeal({ b: 2, a: 1 }, key));
  });

  it('rejects an unknown seal version rather than trusting it', () => {
    const sealed = { ...seal({ a: 1 }, key), sealVersion: 99 as unknown as 1 };
    expect(verifySeal(sealed, key)).toBe(false);
  });
});

describe('load outcomes', () => {
  it('reports empty when nothing has been saved', () => {
    expect(store.load()).toEqual({ kind: 'empty' });
  });

  it('round-trips a saved state', () => {
    const s = state();
    store.save(s);
    const out = store.load();
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') expect(out.state).toEqual(s);
  });

  it('detects a hand-edited state file', () => {
    // The scenario this whole file exists for: the user opens state.json in
    // Notepad mid-session and shortens the duration.
    store.save(state());
    const onDisk = JSON.parse(readFileSync(store.statePath, 'utf8')) as {
      payload: PersistedState;
    };
    const forged = {
      ...onDisk,
      payload: {
        ...onDisk.payload,
        snapshot: { ...onDisk.payload.snapshot!, durationMs: 1000 },
      },
    };
    writeFileSync(store.statePath, JSON.stringify(forged), 'utf8');

    const out = store.load();
    expect(out.kind).toBe('tampered');
  });

  it('detects a policy swapped underneath a valid seal', () => {
    // Defence in depth: even with the seal key, the policy's own hash must match.
    const s = state();
    const forgedSnapshot = {
      ...s.snapshot!,
      policy: { ...s.snapshot!.policy, lockdown: 'light' as const },
    };
    store.save({ ...s, snapshot: forgedSnapshot });
    const out = store.load();
    expect(out.kind).toBe('tampered');
    if (out.kind === 'tampered') expect(out.detail).toContain('hash');
  });

  it('reports corrupt, not tampered, for invalid JSON', () => {
    writeFileSync(store.statePath, '{ not json', 'utf8');
    expect(store.load().kind).toBe('corrupt');
  });

  it('reports corrupt for a file with no seal at all', () => {
    writeFileSync(store.statePath, JSON.stringify(state()), 'utf8');
    expect(store.load().kind).toBe('corrupt');
  });

  it('reports corrupt for a sealed payload of the wrong shape', () => {
    writeFileSync(store.statePath, JSON.stringify(seal({ nonsense: true }, key)), 'utf8');
    expect(store.load().kind).toBe('corrupt');
  });

  it('treats an empty file as empty rather than corrupt', () => {
    writeFileSync(store.statePath, '   ', 'utf8');
    expect(store.load().kind).toBe('empty');
  });
});

describe('crash safety', () => {
  it.each([
    ['before fsync', 'beforeSync'],
    ['before the rename', 'beforeRename'],
  ] as const)('a crash %s leaves the previous state intact', (_label, hook) => {
    const first = state({ blockedAttempts: 7 });
    store.save(first);

    expect(() =>
      store.save(state({ blockedAttempts: 999 }), {
        [hook]: () => {
          throw new Error('simulated power loss');
        },
      }),
    ).toThrow('simulated power loss');

    const out = store.load();
    expect(out.kind).toBe('ok');
    if (out.kind === 'ok') expect(out.state.blockedAttempts).toBe(7);
  });

  it('a crash after the rename has already committed the new state', () => {
    store.save(state({ blockedAttempts: 7 }));
    expect(() =>
      store.save(state({ blockedAttempts: 42 }), {
        afterRename: () => {
          throw new Error('crash after commit');
        },
      }),
    ).toThrow();
    const out = store.load();
    if (out.kind === 'ok') expect(out.state.blockedAttempts).toBe(42);
  });

  it('leaves no temp files behind across many writes', () => {
    for (let i = 0; i < 25; i++) store.save(state({ blockedAttempts: i }));
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('survives interleaved writes at many points', () => {
    // Establish a baseline first: the very first write is one of the ones that
    // crashes, and "no file at all" is a legitimately different outcome.
    store.save(state({ blockedAttempts: 0 }));
    for (let i = 0; i < 12; i++) {
      const shouldThrow = i % 3 === 0;
      try {
        store.save(state({ blockedAttempts: i }), {
          beforeRename: shouldThrow
            ? () => {
                throw new Error('crash');
              }
            : undefined,
        });
      } catch {
        /* expected */
      }
      // Whatever happened, the file on disk always loads cleanly.
      expect(store.load().kind).toBe('ok');
    }
  });

  it('writeFileAtomic creates parent directories', () => {
    const nested = join(dir, 'a', 'b', 'c.txt');
    writeFileAtomic(nested, 'hello');
    expect(readFileSync(nested, 'utf8')).toBe('hello');
  });
});

describe('journal', () => {
  it('appends and reads back entries in order', () => {
    store.appendJournal({ at: 1, event: 'session-start', sessionId: 's1' });
    store.appendJournal({ at: 2, event: 'session-end', sessionId: 's1' });
    const { entries, skipped } = store.readJournal();
    expect(entries.map((e) => e.event)).toEqual(['session-start', 'session-end']);
    expect(skipped).toBe(0);
  });

  it('skips a damaged line rather than losing the whole history', () => {
    // Losing one entry beats the service refusing to start.
    store.appendJournal({ at: 1, event: 'a', sessionId: null });
    appendFileSync(store.journalPath, 'garbage\n');
    store.appendJournal({ at: 2, event: 'b', sessionId: null });

    const { entries, skipped } = store.readJournal();
    expect(entries.map((e) => e.event)).toEqual(['a', 'b']);
    expect(skipped).toBe(1);
  });

  it('returns nothing when there is no journal yet', () => {
    expect(store.readJournal()).toEqual({ entries: [], skipped: 0 });
  });

  it('records a finished session with its statistics', () => {
    store.appendHistory({
      snapshot: snapshot(),
      outcome: 'completed',
      endedAtWallClock: 123,
      actualFocusedMs: 25 * MIN,
      blockedAttempts: 12,
      clockAnomalies: 1,
    });
    const { entries } = store.readJournal();
    expect(entries[0]?.event).toBe('session-completed');
    expect(entries[0]?.detail).toContain('"blockedAttempts":12');
  });
});

describe('recovery decisions', () => {
  it('starts clean when nothing was saved', () => {
    expect(decideRecovery({ kind: 'empty' }, 0).action).toBe('start-idle');
  });

  it('resumes a session that was still running — a reboot is not an escape', () => {
    const d = decideRecovery({ kind: 'ok', state: state() }, 5 * MIN);
    expect(d.action).toBe('resume-locked');
  });

  it('restores and goes idle when the session finished while the service was down', () => {
    const d = decideRecovery({ kind: 'ok', state: state() }, 30 * MIN);
    expect(d.action).toBe('restore-and-idle');
  });

  it('resumes a state file left in the retired `unlocking` state', () => {
    /*
     * Written by hand and sealed, because the whole point is a file a *previous*
     * build produced — `PersistedState` cannot even express `'unlocking'` any
     * more, so nothing in this process could construct one.
     *
     * Two claims, and the second is the one with teeth:
     *
     *   1. `load()` translates the state to `locked`, so nothing downstream ever
     *      sees a name the state machine has no row for. Left untranslated, the
     *      first `dispatch` would read a property of `undefined` and take the
     *      service down during recovery, on a locked machine.
     *   2. The decision is still `resume-locked`. An emergency hold never lifted
     *      a restriction, so a machine that went down mid-hold is a machine that
     *      is still locked down — reading it as finished would be an escape.
     */
    const retired = { ...state(), sessionState: 'unlocking' };
    writeFileAtomic(join(dir, 'state.json'), JSON.stringify(seal(retired, key)), {});

    const outcome = store.load();
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    expect(outcome.state.sessionState).toBe('locked');
    expect(decideRecovery(outcome, MIN).action).toBe('resume-locked');
  });

  it('finishes an interrupted restore', () => {
    const d = decideRecovery(
      { kind: 'ok', state: state({ sessionState: 'completing' }) },
      MIN,
    );
    expect(d.action).toBe('restore-and-idle');
  });

  it('starts clean when the session was committed but never armed', () => {
    const d = decideRecovery(
      { kind: 'ok', state: state({ sessionState: 'committed' }) },
      0,
    );
    expect(d.action).toBe('start-idle');
  });

  it.each([
    ['tampered', { kind: 'tampered' as const, detail: 'HMAC mismatch' }],
    ['corrupt', { kind: 'corrupt' as const, detail: 'bad JSON' }],
  ])('fails closed on %s state rather than opening the machine up', (_label, outcome) => {
    // Design rule R4. The user still has the 48-hour reset — R1 guarantees it in
    // `failed` as much as anywhere else; what they do not get is a silent return
    // to unrestricted browsing.
    const d = decideRecovery(outcome, 0);
    expect(d.action).toBe('enter-failed');
    expect(d.reason).toContain(outcome.detail);
  });

  it('stays failed if the previous run ended failed', () => {
    const d = decideRecovery({ kind: 'ok', state: state({ sessionState: 'failed' }) }, 0);
    expect(d.action).toBe('enter-failed');
  });
});

describe('end-to-end restart', () => {
  it('a new store instance picks up the running session', () => {
    store.save(state({ blockedAttempts: 3 }));
    const reopened = new SessionStore(dir, key);
    const out = reopened.load();
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(decideRecovery(out, 2 * MIN).action).toBe('resume-locked');
    expect(out.state.blockedAttempts).toBe(3);
    expect(out.state.snapshot?.durationMs).toBe(25 * MIN);
  });

  it('a store opened with the wrong key reports tampering, not success', () => {
    store.save(state());
    expect(new SessionStore(dir, generateSealKey()).load().kind).toBe('tampered');
  });
});
