import { describe, expect, it } from 'vitest';
import { TamperedStateError } from '@cloak/shared';
import {
  addAppFieldsToPolicies,
  addLockToPolicies,
  addScheduleLeadToPolicies,
  addUrlRulesToPolicies,
  migrateV1ToV2,
  migrateV2ToV3,
  migrateV3ToV4,
  migrateV4ToV5,
  migrateV5ToV6,
  migrateV6ToV7,
  readSealed,
  restructureBreaksInPolicies,
  stripEmergencyFromPolicies,
} from './migrate.js';
import { SEAL_VERSION, computeSeal, generateSealKey, seal } from './seal.js';
import { freezePolicy, hashPolicy } from '../policy/freeze.js';
import { STUDY_POLICY } from '../policy/defaults.js';

const key = generateSealKey();

/** A sealed file as a pre-phase-8 build wrote it: same HMAC, version 1. */
function sealedV1<T>(payload: T): unknown {
  return { payload, seal: computeSeal(payload, key), sealVersion: 1 };
}

/** A sealed file as a pre-phase-10 build wrote it: same HMAC, version 2. */
function sealedV2<T>(payload: T): unknown {
  return { payload, seal: computeSeal(payload, key), sealVersion: 2 };
}

/** A sealed file as a pre-phase-11 build wrote it: same HMAC, version 3. */
function sealedV3<T>(payload: T): unknown {
  return { payload, seal: computeSeal(payload, key), sealVersion: 3 };
}

/** A sealed file as a pre-phase-12b build wrote it: same HMAC, version 4. */
function sealedV4<T>(payload: T): unknown {
  return { payload, seal: computeSeal(payload, key), sealVersion: 4 };
}

/** A sealed file as a pre-phase-15 build wrote it: same HMAC, version 5. */
function sealedV5<T>(payload: T): unknown {
  return { payload, seal: computeSeal(payload, key), sealVersion: 5 };
}

/** A sealed file as a pre-schedule-lead build wrote it: same HMAC, version 6. */
function sealedV6<T>(payload: T): unknown {
  return { payload, seal: computeSeal(payload, key), sealVersion: 6 };
}

