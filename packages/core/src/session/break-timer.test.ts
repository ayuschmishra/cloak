import { describe, expect, it } from 'vitest';
import {
  BREAK_HARD_MAX_MS,
  DEFAULT_BREAK_POLICY,
  availableBreakMs,
  decideBreak,
  earnedBreakMs,
  type BreakAccountingInput,
  type BreakPolicy,
} from '@cloak/shared';
import { BreakTimer, parseBreakState } from './break-timer.js';
import { FakeMonotonicClock } from '../clock/monotonic-clock.js';
import { FakeWallClock } from '../clock/wall-clock.js';

const MIN = 60_000;

function policy(over: Partial<BreakPolicy> = {}): BreakPolicy {
  return { ...DEFAULT_BREAK_POLICY, ...over };
}

/** Overrides fields on the default `'accrual'` spec, and nothing else. */
function accrual(over: Partial<Extract<BreakPolicy['spec'], { kind: 'accrual' }>> = {}) {
  const base = DEFAULT_BREAK_POLICY.spec;
  return base.kind === 'accrual' ? { ...base, ...over } : base;
}

/** `decideBreak`/`availableBreakMs`'s shared input, with a sensible baseline. */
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

function rig(over: Partial<BreakPolicy> = {}) {
  const monotonic = new FakeMonotonicClock(0);
  const wall = new FakeWallClock(1_700_000_000_000);
  const timer = new BreakTimer({ policy: policy(over), monotonic, wall });

  /** Both clocks move together, which is what an untampered machine looks like. */
  const pass = (ms: number): void => {
    monotonic.advance(ms);
    wall.advance(ms);
  };
  return { monotonic, wall, timer, pass };
}

/**
 * The session's own elapsed time.
 *
 * The engine keeps this in `ElapsedTracker`; here it is just the monotonic
 * reading, since both advance together on an honest machine.
 */
const elapsed = (monotonic: FakeMonotonicClock): number => monotonic.nowMs();

describe('earning a break', () => {
  it('gives nothing before any work has been done', () => {
    const { timer, monotonic } = rig();
    const status = timer.status(elapsed(monotonic));
    expect(status.availableMs).toBe(0);
    expect(status.blockedReason).toContain('earned as you work');
  });

  it('accrues at the earn ratio — a minute per five worked, by default', () => {
    const { timer, pass, monotonic } = rig();
    pass(50 * MIN);
    expect(timer.status(elapsed(monotonic)).earnedMs).toBe(10 * MIN);
  });

  it('stops accruing at the session budget', () => {
    const { timer, pass, monotonic } = rig({ spec: accrual({ totalBudgetMs: 8 * MIN }) });
    pass(10 * 60 * MIN);
    expect(timer.status(elapsed(monotonic)).earnedMs).toBe(8 * MIN);
  });

  it('never offers more than the longest single break', () => {
    // Ten hours of work earns two hours by ratio; a single break is still capped.
    const { timer, pass, monotonic } = rig({
      maxBreakMs: 10 * MIN,
      spec: accrual({ totalBudgetMs: 5 * 60 * MIN }),
    });
    pass(10 * 60 * MIN);
    expect(timer.status(elapsed(monotonic)).availableMs).toBe(10 * MIN);
  });

  it('clamps a single break to the hard ceiling even if the policy asks for more', () => {
    // A policy that got past the validator — off a hand-edited disk, say. The cap
    // has to hold at the last point the number passes through, not only the first.
    const { timer, pass, monotonic } = rig({
      maxBreakMs: 4 * 60 * MIN,
      spec: accrual({ totalBudgetMs: 8 * 60 * MIN }),
    });
    pass(40 * 60 * MIN);
    timer.start(4 * 60 * MIN, elapsed(monotonic));
    expect(timer.status(elapsed(monotonic)).plannedMs).toBe(BREAK_HARD_MAX_MS);
  });

  it('trims an over-long request rather than refusing it', () => {
    const { timer, pass, monotonic } = rig();
    pass(35 * MIN); // 7 minutes earned
    timer.start(20 * MIN, elapsed(monotonic));
    expect(timer.status(elapsed(monotonic)).plannedMs).toBe(7 * MIN);
  });

  it('enforces the cooldown between breaks', () => {
    const { timer, pass, monotonic } = rig({ cooldownMs: 10 * MIN });
    pass(60 * MIN);
    timer.start(5 * MIN, elapsed(monotonic));
    pass(5 * MIN);
    timer.tick(elapsed(monotonic));

    pass(2 * MIN);
    expect(() => timer.start(5 * MIN, elapsed(monotonic))).toThrow(
      /Another \d+ minutes? of work/,
    );

    pass(9 * MIN);
    expect(() => timer.start(5 * MIN, elapsed(monotonic))).not.toThrow();
  });

  it('refuses when breaks are switched off', () => {
    const { timer, pass, monotonic } = rig({ enabled: false });
    pass(5 * 60 * MIN);
    expect(() => timer.start(5 * MIN, elapsed(monotonic))).toThrow(/switched off/);
  });

  it('refuses a second break while one is running', () => {
    const { timer, pass, monotonic } = rig();
    pass(120 * MIN);
    timer.start(5 * MIN, elapsed(monotonic));
    expect(() => timer.start(5 * MIN, elapsed(monotonic))).toThrow(/already running/);
  });
});

