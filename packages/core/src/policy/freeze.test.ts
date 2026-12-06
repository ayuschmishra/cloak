import { describe, expect, it } from 'vitest';
import { TamperedStateError, type Policy } from '@cloak/shared';
import { canonicalize, canonicalizePolicy } from './canonical.js';
import {
  assertPolicyUnmodified,
  deepFreeze,
  freezePolicy,
  hashPolicy,
  isPolicyUnmodified,
} from './freeze.js';
import { CODING_POLICY, STUDY_POLICY } from './defaults.js';

describe('canonicalize', () => {
  it('is insensitive to key order', () => {
    expect(canonicalize({ a: 1, b: 2 })).toBe(canonicalize({ b: 2, a: 1 }));
  });

  it('is insensitive to the order rules were typed in', () => {
    expect(canonicalize({ allow: ['b.com', 'a.com'] })).toBe(
      canonicalize({ allow: ['a.com', 'b.com'] }),
    );
  });

  it('de-duplicates repeated rules', () => {
    expect(canonicalize({ allow: ['a.com', 'a.com'] })).toBe(
      canonicalize({ allow: ['a.com'] }),
    );
  });

  it('preserves order in non-string arrays, where order may carry meaning', () => {
    expect(canonicalize({ x: [2, 1] })).not.toBe(canonicalize({ x: [1, 2] }));
  });

  it('drops undefined rather than emitting an unstable representation', () => {
    expect(canonicalize({ a: 1, b: undefined })).toBe(canonicalize({ a: 1 }));
  });

  it('recurses into nested objects', () => {
    expect(canonicalize({ o: { z: 1, a: 2 } })).toBe(canonicalize({ o: { a: 2, z: 1 } }));
  });
});

describe('hashing', () => {
  it('is stable across runs', () => {
    expect(hashPolicy(STUDY_POLICY)).toBe(hashPolicy(STUDY_POLICY));
  });

  it('is a sha-256 hex digest', () => {
    expect(hashPolicy(STUDY_POLICY)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('differs between different policies', () => {
    expect(hashPolicy(STUDY_POLICY)).not.toBe(hashPolicy(CODING_POLICY));
  });

  it('ignores cosmetic reordering of the allowlist', () => {
    const a: Policy = {
      ...CODING_POLICY,
      websites: { ...CODING_POLICY.websites, allow: ['github.com', 'localhost'] },
    };
    const b: Policy = {
      ...CODING_POLICY,
      websites: { ...CODING_POLICY.websites, allow: ['localhost', 'github.com'] },
    };
    expect(hashPolicy(a)).toBe(hashPolicy(b));
  });

  it.each([
    [
      'an added allow rule',
      (p: Policy): Policy => ({
        ...p,
        websites: { ...p.websites, allow: [...p.websites.allow, 'reddit.com'] },
      }),
    ],
    [
      'a removed deny rule',
      (p: Policy): Policy => ({
        ...p,
        websites: { ...p.websites, deny: p.websites.deny.slice(1) },
      }),
    ],
    ['a weakened lockdown level', (p: Policy): Policy => ({ ...p, lockdown: 'light' })],
    [
      // Stood in for "a shortened emergency hold" when phase 8.4 removed the
      // field. The case being covered is unchanged and has nothing to do with
      // the exit: a break policy is the other nested object under a policy, and
      // the risk this row guards is a hash computed over only the top level.
      // `base` below is always STUDY_POLICY-derived, whose break spec is
      // `'accrual'` — narrowed rather than asserted, so this stays correct if
      // that ever changes instead of silently mutating the wrong field.
      'a lengthened break allowance',
      (p: Policy): Policy => {
        if (p.breaks.spec.kind !== 'accrual') return p;
        return {
          ...p,
          breaks: {
            ...p.breaks,
            spec: {
              ...p.breaks.spec,
              totalBudgetMs: p.breaks.spec.totalBudgetMs + 60_000,
            },
          },
        };
      },
    ],
    [
      'a flipped default action',
      (p: Policy): Policy => ({
        ...p,
        websites: { ...p.websites, defaultAction: 'allow' },
      }),
    ],
    [
      'an extra allowed app',
      (p: Policy): Policy => ({
        ...p,
        apps: { ...p.apps, allow: [...p.apps.allow, 'steam.exe'] },
      }),
    ],
    [
      'a relaxed YouTube surface',
      (p: Policy): Policy => ({
        ...p,
        youtube: { ...p.youtube, surfaces: { ...p.youtube.surfaces, shorts: true } },
      }),
    ],
  ])('detects %s', (_label, mutate) => {
    // Seeded with deny rules so "removing one" is a real change, not a no-op.
    const base: Policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        deny: ['ads.example.com', 'tracker.example.com'],
      },
    };
    expect(hashPolicy(mutate(base))).not.toBe(hashPolicy(base));
  });
});

describe('deepFreeze', () => {
  it('freezes nested structures', () => {
    const o = deepFreeze({ a: { b: { c: [1, 2] } } });
    expect(Object.isFrozen(o.a.b.c)).toBe(true);
  });

  it('survives a shared reference appearing twice', () => {
    const shared = { x: 1 };
    expect(() => deepFreeze({ a: shared, b: shared })).not.toThrow();
  });
});

describe('freezePolicy', () => {
  it('makes mutation throw in strict mode', () => {
    const { policy } = freezePolicy(STUDY_POLICY);
    expect(() => {
      (policy as { lockdown: string }).lockdown = 'light';
    }).toThrow(TypeError);
    expect(() => {
      (policy.websites.allow as string[]).push('reddit.com');
    }).toThrow(TypeError);
  });

  it('clones, so the caller cannot reach into the snapshot afterwards', () => {
    const mutable: Policy = structuredClone(STUDY_POLICY);
    const { policy, policyHash } = freezePolicy(mutable);
    (mutable.websites.allow as string[]).push('reddit.com');
    expect(policy.websites.allow).not.toContain('reddit.com');
    expect(isPolicyUnmodified(policy, policyHash)).toBe(true);
  });

  it('produces a hash that matches the frozen policy', () => {
    const { policy, policyHash } = freezePolicy(STUDY_POLICY);
    expect(() => assertPolicyUnmodified(policy, policyHash)).not.toThrow();
  });

  it('the result itself is frozen', () => {
    const f = freezePolicy(STUDY_POLICY);
    expect(Object.isFrozen(f)).toBe(true);
  });
});

describe('tamper detection', () => {
  it('throws when a policy no longer matches its hash', () => {
    // The scenario: someone hand-edits the persisted state file to widen the
    // allowlist. The freeze cannot stop that; the hash is what catches it.
    const { policyHash } = freezePolicy(STUDY_POLICY);
    const forged: Policy = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, allow: ['reddit.com'] },
    };
    expect(() => assertPolicyUnmodified(forged, policyHash)).toThrow(TamperedStateError);
    expect(isPolicyUnmodified(forged, policyHash)).toBe(false);
  });

  it('reports both hashes so the failure is diagnosable', () => {
    const { policyHash } = freezePolicy(STUDY_POLICY);
    try {
      assertPolicyUnmodified(CODING_POLICY, policyHash);
      expect.unreachable('should have thrown');
    } catch (e) {
      expect((e as Error).message).toContain(policyHash.slice(0, 12));
      expect((e as { code: string }).code).toBe('E_TAMPERED');
    }
  });

  it('canonicalizePolicy is the serialisation the hash is taken over', () => {
    expect(canonicalizePolicy(STUDY_POLICY)).toBe(canonicalize(STUDY_POLICY));
  });
});