describe('readSealed', () => {
  it('reads a current file without migrating it', () => {
    const read = readSealed<{ a: number }>(seal({ a: 1 }, key), key);
    expect(read).toEqual({
      payload: { a: 1 },
      fromVersion: SEAL_VERSION,
      migrated: false,
    });
  });

  it('accepts a v1 file and reports where it came from', () => {
    const read = readSealed<{ a: number }>(sealedV1({ a: 1 }), key);
    expect(read.payload).toEqual({ a: 1 });
    expect(read.fromVersion).toBe(1);
    expect(read.migrated).toBe(true);
  });

  it('accepts a v2 file and runs only the v2→v3 step', () => {
    const read = readSealed<{ policy: Record<string, unknown> }>(
      sealedV2({ policy: { lockdown: 'strict' } }),
      key,
    );
    expect(read.fromVersion).toBe(2);
    expect(read.migrated).toBe(true);
    expect(read.payload.policy['lock']).toEqual({ kind: 'password' });
  });

  it('chains all five steps for a v1 file whose policy needs each of them', () => {
    const read = readSealed<{ policy: Record<string, unknown> }>(
      sealedV1({
        policy: {
          emergency: { available: true },
          lockdown: 'strict',
          websites: { allow: [] },
          apps: { allow: [], deny: [] },
          breaks: { enabled: true, earnRatio: 0.2, totalBudgetMs: 60 * 60_000 },
        },
      }),
      key,
    );
    expect('emergency' in read.payload.policy).toBe(false);
    expect(read.payload.policy['lock']).toEqual({ kind: 'password' });
    expect(
      (read.payload.policy['websites'] as Record<string, unknown>)['urlRules'],
    ).toEqual([]);
    const apps = read.payload.policy['apps'] as Record<string, unknown>;
    expect(apps['blockAction']).toBe('force-close');
    expect(apps['windowTitles']).toEqual([]);
    const breaks = read.payload.policy['breaks'] as Record<string, unknown>;
    expect(breaks['spec']).toEqual({
      kind: 'accrual',
      earnRatio: 0.2,
      totalBudgetMs: 60 * 60_000,
    });
    expect(breaks['gate']).toEqual({ kind: 'none' });
    expect('earnRatio' in breaks).toBe(false);
  });

  it('accepts a v3 file and runs only the v3→v4 step', () => {
    const read = readSealed<{ policy: Record<string, unknown> }>(
      sealedV3({ policy: { lockdown: 'strict', websites: { allow: [] } } }),
      key,
    );
    expect(read.fromVersion).toBe(3);
    expect(read.migrated).toBe(true);
    expect(
      (read.payload.policy['websites'] as Record<string, unknown>)['urlRules'],
    ).toEqual([]);
  });

  it('accepts a v4 file and runs only the v4→v5 step', () => {
    const read = readSealed<{ policy: Record<string, unknown> }>(
      sealedV4({
        policy: {
          lockdown: 'strict',
          breaks: { enabled: true, earnRatio: 0.2, totalBudgetMs: 60 * 60_000 },
        },
      }),
      key,
    );
    expect(read.fromVersion).toBe(4);
    expect(read.migrated).toBe(true);
    const breaks = read.payload.policy['breaks'] as Record<string, unknown>;
    expect(breaks['spec']).toEqual({
      kind: 'accrual',
      earnRatio: 0.2,
      totalBudgetMs: 60 * 60_000,
    });
    expect(breaks['gate']).toEqual({ kind: 'none' });
  });

  it('accepts a v5 file and runs only the v5→v6 step', () => {
    const read = readSealed<{ policy: Record<string, unknown> }>(
      sealedV5({ policy: { lockdown: 'strict', apps: { allow: [], deny: [] } } }),
      key,
    );
    expect(read.fromVersion).toBe(5);
    expect(read.migrated).toBe(true);
    const apps = read.payload.policy['apps'] as Record<string, unknown>;
    expect(apps['blockAction']).toBe('force-close');
    expect(apps['windowTitles']).toEqual([]);
  });

  it('rejects a v1 file whose payload was edited', () => {
    // The point of accepting v1 at all is that the HMAC still means something.
    // An old file is old, not trusted.
    const forged = { ...(sealedV1({ endsAt: 100 }) as object), payload: { endsAt: 1 } };
    expect(() => readSealed(forged, key)).toThrow(TamperedStateError);
  });

  it('rejects a v1 file sealed with a different key', () => {
    expect(() => readSealed(sealedV1({ a: 1 }), generateSealKey())).toThrow(
      TamperedStateError,
    );
  });

  it('rejects a version this build does not know', () => {
    // A file from a *future* build. Reading its payload as the current shape is
    // exactly the failure the version field exists to prevent, so it is refused
    // before the HMAC is even considered.
    const future = {
      payload: { a: 1 },
      seal: computeSeal({ a: 1 }, key),
      sealVersion: 8,
    };
    expect(() => readSealed(future, key)).toThrow(/unknown seal version 8/);
  });

  it('rejects something that is not a sealed file at all', () => {
    expect(() => readSealed({ a: 1 }, key)).toThrow(TamperedStateError);
  });
});

describe('migrateV1ToV2', () => {
  it('is idempotent, so a double migration cannot corrupt anything', () => {
    const once = migrateV1ToV2({ a: 1, policy: { emergency: { available: true } } });
    expect(migrateV1ToV2(once)).toEqual(once);
  });
});