describe('the clock stops', () => {
  it('holds worked time still for the length of the break', () => {
    const { timer, pass, monotonic } = rig();
    pass(60 * MIN);
    expect(timer.status(elapsed(monotonic)).workedMs).toBe(60 * MIN);

    timer.start(10 * MIN, elapsed(monotonic));
    pass(10 * MIN);
    expect(timer.status(elapsed(monotonic)).workedMs).toBe(60 * MIN);

    timer.tick(elapsed(monotonic));
    pass(5 * MIN);
    expect(timer.status(elapsed(monotonic)).workedMs).toBe(65 * MIN);
  });

  it('ends the break on its own when the time is up', () => {
    const { timer, pass, monotonic } = rig();
    pass(60 * MIN);
    timer.start(10 * MIN, elapsed(monotonic));

    pass(9 * MIN);
    expect(timer.tick(elapsed(monotonic))).toBe(false);
    expect(timer.active).toBe(true);

    pass(1 * MIN);
    expect(timer.tick(elapsed(monotonic))).toBe(true);
    expect(timer.active).toBe(false);
    // Only on the tick that ended it, so a caller can log once.
    expect(timer.tick(elapsed(monotonic))).toBe(false);
  });

  it('keeps only the time actually taken when a break is ended early', () => {
    const { timer, pass, monotonic } = rig();
    pass(60 * MIN);
    timer.start(15 * MIN, elapsed(monotonic));
    pass(4 * MIN);
    timer.end(elapsed(monotonic));

    const status = timer.status(elapsed(monotonic));
    expect(status.usedMs).toBe(4 * MIN);
    expect(status.breaksTaken).toBe(1);
    // The unused eleven minutes go back into the budget rather than being spent.
    expect(status.earnedMs - status.usedMs).toBe(60 * MIN * 0.2 - 4 * MIN);
  });

  it('reports time since the last break, which is what drives the cooldown', () => {
    const { timer, pass, monotonic } = rig();
    pass(60 * MIN);
    timer.start(5 * MIN, elapsed(monotonic));
    pass(5 * MIN);
    timer.tick(elapsed(monotonic));
    pass(12 * MIN);
    expect(timer.status(elapsed(monotonic)).sinceLastBreakMs).toBe(12 * MIN);
  });
});

