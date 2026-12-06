import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Policy, SessionSnapshot } from '@cloak/shared';
import { aggregateWeek, isRetiredOutcome, outcomeOf } from '@cloak/shared';
import {
  CONFIG_SCHEMA_VERSION,
  ConfigStore,
  SCHEMA_VERSION,
  SEAL_VERSION,
  SETTINGS_SCHEMA_VERSION,
  SessionStore,
  SettingsStore,
  STUDY_POLICY,
  computeSeal,
  decideRecovery,
  exportProfile,
  freezePolicy,
  generateSealKey,
  hashPolicy,
  importProfile,
  stripEmergencyFromPolicies,
} from '@cloak/core';

/**
 * PHASE 8 — reading what the previous version wrote.
 *
 * Exit tests **13 and 14**:
 *
 *   13. a profile, a `.cloak.json` export and a sealed live snapshot all written
 *       by a pre-phase-8 build load cleanly, re-seal at v2, and do **not**
 *       produce `TamperedStateError` or a `failed` state
 *   14. a history file containing `session-emergency-unlocked` still parses and
 *       still aggregates into the weekly totals
 *
 * ## What actually breaks here, which is not what the plan predicted
 *
 * The parity plan expected the seal to break: `canonicalize` hashes the whole
 * policy, so removing `EmergencyConfig` "changes the canonical hash of every
 * stored profile". It does not. The HMAC is computed over the payload **as
 * stored**, and a v1 file's payload still contains `emergency` — deleting a
 * TypeScript field changes no bytes on disk. Every assertion below was written
 * against the measured behaviour rather than the prediction.
 *
 * The real hazard is one step further on, and it is worse than a failed seal
 * because it is silent until it is not. A snapshot stores `policyHash`, the hash
 * of its policy *including* `emergency`. A loaded object keeps the property at
 * runtime even after the type forgets it, so the hash still matches — until
 * something rebuilds or re-freezes that policy, at which point the field is gone,
 * the recomputed hash differs, and `isPolicyUnmodified` reports a live locked
 * session as tampered. `decideRecovery` sends that to `failed`, and under design
 * rule R4 a failed state keeps every restriction applied. The user's way out
 * would be the 48-hour reset: two days, caused by a migration.
 *
 * So the load-bearing assertion in this file is not "a v1 file loads". It is
 * **"stripping without rehashing is detected as tampering, and stripping with
 * rehashing is not"** — the pair at the bottom of exit test 13. That pair is what
 * makes step 8.4 safe to switch on.
 */

const MIN = 60_000;
const DAY = 86_400_000;

let dir: string;
let key: Buffer;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-migrate-'));
  key = generateSealKey();
});
afterEach(() =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }),
);

/**
 * A policy in the pre-phase-8 shape.
 *
 * Built by adding `emergency` to whatever this build produces, rather than by
 * trusting `STUDY_POLICY` to still carry one. Once step 8.4 removes the field
 * from the defaults, a fixture built the other way would quietly stop being a v1
 * fixture while still claiming to be one — the test would pass by testing
 * nothing.
 */
function v1Policy(): Policy {
  return {
    ...STUDY_POLICY,
    emergency: { available: true, holdSeconds: 1200, requireReason: true },
  } as Policy;
}

/** Writes a file exactly as a pre-phase-8 build did: same HMAC, `sealVersion: 1`. */
function writeV1(path: string, payload: unknown): void {
  writeFileSync(
    path,
    JSON.stringify({ payload, seal: computeSeal(payload, key), sealVersion: 1 }, null, 2),
    'utf8',
  );
}

function sealVersionOnDisk(path: string): number {
  return (JSON.parse(readFileSync(path, 'utf8')) as { sealVersion: number }).sealVersion;
}