describe('stripEmergencyFromPolicies', () => {
  it('removes emergency from a policy', () => {
    const out = stripEmergencyFromPolicies({
      policy: { emergency: { available: true }, blockApps: [] },
    }) as { policy: Record<string, unknown> };
    expect('emergency' in out.policy).toBe(false);
    expect(out.policy['blockApps']).toEqual([]);
  });

  it('rehashes a policyHash sitting beside a stripped policy', () => {
    /*
     * This is the assertion the whole migration exists for. A snapshot stores the
     * hash of its policy *including* emergency; strip the field without
     * rehashing and `isPolicyUnmodified` reports a live locked session as
     * tampered, which under R4 leaves the machine restricted with only the
     * 48-hour reset as a way out.
     *
     * The fixture has to be built by hand, and that is worth a note: this test
     * used to pass `freezePolicy(STUDY_POLICY)` straight in, because the shipped
     * policy carried an emergency block. It does not any more, so that version
     * of the test was stripping a field that was not there and asserting the
     * hash changed anyway. What a v1 file on disk looks like is no longer
     * something the current types can produce, so it is spelled out instead.
     */
    const v1Policy = {
      ...STUDY_POLICY,
      emergency: { available: true, holdSeconds: 60, requirePassword: false },
    };
    const v1Hash = hashPolicy(v1Policy);
    // `canonicalize` walks every own property rather than a fixed field list, so
    // the block really was part of the hash. If it were not, this migration would
    // be doing nothing and this test would be the thing that said so.
    expect(v1Hash).not.toBe(hashPolicy(STUDY_POLICY));

    const out = stripEmergencyFromPolicies({
      policy: v1Policy,
      policyHash: v1Hash,
    }) as { policy: Record<string, unknown>; policyHash: string };

    expect('emergency' in out.policy).toBe(false);
    expect(out.policyHash).not.toBe(v1Hash);
    expect(out.policyHash).toBe(hashPolicy(out.policy as never));
    // And it lands on the hash the current build computes for the same policy,
    // which is what lets a migrated session keep running rather than stopping.
    expect(out.policyHash).toBe(freezePolicy(STUDY_POLICY).policyHash);
  });

  it('leaves an already-migrated policy and its hash exactly as they are', () => {
    // The common case by far, since this runs over every file it reads. A
    // rehash-on-principle here would be harmless today and a latent bug the
    // moment anything else in the payload is hashed.
    const { policy, policyHash } = freezePolicy(STUDY_POLICY);
    const out = stripEmergencyFromPolicies({ policy, policyHash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };
    expect(out.policyHash).toBe(policyHash);
  });

  it('reaches a policy nested in an array, as config.json stores them', () => {
    const out = stripEmergencyFromPolicies({
      schemaVersion: 1,
      profiles: [
        { id: 'a', policy: { emergency: { available: true }, blockApps: [] } },
        { id: 'b', policy: { emergency: { available: false }, blockApps: ['x'] } },
      ],
    }) as { profiles: { policy: Record<string, unknown> }[] };

    expect(out.profiles.map((p) => 'emergency' in p.policy)).toEqual([false, false]);
    expect(out.profiles[1]?.policy['blockApps']).toEqual(['x']);
  });

  it('invents no hash for a profile that never had one', () => {
    // A profile's policy is not what a session enforces, so no hash is stored
    // beside it. Adding one would put a field on disk no reader expects.
    const out = stripEmergencyFromPolicies({
      id: 'a',
      policy: { emergency: { available: true } },
    }) as Record<string, unknown>;
    expect('policyHash' in out).toBe(false);
  });

  it('leaves an emergency field that is not inside a policy alone', () => {
    // Guessing at every field named `emergency` is how a migration eats data it
    // was never asked to touch.
    const out = stripEmergencyFromPolicies({
      emergency: { contactNumber: '999' },
      notes: { emergency: 'keep me' },
    });
    expect(out).toEqual({
      emergency: { contactNumber: '999' },
      notes: { emergency: 'keep me' },
    });
  });

  it('is idempotent', () => {
    const once = stripEmergencyFromPolicies({
      policy: { emergency: { available: true }, blockApps: [] },
    });
    expect(stripEmergencyFromPolicies(once)).toEqual(once);
  });

  it('passes primitives and null through untouched', () => {
    expect(stripEmergencyFromPolicies(null)).toBe(null);
    expect(stripEmergencyFromPolicies(5)).toBe(5);
    expect(stripEmergencyFromPolicies('x')).toBe('x');
  });
});

describe('addLockToPolicies (parity plan phase 10)', () => {
  it('adds a password lock to a policy that has none', () => {
    const out = addLockToPolicies({
      policy: { lockdown: 'strict', blockApps: [] },
    }) as { policy: Record<string, unknown> };
    expect(out.policy['lock']).toEqual({ kind: 'password' });
    expect(out.policy['blockApps']).toEqual([]);
  });

  it('rehashes a policyHash sitting beside a backfilled policy', () => {
    // The same load-bearing assertion as the emergency migration's: a v2
    // snapshot's stored hash covers a policy without `lock`, so adding the
    // field without rehashing is exactly what turns a live locked session
    // into one `isPolicyUnmodified` reports as tampered.
    const { lock: _lock, ...v2Policy } = STUDY_POLICY;
    const v2Hash = hashPolicy(v2Policy as never);

    const out = addLockToPolicies({ policy: v2Policy, policyHash: v2Hash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };

    expect(out.policyHash).not.toBe(v2Hash);
    expect(out.policyHash).toBe(hashPolicy(out.policy as never));
    // And it lands on the hash the current build computes for the same
    // policy, which is what lets a migrated session keep running.
    expect(out.policyHash).toBe(freezePolicy(STUDY_POLICY).policyHash);
  });

  it('leaves an already-migrated policy and its hash exactly as they are', () => {
    const { policy, policyHash } = freezePolicy(STUDY_POLICY);
    const out = addLockToPolicies({ policy, policyHash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };
    expect(out.policyHash).toBe(policyHash);
  });

  it('reaches a policy nested in an array, as config.json stores them', () => {
    const out = addLockToPolicies({
      schemaVersion: 1,
      profiles: [
        { id: 'a', policy: { lockdown: 'light' } },
        { id: 'b', policy: { lockdown: 'strict', lock: { kind: 'timer' } } },
      ],
    }) as { profiles: { policy: Record<string, unknown> }[] };

    expect(out.profiles[0]?.policy['lock']).toEqual({ kind: 'password' });
    // Already had one — left exactly as it was, not overwritten.
    expect(out.profiles[1]?.policy['lock']).toEqual({ kind: 'timer' });
  });

  it('invents no hash for a profile that never had one', () => {
    const out = addLockToPolicies({
      id: 'a',
      policy: { lockdown: 'light' },
    }) as Record<string, unknown>;
    expect('policyHash' in out).toBe(false);
  });

  it('is idempotent', () => {
    const once = addLockToPolicies({ policy: { lockdown: 'strict' } });
    expect(addLockToPolicies(once)).toEqual(once);
  });

  it('passes primitives and null through untouched', () => {
    expect(addLockToPolicies(null)).toBe(null);
    expect(addLockToPolicies(5)).toBe(5);
    expect(addLockToPolicies('x')).toBe('x');
  });
});

describe('migrateV2ToV3', () => {
  it('is addLockToPolicies, named for the version step it performs', () => {
    const payload = { policy: { lockdown: 'strict' } };
    expect(migrateV2ToV3(payload)).toEqual(addLockToPolicies(payload));
  });
});

describe('addUrlRulesToPolicies (parity plan phase 11)', () => {
  it('adds an empty urlRules to a websites policy that has none', () => {
    const out = addUrlRulesToPolicies({
      policy: { lockdown: 'strict', websites: { allow: ['github.com'] } },
    }) as { policy: { websites: Record<string, unknown> } };
    expect(out.policy.websites['urlRules']).toEqual([]);
    expect(out.policy.websites['allow']).toEqual(['github.com']);
  });

  it('rehashes a policyHash sitting beside a backfilled policy', () => {
    // Same load-bearing assertion as the lock migration's: a v3 snapshot's
    // stored hash covers a policy whose websites has no `urlRules`, so adding
    // the field without rehashing is exactly what turns a live locked session
    // into one `isPolicyUnmodified` reports as tampered.
    const { urlRules: _urlRules, ...websitesWithoutUrlRules } = STUDY_POLICY.websites;
    const v3Policy = { ...STUDY_POLICY, websites: websitesWithoutUrlRules };
    const v3Hash = hashPolicy(v3Policy as never);

    const out = addUrlRulesToPolicies({ policy: v3Policy, policyHash: v3Hash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };

    expect(out.policyHash).not.toBe(v3Hash);
    expect(out.policyHash).toBe(hashPolicy(out.policy as never));
    expect(out.policyHash).toBe(freezePolicy(STUDY_POLICY).policyHash);
  });

  it('leaves an already-migrated policy and its hash exactly as they are', () => {
    const { policy, policyHash } = freezePolicy(STUDY_POLICY);
    const out = addUrlRulesToPolicies({ policy, policyHash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };
    expect(out.policyHash).toBe(policyHash);
  });

  it('reaches a policy nested in an array, as config.json stores them', () => {
    const out = addUrlRulesToPolicies({
      schemaVersion: 1,
      profiles: [
        { id: 'a', policy: { lockdown: 'light', websites: { allow: [] } } },
        {
          id: 'b',
          policy: {
            lockdown: 'strict',
            websites: { allow: [], urlRules: [{ pattern: '*', action: 'deny' }] },
          },
        },
      ],
    }) as { profiles: { policy: { websites: Record<string, unknown> } }[] };

    expect(out.profiles[0]?.policy.websites['urlRules']).toEqual([]);
    // Already had one — left exactly as it was, not overwritten.
    expect(out.profiles[1]?.policy.websites['urlRules']).toEqual([
      { pattern: '*', action: 'deny' },
    ]);
  });

  it('leaves a policy with no websites field alone, rather than inventing one', () => {
    const out = addUrlRulesToPolicies({
      policy: { lockdown: 'light' },
    }) as { policy: Record<string, unknown> };
    expect('websites' in out.policy).toBe(false);
  });

  it('invents no hash for a profile that never had one', () => {
    const out = addUrlRulesToPolicies({
      id: 'a',
      policy: { lockdown: 'light', websites: { allow: [] } },
    }) as Record<string, unknown>;
    expect('policyHash' in out).toBe(false);
  });

  it('is idempotent', () => {
    const once = addUrlRulesToPolicies({
      policy: { lockdown: 'strict', websites: { allow: [] } },
    });
    expect(addUrlRulesToPolicies(once)).toEqual(once);
  });

  it('passes primitives and null through untouched', () => {
    expect(addUrlRulesToPolicies(null)).toBe(null);
    expect(addUrlRulesToPolicies(5)).toBe(5);
    expect(addUrlRulesToPolicies('x')).toBe('x');
  });
});

describe('migrateV3ToV4', () => {
  it('is addUrlRulesToPolicies, named for the version step it performs', () => {
    const payload = { policy: { lockdown: 'strict', websites: { allow: [] } } };
    expect(migrateV3ToV4(payload)).toEqual(addUrlRulesToPolicies(payload));
  });
});

describe('restructureBreaksInPolicies (parity plan phase 12b)', () => {
  it('nests earnRatio/totalBudgetMs under spec, and adds gate', () => {
    const out = restructureBreaksInPolicies({
      policy: {
        lockdown: 'strict',
        breaks: { enabled: true, earnRatio: 0.3, totalBudgetMs: 40 * 60_000 },
      },
    }) as { policy: { breaks: Record<string, unknown> } };
    expect(out.policy.breaks['spec']).toEqual({
      kind: 'accrual',
      earnRatio: 0.3,
      totalBudgetMs: 40 * 60_000,
    });
    expect(out.policy.breaks['gate']).toEqual({ kind: 'none' });
    expect(out.policy.breaks['enabled']).toBe(true);
    expect('earnRatio' in out.policy.breaks).toBe(false);
    expect('totalBudgetMs' in out.policy.breaks).toBe(false);
  });

  it('falls back to the shipped defaults for a hand-edited breaks block missing either number', () => {
    const out = restructureBreaksInPolicies({
      policy: { lockdown: 'strict', breaks: { enabled: true } },
    }) as { policy: { breaks: Record<string, unknown> } };
    expect(out.policy.breaks['spec']).toEqual({
      kind: 'accrual',
      earnRatio: 0.2,
      totalBudgetMs: 60 * 60_000,
    });
  });

  it('rehashes a policyHash sitting beside a restructured policy', () => {
    // Same load-bearing assertion as every migration before it: a v4
    // snapshot's stored hash covers a policy whose breaks has no `spec`, so
    // restructuring without rehashing is exactly what turns a live locked
    // session into one `isPolicyUnmodified` reports as tampered.
    const v4Breaks = {
      enabled: STUDY_POLICY.breaks.enabled,
      maxBreakMs: STUDY_POLICY.breaks.maxBreakMs,
      minBreakMs: STUDY_POLICY.breaks.minBreakMs,
      cooldownMs: STUDY_POLICY.breaks.cooldownMs,
      relief: STUDY_POLICY.breaks.relief,
      earnRatio: 0.2,
      totalBudgetMs: 60 * 60_000,
    };
    const v4Policy = { ...STUDY_POLICY, breaks: v4Breaks };
    const v4Hash = hashPolicy(v4Policy as never);

    const out = restructureBreaksInPolicies({ policy: v4Policy, policyHash: v4Hash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };

    expect(out.policyHash).not.toBe(v4Hash);
    expect(out.policyHash).toBe(hashPolicy(out.policy as never));
    expect(out.policyHash).toBe(freezePolicy(STUDY_POLICY).policyHash);
  });

  it('leaves an already-migrated policy and its hash exactly as they are', () => {
    const { policy, policyHash } = freezePolicy(STUDY_POLICY);
    const out = restructureBreaksInPolicies({ policy, policyHash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };
    expect(out.policyHash).toBe(policyHash);
  });

  it('reaches a policy nested in an array, as config.json stores them', () => {
    const out = restructureBreaksInPolicies({
      schemaVersion: 1,
      profiles: [
        { id: 'a', policy: { lockdown: 'light', breaks: { earnRatio: 0.1 } } },
        {
          id: 'b',
          policy: {
            lockdown: 'strict',
            breaks: { spec: { kind: 'sessions', allowedUses: 3, useMs: 5 * 60_000 } },
          },
        },
      ],
    }) as { profiles: { policy: { breaks: Record<string, unknown> } }[] };

    expect(out.profiles[0]?.policy.breaks['spec']).toMatchObject({ kind: 'accrual' });
    // Already had a spec — left exactly as it was, not overwritten or gated.
    expect(out.profiles[1]?.policy.breaks['spec']).toEqual({
      kind: 'sessions',
      allowedUses: 3,
      useMs: 5 * 60_000,
    });
    expect('gate' in (out.profiles[1]?.policy.breaks ?? {})).toBe(false);
  });

  it('leaves a policy with no breaks field alone, rather than inventing one', () => {
    const out = restructureBreaksInPolicies({
      policy: { lockdown: 'light' },
    }) as { policy: Record<string, unknown> };
    expect('breaks' in out.policy).toBe(false);
  });

  it('invents no hash for a profile that never had one', () => {
    const out = restructureBreaksInPolicies({
      id: 'a',
      policy: { lockdown: 'light', breaks: { earnRatio: 0.2 } },
    }) as Record<string, unknown>;
    expect('policyHash' in out).toBe(false);
  });

  it('is idempotent', () => {
    const once = restructureBreaksInPolicies({
      policy: {
        lockdown: 'strict',
        breaks: { earnRatio: 0.2, totalBudgetMs: 60 * 60_000 },
      },
    });
    expect(restructureBreaksInPolicies(once)).toEqual(once);
  });

  it('passes primitives and null through untouched', () => {
    expect(restructureBreaksInPolicies(null)).toBe(null);
    expect(restructureBreaksInPolicies(5)).toBe(5);
    expect(restructureBreaksInPolicies('x')).toBe('x');
  });
});

describe('migrateV4ToV5', () => {
  it('is restructureBreaksInPolicies, named for the version step it performs', () => {
    const payload = { policy: { lockdown: 'strict', breaks: { earnRatio: 0.2 } } };
    expect(migrateV4ToV5(payload)).toEqual(restructureBreaksInPolicies(payload));
  });
});

describe('addAppFieldsToPolicies (parity plan phase 15)', () => {
  it('adds blockAction and windowTitles, leaving the rest of apps alone', () => {
    const out = addAppFieldsToPolicies({
      policy: {
        lockdown: 'strict',
        apps: { allow: ['code.exe'], deny: ['steam.exe'], terminateOnLaunch: true },
      },
    }) as { policy: { apps: Record<string, unknown> } };
    expect(out.policy.apps['blockAction']).toBe('force-close');
    expect(out.policy.apps['windowTitles']).toEqual([]);
    expect(out.policy.apps['allow']).toEqual(['code.exe']);
    expect(out.policy.apps['terminateOnLaunch']).toBe(true);
  });

  it('keeps either field that a hand-edited apps block already set', () => {
    const out = addAppFieldsToPolicies({
      policy: {
        lockdown: 'strict',
        apps: { allow: [], deny: [], blockAction: 'minimize' },
      },
    }) as { policy: { apps: Record<string, unknown> } };
    expect(out.policy.apps['blockAction']).toBe('minimize');
    expect(out.policy.apps['windowTitles']).toEqual([]);
  });

  it('rehashes a policyHash sitting beside a changed policy', () => {
    const v5Apps = {
      allow: STUDY_POLICY.apps.allow,
      deny: STUDY_POLICY.apps.deny,
      defaultAction: STUDY_POLICY.apps.defaultAction,
      terminateOnLaunch: STUDY_POLICY.apps.terminateOnLaunch,
      allowedBrowsers: STUDY_POLICY.apps.allowedBrowsers,
    };
    const v5Policy = { ...STUDY_POLICY, apps: v5Apps };
    const v5Hash = hashPolicy(v5Policy as never);

    const out = addAppFieldsToPolicies({ policy: v5Policy, policyHash: v5Hash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };
    expect(out.policyHash).not.toBe(v5Hash);
    expect(out.policyHash).toBe(hashPolicy(out.policy as never));
    expect(out.policyHash).toBe(freezePolicy(STUDY_POLICY).policyHash);
  });

  it('leaves an already-migrated apps block and its hash as they are', () => {
    const { policy, policyHash } = freezePolicy(STUDY_POLICY);
    const out = addAppFieldsToPolicies({ policy, policyHash }) as {
      policyHash: string;
    };
    expect(out.policyHash).toBe(policyHash);
  });

  it('leaves a policy with no apps field alone', () => {
    const out = addAppFieldsToPolicies({ policy: { lockdown: 'light' } }) as {
      policy: Record<string, unknown>;
    };
    expect('apps' in out.policy).toBe(false);
  });

  it('is idempotent, and passes primitives through', () => {
    const once = addAppFieldsToPolicies({ policy: { apps: { allow: [], deny: [] } } });
    expect(addAppFieldsToPolicies(once)).toEqual(once);
    expect(addAppFieldsToPolicies(null)).toBe(null);
    expect(addAppFieldsToPolicies(7)).toBe(7);
  });
});

describe('migrateV5ToV6', () => {
  it('is addAppFieldsToPolicies, named for the version step it performs', () => {
    const payload = { policy: { apps: { allow: [], deny: [] } } };
    expect(migrateV5ToV6(payload)).toEqual(addAppFieldsToPolicies(payload));
  });
});

describe('addScheduleLeadToPolicies (schedule-lock lead time)', () => {
  const ONE_DAY = 24 * 60 * 60_000;

  it('backfills a schedule lock with the old fixed 24-hour lead', () => {
    const out = addScheduleLeadToPolicies({
      policy: {
        lockdown: 'strict',
        lock: {
          kind: 'schedule',
          daysOfWeek: [1],
          startMinuteOfDay: 60,
          endMinuteOfDay: 120,
        },
      },
    }) as { policy: { lock: Record<string, unknown> } };
    expect(out.policy.lock['leadMs']).toBe(ONE_DAY);
    expect(out.policy.lock['daysOfWeek']).toEqual([1]);
  });

  it('leaves a schedule lock that already names a lead alone', () => {
    const lock = {
      kind: 'schedule',
      daysOfWeek: [1],
      startMinuteOfDay: 60,
      endMinuteOfDay: 120,
      leadMs: 30 * 60_000,
    };
    const out = addScheduleLeadToPolicies({ policy: { lock } }) as {
      policy: { lock: Record<string, unknown> };
    };
    expect(out.policy.lock['leadMs']).toBe(30 * 60_000);
  });

  it('leaves a password, timer, delay or timeRange lock untouched', () => {
    for (const lock of [
      { kind: 'password' },
      { kind: 'timer' },
      { kind: 'delay', delayMs: 60_000 },
      { kind: 'timeRange', daysOfWeek: [1], startMinuteOfDay: 60, endMinuteOfDay: 120 },
    ]) {
      const out = addScheduleLeadToPolicies({ policy: { lock } }) as {
        policy: { lock: Record<string, unknown> };
      };
      expect('leadMs' in out.policy.lock).toBe(false);
    }
  });

  it('rehashes a policyHash sitting beside a changed schedule lock', () => {
    const policy = {
      ...STUDY_POLICY,
      lock: {
        kind: 'schedule',
        daysOfWeek: [1],
        startMinuteOfDay: 60,
        endMinuteOfDay: 120,
      },
    };
    const oldHash = hashPolicy(policy as never);
    const out = addScheduleLeadToPolicies({ policy, policyHash: oldHash }) as {
      policy: Record<string, unknown>;
      policyHash: string;
    };
    expect(out.policyHash).not.toBe(oldHash);
    expect(out.policyHash).toBe(hashPolicy(out.policy as never));
  });

  it('is idempotent, and passes primitives through', () => {
    const once = addScheduleLeadToPolicies({
      policy: {
        lock: {
          kind: 'schedule',
          daysOfWeek: [1],
          startMinuteOfDay: 60,
          endMinuteOfDay: 120,
        },
      },
    });
    expect(addScheduleLeadToPolicies(once)).toEqual(once);
    expect(addScheduleLeadToPolicies(null)).toBe(null);
    expect(addScheduleLeadToPolicies(7)).toBe(7);
  });
});

describe('migrateV6ToV7', () => {
  it('is addScheduleLeadToPolicies, named for the version step it performs', () => {
    const payload = {
      policy: {
        lock: {
          kind: 'schedule',
          daysOfWeek: [1],
          startMinuteOfDay: 60,
          endMinuteOfDay: 120,
        },
      },
    };
    expect(migrateV6ToV7(payload)).toEqual(addScheduleLeadToPolicies(payload));
  });

  it('readSealed carries a v6 schedule lock all the way to the current shape', () => {
    const read = readSealed<{ policy: { lock: Record<string, unknown> } }>(
      sealedV6({
        policy: {
          lock: {
            kind: 'schedule',
            daysOfWeek: [2],
            startMinuteOfDay: 60,
            endMinuteOfDay: 120,
          },
        },
      }),
      key,
    );
    expect(read.fromVersion).toBe(6);
    expect(read.migrated).toBe(true);
    expect(read.payload.policy.lock['leadMs']).toBe(24 * 60 * 60_000);
  });
});