describe('the invariant — a break can only make a session end later', () => {
  it('never lets credited break time exceed the time actually spent on breaks', () => {
    const { timer, pass, monotonic } = rig({ cooldownMs: 0 });
    pass(5 * 60 * MIN);

    let spentOnBreaks = 0;
    for (const [breakMs, overrunMs] of [
      [5 * MIN, 0],
      [10 * MIN, 3 * MIN],
      [2 * MIN, 0],
    ] as const) {
      timer.start(breakMs, elapsed(monotonic));
      pass(breakMs + overrunMs);
      timer.tick(elapsed(monotonic));
      spentOnBreaks += breakMs;
      pass(30 * MIN);
    }
    expect(timer.creditedMs).toBe(spentOnBreaks);
  });

  it('keeps worked time monotonically non-decreasing across a break', () => {
    // Worked time going *backwards* would be a session ending sooner than it
    // should — the one thing a break must never be able to do.
    const { timer, pass, monotonic } = rig();
    pass(60 * MIN);
    let previous = timer.status(elapsed(monotonic)).workedMs;

    timer.start(10 * MIN, elapsed(monotonic));
    for (let i = 0; i < 30; i++) {
      pass(30_000);
      timer.tick(elapsed(monotonic));
      const worked = timer.status(elapsed(monotonic)).workedMs;
      expect(worked).toBeGreaterThanOrEqual(previous);
      previous = worked;
    }
  });
});

describe('clock tampering', () => {
  it('ends the break early when the system clock is wound forward', () => {
    // `max(monotonic, wall)` decides when a break is over, so the tampered clock
    // only ever gets you back to work sooner.
    const { timer, monotonic, wall, pass } = rig();
    pass(120 * MIN);
    timer.start(20 * MIN, elapsed(monotonic));

    wall.advance(60 * MIN);
    expect(timer.tick(elapsed(monotonic))).toBe(true);
    expect(timer.active).toBe(false);
  });

  it('credits almost nothing for a break spent winding the clock forward', () => {
    // `min(monotonic, wall)` decides the credit, so no arrangement of the system
    // clock turns a break into free session time.
    const { timer, monotonic, wall, pass } = rig();
    pass(120 * MIN);
    timer.start(20 * MIN, elapsed(monotonic));

    monotonic.advance(1000);
    wall.advance(60 * MIN);
    timer.tick(elapsed(monotonic));
    expect(timer.creditedMs).toBe(1000);
  });

  it('credits nothing when the clock is wound backward', () => {
    const { timer, monotonic, wall, pass } = rig();
    pass(120 * MIN);
    timer.start(20 * MIN, elapsed(monotonic));

    monotonic.advance(5 * MIN);
    wall.jumpTo(1_600_000_000_000);
    // Negative wall delta must floor at zero rather than become negative credit,
    // which would push the session's end *earlier*.
    expect(timer.creditedMs).toBe(0);
    // And the monotonic clock still ends the break on schedule.
    monotonic.advance(15 * MIN);
    expect(timer.tick(elapsed(monotonic))).toBe(true);
  });

  it('never credits more than the break was granted for', () => {
    const { timer, pass, monotonic } = rig();
    pass(5 * 60 * MIN);
    timer.start(10 * MIN, elapsed(monotonic));
    // Nothing calls tick — the service was busy, or a timer was throttled.
    pass(3 * 60 * MIN);
    expect(timer.creditedMs).toBe(10 * MIN);
  });
});

describe('across a restart', () => {
  it('keeps the break running, and credits nothing for the gap', () => {
    const { timer, pass, monotonic, wall } = rig();
    // Two hours of work earns 24 minutes, so the full 15 is granted rather than
    // trimmed — otherwise this test would silently be about trimming instead.
    pass(120 * MIN);
    timer.start(15 * MIN, elapsed(monotonic));
    pass(4 * MIN);

    const saved = timer.state();
    expect(saved.active?.accruedMs).toBe(4 * MIN);

    // A new process: fresh monotonic clock, and the wall clock has moved on by
    // however long the machine was off.
    const monotonic2 = new FakeMonotonicClock(0);
    const wall2 = new FakeWallClock(wall.now() + 90 * MIN);
    const resumed = new BreakTimer({
      policy: policy(),
      monotonic: monotonic2,
      wall: wall2,
      state: saved,
    });

    expect(resumed.active).toBe(true);
    // The ninety minutes the service was not running are not break time. The
    // session's own elapsed time credits zero across the same gap, so this
    // agrees with it rather than inventing an hour and a half of break.
    expect(resumed.creditedMs).toBe(4 * MIN);

    monotonic2.advance(11 * MIN);
    wall2.advance(11 * MIN);
    expect(resumed.tick(120 * MIN + 15 * MIN)).toBe(true);
    expect(resumed.creditedMs).toBe(15 * MIN);
  });

  it('carries finished breaks and the cooldown anchor', () => {
    const { timer, pass, monotonic } = rig();
    pass(60 * MIN);
    timer.start(5 * MIN, elapsed(monotonic));
    pass(5 * MIN);
    timer.tick(elapsed(monotonic));

    const resumed = new BreakTimer({
      policy: policy(),
      monotonic: new FakeMonotonicClock(0),
      wall: new FakeWallClock(),
      state: timer.state(),
    });
    const status = resumed.status(65 * MIN);
    expect(status.breaksTaken).toBe(1);
    expect(status.usedMs).toBe(5 * MIN);
    expect(status.sinceLastBreakMs).toBe(0);
  });
});

