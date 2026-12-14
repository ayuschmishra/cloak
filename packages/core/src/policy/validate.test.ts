import { describe, expect, it } from 'vitest';
import {
  BREAK_HARD_MAX_MS,
  DEFAULT_ACCRUAL_SPEC,
  DEFAULT_BREAK_POLICY,
  PolicyValidationError,
  type Policy,
} from '@cloak/shared';
import { assertPolicyValid, validatePolicy } from './validate.js';
import {
  BUILT_IN_PROFILES,
  CUSTOM_POLICY,
  STUDY_POLICY,
  seedProfiles,
} from './defaults.js';

const errorsOf = (p: Policy): string[] =>
  validatePolicy(p)
    .filter((i) => i.severity === 'error')
    .map((i) => i.field);
const warningsOf = (p: Policy): string[] =>
  validatePolicy(p)
    .filter((i) => i.severity === 'warning')
    .map((i) => i.field);

describe('built-in profiles are valid', () => {
  it.each(BUILT_IN_PROFILES.map((p) => [p.name, p.policy] as const))(
    '%s has no validation errors',
    (_name, policy) => {
      expect(errorsOf(policy)).toEqual([]);
      expect(() => assertPolicyValid(policy)).not.toThrow();
    },
  );

  it('no built-in carries a way out that a profile could configure away', () => {
    /*
     * Design rule R1, checked on the shipped defaults rather than in theory.
     *
     * What stood here until phase 8.4 asserted `policy.emergency.available` was
     * true on every shipped profile and its hold time inside sane bounds. The
     * replacement is *weaker* precisely because the guarantee got stronger:
     * there is no longer a policy field that can turn the way out off, so there
     * is nothing left to assert is switched on. What is still worth asserting is
     * that the field really is gone from the shipped data — a leftover would be
     * read by nothing and would mislead everybody looking at a profile file.
     */
    for (const p of BUILT_IN_PROFILES) {
      expect(p.policy).not.toHaveProperty('emergency');
      expect(validatePolicy(p.policy).map((i) => i.field)).not.toContain(
        'emergency.available',
      );
    }
  });

  it('seeds four profiles that cannot be deleted', () => {
    const seeded = seedProfiles(1_700_000_000_000);
    expect(seeded).toHaveLength(4);
    expect(seeded.every((p) => p.builtIn)).toBe(true);
    expect(new Set(seeded.map((p) => p.id)).size).toBe(4);
  });
});

describe('the way out is not configuration any more', () => {
  /*
   * Seven tests stood here, and every one of them guarded a field: a hold time
   * floor, a hold time ceiling, the documented presets, a fractional hold, an
   * empty confirmation phrase, a negative cooldown, and a forged policy that
   * arrived with `available: false`. All seven went with the emergency unlock in
   * phase 8.4, and the shape of what replaces them is the argument for the
   * change: a validator can only defend the fields a policy has, and the 48-hour
   * reset has none.
   *
   * So what is left to test is the absence itself — that a policy carrying an
   * emergency block is not quietly honoured by some surviving reader, and that
   * nothing in the validator still reports on one. `validate.ts` explains the
   * same thing from the other side.
   */

  it('ignores an emergency block rather than validating it', () => {
    // The worst outcome would not be a crash. It would be this object being
    // accepted *and* consulted, giving a hand-edited profile a say in how
    // quickly the machine lets go.
    const withRetiredBlock = {
      ...STUDY_POLICY,
      emergency: { available: false, holdSeconds: 999_999, requirePassword: true },
    } as unknown as Policy;

    expect(errorsOf(withRetiredBlock)).toEqual([]);
    expect(validatePolicy(withRetiredBlock).map((i) => i.field)).not.toContain(
      'emergency.available',
    );
  });

  it('reports nothing under an "emergency." field on any shipped policy', () => {
    for (const p of BUILT_IN_PROFILES) {
      for (const issue of validatePolicy(p.policy)) {
        expect(issue.field.startsWith('emergency')).toBe(false);
      }
    }
  });
});

describe('lockdown coherence', () => {
  it('accepts allow-by-default at strict: blocking everything (*.*) is the user’s choice', () => {
    const open: Policy = {
      ...STUDY_POLICY,
      lockdown: 'strict',
      websites: { ...STUDY_POLICY.websites, defaultAction: 'allow' },
    };
    expect(errorsOf(open)).toEqual([]);
  });

  it('accepts allow-by-default at light, which is a denylist', () => {
    expect(errorsOf(CUSTOM_POLICY)).toEqual([]);
  });
});

describe('website rules', () => {
  it('rejects a domain it cannot parse', () => {
    const bad: Policy = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, allow: ['not a domain'] },
    };
    expect(errorsOf(bad)).toContain('websites');
  });

  it('warns about a bare TLD rather than blocking it', () => {
    // Almost certainly a typo, but it is the user's machine and their call.
    const p: Policy = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, allow: ['com'] },
    };
    expect(warningsOf(p)).toContain('websites');
    expect(errorsOf(p)).toEqual([]);
  });

  it('warns when nothing at all is allowed', () => {
    const p: Policy = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, allow: [], allowCategories: [] },
    };
    expect(warningsOf(p)).toContain('websites.allow');
  });
});