function v1Snapshot(durationMs = 50 * MIN): SessionSnapshot {
  const { policy, policyHash } = freezePolicy(v1Policy());
  return {
    id: 'sess-pre8',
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

function v1State(snapshot: SessionSnapshot | null = v1Snapshot()): unknown {
  return {
    // Schema 1 as well as seal 1: a session from before breaks existed, which is
    // the same vintage of build that wrote `emergency`.
    schemaVersion: 1,
    sessionState: 'locked',
    snapshot,
    anchor: {
      elapsedMs: 10 * MIN,
      wallClock: 1_700_000_000_000,
      uptimeSeconds: 3600,
      monotonicMs: 0,
    },
    protection: 'healthy',
    blockedAttempts: 4,
    clockAnomalies: 0,
    writtenAtWallClock: 1_700_000_000_000 + 10 * MIN,
  };
}

describe('exit test 13 — a pre-phase-8 profile in config.json', () => {
  it('loads cleanly rather than reporting a damaged file', () => {
    writeV1(join(dir, 'config.json'), {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      profiles: [
        {
          id: 'p1',
          name: 'Study',
          icon: 'shield',
          accent: 'blue',
          description: '',
          policy: v1Policy(),
          createdAtWallClock: 0,
          updatedAtWallClock: 0,
          builtIn: true,
        },
      ],
      schedules: [],
      handledOccurrences: ['2026-W01-mon-rule1'],
    });

    const load = new ConfigStore(dir, key).load();

    expect(load.problem).toBe(null);
    // Not `fresh`: a fresh load discards the file and re-seeds, which would throw
    // the user's own profiles away on the first launch after an update.
    expect(load.fresh).toBe(false);
    expect(load.config.profiles).toHaveLength(1);
    expect(load.config.profiles[0]?.name).toBe('Study');
    expect(load.config.handledOccurrences).toEqual(['2026-W01-mon-rule1']);
  });

  it('reports which version it came from, so the update can be logged once', () => {
    writeV1(join(dir, 'config.json'), {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      profiles: [],
      schedules: [],
      handledOccurrences: [],
    });
    expect(new ConfigStore(dir, key).load().migratedFrom).toBe(1);
  });

  it('re-seals at v2 on the next save', () => {
    const path = join(dir, 'config.json');
    writeV1(path, {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      profiles: [],
      schedules: [],
      handledOccurrences: [],
    });
    expect(sealVersionOnDisk(path)).toBe(1);

    const store = new ConfigStore(dir, key);
    store.save(store.load().config);

    expect(sealVersionOnDisk(path)).toBe(SEAL_VERSION);
    // Pinned to a literal rather than just the constant, so a future version
    // bump is felt here too: this test's whole point is proving a v1 file
    // reaches *whatever* the current version is, and a passing assertion
    // against the constant alone would keep passing even if the migration
    // chain silently stopped advancing a file past v2. 7 is the schedule-lock
    // lead-time step (schedule locks gain leadMs), on top of phase 15's
    // app-fields step (blockAction/windowTitles), on top of phase 12b's
    // breaks-restructuring step, on top of phase 11's urlRules-backfill
    // step, on top of phase 10's lock-backfill step, on top of phase 8's
    // emergency-removal step.
    expect(SEAL_VERSION).toBe(7);
    // And the rewritten file reads back with nothing to migrate.
    expect(new ConfigStore(dir, key).load().migratedFrom).toBe(null);
  });

  it('still refuses a v1 file whose profiles were edited by hand', () => {
    // Accepting an old version must not become accepting anything that claims to
    // be one. The seal means the same thing it always did.
    const path = join(dir, 'config.json');
    writeV1(path, {
      schemaVersion: CONFIG_SCHEMA_VERSION,
      profiles: [],
      schedules: [],
      handledOccurrences: [],
    });
    const sealed = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    sealed['payload'] = { schemaVersion: CONFIG_SCHEMA_VERSION, profiles: [{ id: 'x' }] };
    writeFileSync(path, JSON.stringify(sealed), 'utf8');

    const load = new ConfigStore(dir, key).load();
    expect(load.problem).toMatch(/HMAC/);
  });
});

describe('exit test 13 — a pre-phase-8 .cloak.json export', () => {
  it('imports cleanly and keeps the rules that were exported', () => {
    // Exports are plain unsealed JSON — deliberately, since a file a person may
    // open in an editor should be readable — so there is no seal to migrate here.
    // What has to survive is `assertPolicyValid`, which an import re-runs on
    // arbitrary text.
    const text = exportProfile(
      {
        id: 'p1',
        name: 'Study',
        icon: 'shield',
        accent: 'blue',
        description: 'From the old build',
        policy: v1Policy(),
        createdAtWallClock: 0,
        updatedAtWallClock: 0,
        builtIn: false,
      },
      1_700_000_000_000,
    );

    const imported = importProfile(text);
    expect(imported.name).toBe('Study');
    expect(imported.policy.lockdown).toEqual(v1Policy().lockdown);
  });

  it('carries no seal version at all, which is why it needs none', () => {
    const parsed = JSON.parse(
      exportProfile(
        {
          id: 'p1',
          name: 'Study',
          icon: 'shield',
          accent: 'blue',
          description: '',
          policy: v1Policy(),
          createdAtWallClock: 0,
          updatedAtWallClock: 0,
          builtIn: false,
        },
        0,
      ),
    ) as Record<string, unknown>;

    expect('sealVersion' in parsed).toBe(false);
    expect(parsed['kind']).toBe('cloak.profile');
  });
});

describe('exit test 13 — a sealed live snapshot from a pre-phase-8 build', () => {
  it('loads as ok rather than tampered', () => {
    writeV1(join(dir, 'state.json'), v1State());

    const outcome = new SessionStore(dir, key).load();
    expect(outcome.kind).toBe('ok');
  });

  it('resumes the session locked instead of entering failed', () => {
    // The whole point. A `failed` state here keeps every restriction applied
    // (design rule R4) and leaves the 48-hour reset as the only exit — two days
    // lost to a field being removed from a type.
    writeV1(join(dir, 'state.json'), v1State());

    const outcome = new SessionStore(dir, key).load();
    const decision = decideRecovery(outcome, 10 * MIN);

    expect(decision.action).toBe('resume-locked');
  });

  it('reads a version-1 schema as no breaks taken rather than rejecting it', () => {
    writeV1(join(dir, 'state.json'), v1State());

    const outcome = new SessionStore(dir, key).load();
    expect(outcome.kind).toBe('ok');
    if (outcome.kind !== 'ok') return;
    expect(outcome.state.schemaVersion).toBe(SCHEMA_VERSION);
    // Null, not a zeroed object: a session that predates breaks took none, and
    // `creditedBreakMs` reads null as zero. Inventing a record of breaks it never
    // had would be the wrong kind of helpful.
    expect(outcome.state.breaks).toBe(null);
  });

  it('re-seals at v2 on the next save', () => {
    const path = join(dir, 'state.json');
    writeV1(path, v1State());

    const store = new SessionStore(dir, key);
    const outcome = store.load();
    if (outcome.kind === 'ok') store.save(outcome.state);

    expect(sealVersionOnDisk(path)).toBe(SEAL_VERSION);
    expect(new SessionStore(dir, key).load().kind).toBe('ok');
  });

  it('still detects a shortened duration in a v1 file', () => {
    const path = join(dir, 'state.json');
    writeV1(path, v1State());
    const sealed = JSON.parse(readFileSync(path, 'utf8')) as {
      payload: { snapshot: { durationMs: number } };
    };
    sealed.payload.snapshot.durationMs = MIN;
    writeFileSync(path, JSON.stringify(sealed), 'utf8');

    const outcome = new SessionStore(dir, key).load();
    expect(outcome.kind).toBe('tampered');
  });
});

describe('exit test 13 — pre-phase-8 settings.json', () => {
  it('loads the stop code rather than losing it', () => {
    // Losing it is not a bypass — it makes leaving harder, not easier — but it
    // would silently take away the door the user set up, which is its own kind of
    // broken.
    const path = join(dir, 'settings.json');
    writeV1(path, {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      stopCode: {
        hash: { algorithm: 'scrypt', salt: 'abcd', hash: 'ef01', n: 16384, r: 8, p: 1 },
        kind: 'pin',
        setAtWallClock: 1_700_000_000_000,
      },
    });

    const load = new SettingsStore(dir, key).load();
    expect(load.problem).toBe(null);
    expect(load.settings.stopCode?.kind).toBe('pin');
  });

  it('re-seals at v2 on the next save', () => {
    const path = join(dir, 'settings.json');
    writeV1(path, { schemaVersion: SETTINGS_SCHEMA_VERSION, stopCode: null });

    const store = new SettingsStore(dir, key);
    store.save(store.load().settings);

    expect(sealVersionOnDisk(path)).toBe(SEAL_VERSION);
  });
});

describe('exit test 13 — the rehash is the load-bearing half', () => {
  /**
   * These two tests are the pair step 8.4 depends on.
   *
   * 8.4 deletes the last reader of `policy.emergency` and switches
   * `stripEmergencyFromPolicies` on inside `migrateV1ToV2`. Before that happens,
   * the strip has to be proven to leave a state file that still loads — and the
   * naive version of it has to be proven not to.
   */

  it('a stripped-and-rehashed snapshot loads as ok', () => {
    const migrated = stripEmergencyFromPolicies(v1State()) as {
      snapshot: { policy: Record<string, unknown>; policyHash: string };
    };
    expect('emergency' in migrated.snapshot.policy).toBe(false);

    writeV1(join(dir, 'state.json'), migrated);
    const outcome = new SessionStore(dir, key).load();

    expect(outcome.kind).toBe('ok');
    expect(decideRecovery(outcome, 10 * MIN).action).toBe('resume-locked');
  });

  it('a stripped snapshot with its old hash is caught as tampered', () => {
    // The failure the rehash exists to prevent, produced on purpose so that the
    // assertion above means something. A naive migration lands the user here.
    const state = v1State() as { snapshot: { policy: Policy; policyHash: string } };
    const { emergency: _retired, ...policyWithoutEmergency } = state.snapshot
      .policy as unknown as Record<string, unknown>;
    const naive = {
      ...state,
      snapshot: {
        ...state.snapshot,
        policy: policyWithoutEmergency,
        policyHash: state.snapshot.policyHash, // stale on purpose
      },
    };

    writeV1(join(dir, 'state.json'), naive);
    const outcome = new SessionStore(dir, key).load();

    expect(outcome.kind).toBe('tampered');
    if (outcome.kind === 'tampered') expect(outcome.detail).toMatch(/hash/);
    expect(decideRecovery(outcome, 10 * MIN).action).toBe('enter-failed');
  });

  it('the recomputed hash is the hash of the policy actually stored', () => {
    const migrated = stripEmergencyFromPolicies(v1State()) as {
      snapshot: { policy: Policy; policyHash: string };
    };
    expect(migrated.snapshot.policyHash).toBe(hashPolicy(migrated.snapshot.policy));
  });
});

describe('exit test 14 — history containing emergency unlocks', () => {
  /**
   * A journal is append-only and sealed line by line, so there is no rewriting it
   * even if that were wanted. The retired outcome therefore has to stay readable
   * for as long as the file exists, which is for ever.
   */

  const WEEK_START = Date.UTC(2026, 0, 5); // a Monday

  function withHistory(): SessionStore {
    const store = new SessionStore(dir, key);
    const line = (event: string, day: number, focusedMs: number, id: string): void => {
      const startedAt = WEEK_START + day * DAY + 9 * 3600_000;
      store.appendJournal({
        at: startedAt + focusedMs,
        event,
        sessionId: id,
        detail: JSON.stringify({
          focusedMs,
          blockedAttempts: 3,
          clockAnomalies: 0,
          profile: 'Study',
          startedAt,
          plannedMs: 50 * MIN,
        }),
      });
    };

    line('session-completed', 0, 50 * MIN, 's1');
    line('session-emergency-unlocked', 1, 12 * MIN, 's2');
    line('session-stopped', 2, 20 * MIN, 's3');
    line('session-emergency-unlocked', 3, 5 * MIN, 's4');
    return store;
  }

  it('parses every line, including the retired outcome', () => {
    const { entries, skipped } = withHistory().readJournal();

    expect(skipped).toBe(0);
    expect(entries).toHaveLength(4);
    expect(entries.map((e) => outcomeOf(e))).toEqual([
      'completed',
      'emergency-unlocked',
      'stopped',
      'emergency-unlocked',
    ]);
  });

  it('aggregates the retired outcome into the weekly totals', () => {
    const totals = aggregateWeek(withHistory().readJournal().entries, WEEK_START);

    expect(totals.sessions).toBe(4);
    expect(totals.focusedMs).toBe((50 + 12 + 20 + 5) * MIN);
    expect(totals.completed).toBe(1);
    // Both emergency unlocks and the stop count as ended early; only the two
    // unlocks are counted as unlocks.
    expect(totals.endedEarly).toBe(3);
    expect(totals.emergencyUnlocks).toBe(2);
    expect(totals.blockedAttempts).toBe(12);
  });

  it('keeps the two kinds of early exit apart', () => {
    // Folding `emergency-unlocked` into `stopped` would be the tidy migration and
    // the dishonest one: it rewrites what the user did. A session someone sat a
    // twenty-minute hold to leave is not a session they had the code for.
    const totals = aggregateWeek(withHistory().readJournal().entries, WEEK_START);
    expect(totals.emergencyUnlocks).toBeLessThan(totals.endedEarly);
  });

  it('reads a v1-sealed journal line written by the older build', () => {
    // `appendJournal` writes at the current version, so the lines above are v2.
    // A real history file from before the update is a mix of both.
    const store = new SessionStore(dir, key);
    const payload = {
      at: WEEK_START + 9 * 3600_000 + 12 * MIN,
      event: 'session-emergency-unlocked',
      sessionId: 'old-1',
      detail: JSON.stringify({
        focusedMs: 12 * MIN,
        startedAt: WEEK_START + 9 * 3600_000,
      }),
    };
    writeFileSync(
      store.journalPath,
      `${JSON.stringify({ payload, seal: computeSeal(payload, key), sealVersion: 1 })}\n`,
      'utf8',
    );

    const { entries, skipped } = store.readJournal();
    expect(skipped).toBe(0);
    expect(entries).toHaveLength(1);
    expect(aggregateWeek(entries, WEEK_START).emergencyUnlocks).toBe(1);
  });

  it('names the retired outcome as retired, so nothing writes a new one', () => {
    expect(isRetiredOutcome('emergency-unlocked')).toBe(true);
    expect(isRetiredOutcome('stopped')).toBe(false);
    expect(isRetiredOutcome('completed')).toBe(false);
  });
});