describe('the usage ledger (parity plan phase 12b)', () => {
  it('records a chunk on every break that ends, keyed by worked time', () => {
    const { timer, pass, monotonic } = rig({ cooldownMs: 0 });
    pass(60 * MIN);
    timer.start(5 * MIN, elapsed(monotonic));
    pass(5 * MIN);
    timer.tick(elapsed(monotonic));

    pass(20 * MIN);
    timer.start(3 * MIN, elapsed(monotonic));
    pass(2 * MIN);
    timer.end(elapsed(monotonic));

    expect(timer.state().usageLog).toEqual([
      { atWorkedMs: 60 * MIN, ms: 5 * MIN },
      { atWorkedMs: 80 * MIN, ms: 2 * MIN },
    ]);
  });

  it('records nothing for a cancelled pending gate', () => {
    const { timer, pass, monotonic } = rig({ gate: { kind: 'delay', delayMs: 60_000 } });
    pass(60 * MIN);
    timer.start(5 * MIN, elapsed(monotonic));
    expect(timer.pending).toBe(true);
    timer.end(elapsed(monotonic)); // cancel
    expect(timer.state().usageLog).toEqual([]);
  });
});

describe('start gates (parity plan phase 12b)', () => {
  it("'none' starts immediately, exactly as every break always has", () => {
    const { timer, pass, monotonic } = rig();
    pass(60 * MIN);
    const gate = timer.start(5 * MIN, elapsed(monotonic));
    expect(gate).toBeNull();
    expect(timer.active).toBe(true);
    expect(timer.pending).toBe(false);
  });

  describe('delay', () => {
    it('arms a pending break instead of starting it, and reports the countdown', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'delay', delayMs: 60_000 },
      });
      pass(60 * MIN);
      const gate = timer.start(5 * MIN, elapsed(monotonic));
      expect(gate).toEqual({ kind: 'delay', remainingMs: 60_000, challenge: null });
      expect(timer.active).toBe(false);
      expect(timer.pending).toBe(true);
      expect(timer.status(elapsed(monotonic)).pendingGate).toEqual({
        kind: 'delay',
        remainingMs: 60_000,
        challenge: null,
      });
    });

    it('does nothing until the wait has elapsed', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'delay', delayMs: 60_000 },
      });
      pass(60 * MIN);
      timer.start(5 * MIN, elapsed(monotonic));
      pass(59_000);
      expect(timer.promotePendingIfDue(elapsed(monotonic))).toBe(false);
      expect(timer.active).toBe(false);
    });

    it('starts the break on its own once the wait elapses', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'delay', delayMs: 60_000 },
      });
      pass(60 * MIN);
      timer.start(5 * MIN, elapsed(monotonic));
      pass(60_000);
      expect(timer.promotePendingIfDue(elapsed(monotonic))).toBe(true);
      expect(timer.active).toBe(true);
      expect(timer.pending).toBe(false);
      expect(timer.status(elapsed(monotonic)).plannedMs).toBe(5 * MIN);
      // One-shot, like `tick()`.
      expect(timer.promotePendingIfDue(elapsed(monotonic))).toBe(false);
    });

    it('does not let winding the clock forward skip the wait', () => {
      // `min(monotonic, wall)` decides pending-elapsed — the opposite polarity
      // from an active break's progress, because the threat here is skipping
      // friction, not a break that never ends.
      const { timer, monotonic, wall, pass } = rig({
        gate: { kind: 'delay', delayMs: 60_000 },
      });
      pass(60 * MIN);
      timer.start(5 * MIN, elapsed(monotonic));

      monotonic.advance(1_000);
      wall.advance(120_000);
      expect(timer.promotePendingIfDue(elapsed(monotonic))).toBe(false);

      monotonic.advance(60_000);
      wall.advance(60_000);
      expect(timer.promotePendingIfDue(elapsed(monotonic))).toBe(true);
    });

    it('cancels cleanly if ended before the wait is up', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'delay', delayMs: 60_000 },
      });
      pass(60 * MIN);
      timer.start(5 * MIN, elapsed(monotonic));
      timer.end(elapsed(monotonic));
      expect(timer.pending).toBe(false);
      expect(timer.active).toBe(false);
      pass(60_000);
      expect(timer.promotePendingIfDue(elapsed(monotonic))).toBe(false);
    });

    it('survives a restart, crediting nothing extra for the gap', () => {
      const { timer, pass, monotonic, wall } = rig({
        gate: { kind: 'delay', delayMs: 60_000 },
      });
      pass(60 * MIN);
      timer.start(5 * MIN, elapsed(monotonic));
      pass(10_000); // a fifth of the wait done before the "crash"

      const monotonic2 = new FakeMonotonicClock(0);
      const wall2 = new FakeWallClock(wall.now() + 90 * MIN); // 90-minute gap
      const resumed = new BreakTimer({
        policy: policy({ gate: { kind: 'delay', delayMs: 60_000 } }),
        monotonic: monotonic2,
        wall: wall2,
        state: timer.state(),
      });
      expect(resumed.pending).toBe(true);
      // The 90-minute gap credits nothing — only the 10 seconds from before
      // the restart carried over, so the gate is nowhere near due yet.
      expect(resumed.promotePendingIfDue(60 * MIN)).toBe(false);

      // 10 seconds already accrued before the restart plus 51 more reaches
      // past the 60-second delay.
      monotonic2.advance(51_000);
      wall2.advance(51_000);
      expect(resumed.promotePendingIfDue(60 * MIN)).toBe(true);
    });
  });

  describe('randomText', () => {
    it('arms a pending break with a challenge of the configured length', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'randomText', length: 10 },
      });
      pass(60 * MIN);
      const gate = timer.start(5 * MIN, elapsed(monotonic));
      expect(gate?.kind).toBe('randomText');
      expect(gate?.challenge).toHaveLength(10);
      expect(timer.status(elapsed(monotonic)).pendingGate?.challenge).toBe(
        gate?.challenge,
      );
      expect(timer.status(elapsed(monotonic)).pendingGate?.remainingMs).toBeNull();
    });

    it('starts the break once the exact text is submitted', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'randomText', length: 10 },
      });
      pass(60 * MIN);
      const gate = timer.start(5 * MIN, elapsed(monotonic));
      timer.confirmGate(gate?.challenge ?? '', elapsed(monotonic));
      expect(timer.active).toBe(true);
      expect(timer.status(elapsed(monotonic)).plannedMs).toBe(5 * MIN);
    });

    it('refuses a wrong answer without disarming the gate', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'randomText', length: 10 },
      });
      pass(60 * MIN);
      const gate = timer.start(5 * MIN, elapsed(monotonic));
      expect(() => timer.confirmGate('wrong answer', elapsed(monotonic))).toThrow(
        /does not match/,
      );
      expect(timer.pending).toBe(true);
      // The same challenge still stands — a retry costs nothing.
      timer.confirmGate(gate?.challenge ?? '', elapsed(monotonic));
      expect(timer.active).toBe(true);
    });

    it('refuses confirmation when nothing is pending', () => {
      const { timer, monotonic } = rig();
      expect(() => timer.confirmGate('anything', elapsed(monotonic))).toThrow(
        /no break is waiting/i,
      );
    });

    it('never resolves on its own via tick or promotePendingIfDue', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'randomText', length: 10 },
      });
      pass(60 * MIN);
      timer.start(5 * MIN, elapsed(monotonic));
      pass(60 * MIN);
      expect(timer.promotePendingIfDue(elapsed(monotonic))).toBe(false);
      expect(timer.tick(elapsed(monotonic))).toBe(false);
      expect(timer.pending).toBe(true);
    });

    it('cancels cleanly if ended before it is confirmed', () => {
      const { timer, pass, monotonic } = rig({
        gate: { kind: 'randomText', length: 10 },
      });
      pass(60 * MIN);
      timer.start(5 * MIN, elapsed(monotonic));
      timer.end(elapsed(monotonic));
      expect(timer.pending).toBe(false);
    });
  });
});