describe('youtube rules', () => {
  it('rejects a malformed video id', () => {
    const p: Policy = {
      ...STUDY_POLICY,
      youtube: { ...STUDY_POLICY.youtube, allowedVideos: ['tooshort'] },
    };
    expect(errorsOf(p)).toContain('youtube.allowedVideos');
  });

  it('accepts a well-formed one', () => {
    const p: Policy = {
      ...STUDY_POLICY,
      youtube: { ...STUDY_POLICY.youtube, allowedVideos: ['aircAruvnKk'] },
    };
    expect(errorsOf(p)).toEqual([]);
  });
});

describe('assertPolicyValid', () => {
  it('throws with every error listed', () => {
    const bad: Policy = {
      ...STUDY_POLICY,
      lockdown: 'strict',
      websites: {
        ...STUDY_POLICY.websites,
        defaultAction: 'allow',
        allow: ['bad domain', 'worse domain'],
        deny: ['also bad'],
      },
    };
    try {
      assertPolicyValid(bad);
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(PolicyValidationError);
      expect((e as PolicyValidationError).issues.length).toBeGreaterThanOrEqual(3);
    }
  });

  it('passes a policy with warnings but no errors', () => {
    const p: Policy = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, allow: ['com'] },
    };
    expect(() => assertPolicyValid(p)).not.toThrow();
  });
});

describe('break rules', () => {
  const withBreaks = (over: Partial<Policy['breaks']>): Policy => ({
    ...STUDY_POLICY,
    breaks: { ...DEFAULT_BREAK_POLICY, ...over },
  });
  /** Overrides fields on the default `'accrual'` spec specifically. */
  const withAccrual = (
    over: Partial<Extract<Policy['breaks']['spec'], { kind: 'accrual' }>>,
  ): Policy => withBreaks({ spec: { ...DEFAULT_ACCRUAL_SPEC, ...over } });

  it('accepts the shipped defaults', () => {
    expect(errorsOf(withBreaks({}))).toEqual([]);
  });

  it('refuses a single break longer than the hard ceiling', () => {
    // The ceiling exists because a "break" long enough to be an evening is not a
    // break; it is a session that quietly stopped counting.
    expect(errorsOf(withBreaks({ maxBreakMs: BREAK_HARD_MAX_MS + 60_000 }))).toContain(
      'breaks.maxBreakMs',
    );
    expect(errorsOf(withBreaks({ maxBreakMs: BREAK_HARD_MAX_MS }))).toEqual([]);
  });

  it('refuses an earn ratio above 1', () => {
    // Above 1 you would earn more break than the work that produced it, which is
    // a session that gets longer the more of it you skip.
    expect(errorsOf(withAccrual({ earnRatio: 1.5 }))).toContain('breaks.spec.earnRatio');
    expect(errorsOf(withAccrual({ earnRatio: -0.1 }))).toContain('breaks.spec.earnRatio');
    expect(errorsOf(withAccrual({ earnRatio: Number.NaN }))).toContain(
      'breaks.spec.earnRatio',
    );
  });

  it('refuses a shortest break that is longer than the longest', () => {
    expect(
      errorsOf(withBreaks({ minBreakMs: 20 * 60_000, maxBreakMs: 10 * 60_000 })),
    ).toContain('breaks.minBreakMs');
    expect(errorsOf(withBreaks({ minBreakMs: 0 }))).toContain('breaks.minBreakMs');
  });

  it('refuses negative budgets and cooldowns', () => {
    expect(errorsOf(withAccrual({ totalBudgetMs: -1 }))).toContain(
      'breaks.spec.totalBudgetMs',
    );
    expect(errorsOf(withBreaks({ cooldownMs: -1 }))).toContain('breaks.cooldownMs');
  });

  it('accepts a policy that asks for full relief (parity plan phase 12)', () => {
    // Inverted from the pre-phase-12 test of the same name, not deleted —
    // exit test 7. Relief has no configuration of its own to check beyond the
    // enum itself; what it opens is derived from the plan in force at break
    // time, not from anything set here. See `reliefPlanFor`.
    expect(errorsOf(withBreaks({ relief: 'full' }))).toEqual([]);
  });

  it('still refuses an unknown relief value', () => {
    // A two-member union now rather than one, so this can only arrive off disk
    // or over IPC — which is exactly the input worth checking.
    const relief = { relief: 'light' } as unknown as Partial<Policy['breaks']>;
    expect(errorsOf(withBreaks(relief))).toContain('breaks.relief');
  });

  it('warns when breaks are on but none can ever be earned', () => {
    expect(warningsOf(withAccrual({ earnRatio: 0 }))).toContain('breaks.spec.earnRatio');
    expect(errorsOf(withAccrual({ earnRatio: 0 }))).toEqual([]);
  });

  it('tolerates a policy frozen before breaks existed', () => {
    // A session snapshot from an earlier build genuinely has no `breaks` field.
    // Validation must fill in the defaults rather than throw on the recovery path.
    const { breaks: _dropped, ...older } = STUDY_POLICY;
    expect(() => validatePolicy(older as Policy)).not.toThrow();
    expect(errorsOf(older as Policy)).toEqual([]);
  });
});
