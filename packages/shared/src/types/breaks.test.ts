import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ACCRUAL_SPEC,
  DEFAULT_BREAK_POLICY,
  availableBreakMs,
  decideBreak,
  earnedBreakMs,
  sumWithinWindow,
  validateBreakGate,
  validateBreakSpec,
  type BreakAccountingInput,
  type BreakPolicy,
  type BreakSpec,
} from './breaks.js';

const MIN = 60_000;

function policyWith(spec: BreakSpec, over: Partial<BreakPolicy> = {}): BreakPolicy {
  return { ...DEFAULT_BREAK_POLICY, ...over, spec };
}

function accounting(over: Partial<BreakAccountingInput> = {}): BreakAccountingInput {
  return {
    workedMs: 0,
    usedMs: 0,
    sinceLastBreakMs: 0,
    breaksTaken: 0,
    usageLog: [],
    ...over,
  };
}

describe('sumWithinWindow', () => {
  it('sums entries inside the window and ignores ones outside it', () => {
    const log = [
      { atWorkedMs: 0, ms: 5 * MIN },
      { atWorkedMs: 50 * MIN, ms: 3 * MIN },
    ];
    // At worked-time 60 minutes, a 20-minute window reaches back to 40 — only
    // the second entry (at 50) is inside it.
    expect(sumWithinWindow(log, 60 * MIN, 20 * MIN)).toBe(3 * MIN);
  });

  it('returns zero for a non-positive or infinite window', () => {
    const log = [{ atWorkedMs: 0, ms: 5 * MIN }];
    expect(sumWithinWindow(log, 10 * MIN, 0)).toBe(0);
    expect(sumWithinWindow(log, 10 * MIN, -1)).toBe(0);
    expect(sumWithinWindow(log, 10 * MIN, Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('returns zero for an empty log', () => {
    expect(sumWithinWindow([], 100 * MIN, 30 * MIN)).toBe(0);
  });
});

describe('pomodoro', () => {
  const spec: BreakSpec = {
    kind: 'pomodoro',
    workMs: 25 * MIN,
    breakMs: 5 * MIN,
    longBreakMs: 15 * MIN,
    cyclesBeforeLongBreak: 4,
  };

  it('offers nothing before a work interval has elapsed', () => {
    const policy = policyWith(spec);
    expect(availableBreakMs(policy, accounting({ sinceLastBreakMs: 24 * MIN }))).toBe(0);
  });

  it('offers the short break once a work interval elapses', () => {
    const policy = policyWith(spec);
    expect(availableBreakMs(policy, accounting({ sinceLastBreakMs: 25 * MIN }))).toBe(
      5 * MIN,
    );
  });

  it('offers the long break on every Nth cycle', () => {
    const policy = policyWith(spec);
    // Cycles 1-3 (breaksTaken 0,1,2) are short; the 4th (breaksTaken 3) is long.
    for (const breaksTaken of [0, 1, 2]) {
      expect(
        availableBreakMs(policy, accounting({ sinceLastBreakMs: 25 * MIN, breaksTaken })),
      ).toBe(5 * MIN);
    }
    expect(
      availableBreakMs(
        policy,
        accounting({ sinceLastBreakMs: 25 * MIN, breaksTaken: 3 }),
      ),
    ).toBe(15 * MIN);
  });

  it('never grants a long break when cyclesBeforeLongBreak is 0', () => {
    const policy = policyWith({ ...spec, cyclesBeforeLongBreak: 0 });
    expect(
      availableBreakMs(
        policy,
        accounting({ sinceLastBreakMs: 25 * MIN, breaksTaken: 3 }),
      ),
    ).toBe(5 * MIN);
  });

  it('reports nothing earned — a cycle is due or it is not, never partial', () => {
    expect(earnedBreakMs(policyWith(spec), 100 * MIN)).toBe(0);
  });

  it('ignores the requested length — a pomodoro break is always its own fixed size', () => {
    const policy = policyWith(spec);
    const decision = decideBreak(
      policy,
      { active: false, ...accounting({ sinceLastBreakMs: 25 * MIN }) },
      MIN, // asked for one minute
    );
    expect(decision).toEqual({ ok: true, durationMs: 5 * MIN });
  });

  it('explains why nothing is available yet', () => {
    const policy = policyWith(spec);
    const decision = decideBreak(
      policy,
      { active: false, ...accounting({ sinceLastBreakMs: 10 * MIN }) },
      MIN,
    );
    expect(decision).toMatchObject({ ok: false });
    expect(decision.ok === false && decision.reason).toContain('15 minutes');
  });

  it('is capped by maxBreakMs like every other type', () => {
    const policy = policyWith(spec, { maxBreakMs: 2 * MIN });
    expect(availableBreakMs(policy, accounting({ sinceLastBreakMs: 25 * MIN }))).toBe(
      2 * MIN,
    );
  });
});

describe('allowance', () => {
  it('block: a flat pool for the whole session, spent however you like', () => {
    const policy = policyWith({
      kind: 'allowance',
      allowanceMs: 20 * MIN,
      period: { kind: 'block' },
    });
    expect(availableBreakMs(policy, accounting({ usedMs: 0 }))).toBe(20 * MIN);
    expect(availableBreakMs(policy, accounting({ usedMs: 12 * MIN }))).toBe(8 * MIN);
    expect(availableBreakMs(policy, accounting({ usedMs: 25 * MIN }))).toBe(0);
  });

  it('block: does not care how the usage was spread out, only the running total', () => {
    const policy = policyWith({
      kind: 'allowance',
      allowanceMs: 10 * MIN,
      period: { kind: 'block' },
    });
    const log = [
      { atWorkedMs: 0, ms: 3 * MIN },
      { atWorkedMs: 200 * MIN, ms: 3 * MIN },
    ];
    expect(availableBreakMs(policy, accounting({ usedMs: 6 * MIN, usageLog: log }))).toBe(
      4 * MIN,
    );
  });

  it('rolling: refills as old usage falls out of the window', () => {
    const spec: BreakSpec = {
      kind: 'allowance',
      allowanceMs: 10 * MIN,
      period: { kind: 'rolling', windowMs: 60 * MIN },
    };
    const policy = policyWith(spec);
    const log = [{ atWorkedMs: 0, ms: 10 * MIN }];
    // Fully spent, 30 minutes into the 60-minute window.
    expect(
      availableBreakMs(
        policy,
        accounting({ workedMs: 30 * MIN, usedMs: 10 * MIN, usageLog: log }),
      ),
    ).toBe(0);
    // 61 minutes later the old usage has aged out and the full pool is back.
    expect(
      availableBreakMs(
        policy,
        accounting({ workedMs: 61 * MIN, usedMs: 10 * MIN, usageLog: log }),
      ),
    ).toBe(10 * MIN);
  });

  it('rolling: a second, more recent entry keeps counting after an older one expires', () => {
    const spec: BreakSpec = {
      kind: 'allowance',
      allowanceMs: 10 * MIN,
      period: { kind: 'rolling', windowMs: 60 * MIN },
    };
    const policy = policyWith(spec);
    const log = [
      { atWorkedMs: 0, ms: 6 * MIN },
      { atWorkedMs: 50 * MIN, ms: 4 * MIN },
    ];
    // At worked=70, the window [10,70) excludes the first entry, keeps the second.
    expect(
      availableBreakMs(
        policy,
        accounting({ workedMs: 70 * MIN, usedMs: 10 * MIN, usageLog: log }),
      ),
    ).toBe(6 * MIN);
  });

  it('reports the pool size as earnedMs, regardless of period', () => {
    const block = policyWith({
      kind: 'allowance',
      allowanceMs: 15 * MIN,
      period: { kind: 'block' },
    });
    const rolling = policyWith({
      kind: 'allowance',
      allowanceMs: 15 * MIN,
      period: { kind: 'rolling', windowMs: 30 * MIN },
    });
    expect(earnedBreakMs(block, 500 * MIN)).toBe(15 * MIN);
    expect(earnedBreakMs(rolling, 500 * MIN)).toBe(15 * MIN);
  });
});

describe('reward', () => {
  it('grows with work up to the expiry window, then plateaus', () => {
    const policy = policyWith({
      kind: 'reward',
      earnRatio: 0.2,
      expiresAfterMs: 60 * MIN,
    });
    expect(earnedBreakMs(policy, 10 * MIN)).toBe(2 * MIN);
    expect(earnedBreakMs(policy, 60 * MIN)).toBe(12 * MIN);
    // Past the window the pool no longer grows — the ceiling is the window's
    // own worth of earning, not the total worked time.
    expect(earnedBreakMs(policy, 600 * MIN)).toBe(12 * MIN);
  });

  it('decays: reward earned more than expiresAfterMs of work ago no longer counts', () => {
    const policy = policyWith({
      kind: 'reward',
      earnRatio: 0.2,
      expiresAfterMs: 30 * MIN,
    });
    // Earned 6 minutes of reward (0.2 * 30) and spent none of it recently.
    const log = [{ atWorkedMs: 0, ms: 6 * MIN }];
    // At worked=61, the window [31,61) no longer contains the usage at 0, so
    // it does not count against the (now plateaued) pool either way — but the
    // pool itself is what matters here: available should reflect the current
    // window's ceiling minus only usage still inside it.
    expect(
      availableBreakMs(
        policy,
        accounting({ workedMs: 61 * MIN, usedMs: 6 * MIN, usageLog: log }),
      ),
    ).toBe(6 * MIN);
  });

  it('does not let recently-used reward be spent twice', () => {
    const policy = policyWith({
      kind: 'reward',
      earnRatio: 0.2,
      expiresAfterMs: 30 * MIN,
    });
    const log = [{ atWorkedMs: 25 * MIN, ms: 3 * MIN }];
    // Pool at worked=30 is 6 minutes; 3 already used inside the window.
    expect(
      availableBreakMs(
        policy,
        accounting({ workedMs: 30 * MIN, usedMs: 3 * MIN, usageLog: log }),
      ),
    ).toBe(3 * MIN);
  });

  it('behaves like accrual capped at earnRatio * expiresAfterMs once past the window', () => {
    const reward = policyWith({
      kind: 'reward',
      earnRatio: 0.25,
      expiresAfterMs: 40 * MIN,
    });
    const accrual = policyWith({
      kind: 'accrual',
      earnRatio: 0.25,
      totalBudgetMs: 10 * MIN,
    });
    // Both must see the same 2 minutes as "used" — accrual reads `usedMs`
    // directly, reward reads whatever of `usageLog` is still inside its
    // window (here [360, 400)), so the fixture has to satisfy both readers
    // for the comparison to mean anything.
    const usageLog = [{ atWorkedMs: 390 * MIN, ms: 2 * MIN }];
    const input = accounting({ workedMs: 400 * MIN, usedMs: 2 * MIN, usageLog });
    expect(availableBreakMs(reward, input)).toBe(availableBreakMs(accrual, input));
  });
});

describe('sessions', () => {
  const spec: BreakSpec = { kind: 'sessions', allowedUses: 3, useMs: 10 * MIN };

  it('offers a fixed-length use until the count is exhausted', () => {
    const policy = policyWith(spec);
    for (const breaksTaken of [0, 1, 2]) {
      expect(availableBreakMs(policy, accounting({ breaksTaken }))).toBe(10 * MIN);
    }
    expect(availableBreakMs(policy, accounting({ breaksTaken: 3 }))).toBe(0);
  });

  it('ignores the requested length, like pomodoro', () => {
    const policy = policyWith(spec);
    const decision = decideBreak(policy, { active: false, ...accounting() }, MIN);
    expect(decision).toEqual({ ok: true, durationMs: 10 * MIN });
  });

  it('reports nothing earned — a use either has or has not been spent', () => {
    expect(earnedBreakMs(policyWith(spec), 1000 * MIN)).toBe(0);
  });

  it('is still capped by maxBreakMs', () => {
    const policy = policyWith(spec, { maxBreakMs: 3 * MIN });
    expect(availableBreakMs(policy, accounting())).toBe(3 * MIN);
  });

  it('explains that every use is spent', () => {
    const policy = policyWith(spec);
    const decision = decideBreak(
      policy,
      {
        active: false,
        ...accounting({ breaksTaken: 3, sinceLastBreakMs: policy.cooldownMs }),
      },
      MIN,
    );
    expect(decision).toMatchObject({ ok: false });
    expect(decision.ok === false && decision.reason).toContain('every break');
  });
});

describe('validateBreakSpec', () => {
  it('accepts every shipped default', () => {
    expect(validateBreakSpec(DEFAULT_ACCRUAL_SPEC)).toEqual([]);
  });

  it('rejects a pomodoro with a non-positive interval', () => {
    const issues = validateBreakSpec({
      kind: 'pomodoro',
      workMs: 0,
      breakMs: 5 * MIN,
      longBreakMs: 15 * MIN,
      cyclesBeforeLongBreak: 4,
    });
    expect(issues.map((i) => i.field)).toContain('breaks.spec.workMs');
  });

  it('rejects a rolling allowance with a non-positive window', () => {
    const issues = validateBreakSpec({
      kind: 'allowance',
      allowanceMs: 10 * MIN,
      period: { kind: 'rolling', windowMs: 0 },
    });
    expect(issues.map((i) => i.field)).toContain('breaks.spec.period.windowMs');
  });

  it('accepts a block allowance with no window at all', () => {
    expect(
      validateBreakSpec({
        kind: 'allowance',
        allowanceMs: 10 * MIN,
        period: { kind: 'block' },
      }),
    ).toEqual([]);
  });

  it('rejects a reward with no expiry', () => {
    const issues = validateBreakSpec({
      kind: 'reward',
      earnRatio: 0.2,
      expiresAfterMs: 0,
    });
    expect(issues.map((i) => i.field)).toContain('breaks.spec.expiresAfterMs');
  });

  it('rejects a negative session-use count', () => {
    const issues = validateBreakSpec({ kind: 'sessions', allowedUses: -1, useMs: MIN });
    expect(issues.map((i) => i.field)).toContain('breaks.spec.allowedUses');
  });
});

describe('validateBreakGate', () => {
  it('accepts none', () => {
    expect(validateBreakGate({ kind: 'none' })).toEqual([]);
  });

  it('rejects a delay shorter than the floor or longer than the ceiling', () => {
    expect(
      validateBreakGate({ kind: 'delay', delayMs: 1000 }).map((i) => i.field),
    ).toContain('breaks.gate.delayMs');
    expect(
      validateBreakGate({ kind: 'delay', delayMs: 60 * MIN }).map((i) => i.field),
    ).toContain('breaks.gate.delayMs');
    expect(validateBreakGate({ kind: 'delay', delayMs: 30_000 })).toEqual([]);
  });

  it('rejects a randomText length outside the allowed range', () => {
    expect(
      validateBreakGate({ kind: 'randomText', length: 2 }).map((i) => i.field),
    ).toContain('breaks.gate.length');
    expect(validateBreakGate({ kind: 'randomText', length: 12 })).toEqual([]);
  });
});