describe('reading a break state off disk', () => {
  it('clamps a hand-edited break length to the hard ceiling', () => {
    const parsed = parseBreakState({
      usedMs: 0,
      breaksTaken: 0,
      lastEndedAtWorkedMs: 0,
      active: { plannedMs: 8 * 60 * MIN, accruedMs: 0, startedAtWallClock: 1 },
    });
    expect(parsed?.active?.plannedMs).toBe(BREAK_HARD_MAX_MS);
  });

  it('rejects negative totals rather than treating them as owed time', () => {
    const parsed = parseBreakState({
      usedMs: -60 * MIN,
      breaksTaken: -3,
      lastEndedAtWorkedMs: -1,
      active: null,
    });
    expect(parsed).toEqual({
      usedMs: 0,
      breaksTaken: 0,
      lastEndedAtWorkedMs: 0,
      active: null,
      pending: null,
      usageLog: [],
    });
  });

  it('returns null for anything that is not a break state', () => {
    expect(parseBreakState(null)).toBeNull();
    expect(parseBreakState('breaks')).toBeNull();
    expect(parseBreakState({ usedMs: 'lots' })).toBeNull();
  });

  it('drops an active break whose shape is wrong, keeping the totals', () => {
    const parsed = parseBreakState({
      usedMs: 5 * MIN,
      breaksTaken: 1,
      active: { plannedMs: 'ten minutes' },
    });
    expect(parsed?.active).toBeNull();
    expect(parsed?.usedMs).toBe(5 * MIN);
  });
});

describe('the shared arithmetic', () => {
  it('earns nothing when breaks are off', () => {
    expect(earnedBreakMs(policy({ enabled: false }), 10 * 60 * MIN)).toBe(0);
  });

  it('never returns a negative amount available', () => {
    expect(
      availableBreakMs(policy(), accounting({ workedMs: 0, usedMs: 30 * MIN })),
    ).toBe(0);
  });

  it('explains a spent budget differently from an unearned one', () => {
    // Sixty minutes worked earns twelve, all of it already spent, and the
    // cooldown is long past — so the budget is the only thing standing in the way.
    const spent = decideBreak(
      policy(),
      {
        active: false,
        ...accounting({
          workedMs: 60 * MIN,
          usedMs: 12 * MIN,
          sinceLastBreakMs: 20 * MIN,
          breaksTaken: 2,
        }),
      },
      5 * MIN,
    );
    expect(spent).toMatchObject({ ok: false });
    expect(spent.ok === false && spent.reason).toContain('used this session');
  });

  it('floors a non-finite request at the minimum break', () => {
    const decision = decideBreak(
      policy(),
      {
        active: false,
        ...accounting({
          workedMs: 60 * MIN,
          usedMs: 0,
          sinceLastBreakMs: 60 * MIN,
          breaksTaken: 0,
        }),
      },
      Number.NaN,
    );
    expect(decision).toEqual({ ok: true, durationMs: DEFAULT_BREAK_POLICY.minBreakMs });
  });
});
