/**
 * Breaks.
 *
 * ## What a break did, and why relief was refused for so long
 *
 * For eleven phases a break only **paused the session clock**. It did not touch
 * enforcement: the same sites stayed blocked, the same applications stayed
 * closed, the firewall rules stayed exactly where they were. The reasoning was
 * that a break which lifted blocking for fifteen minutes would become the
 * most-used feature in the application within a week — a bypass with a friendly
 * name, since every impulse the two ways out exist to interrupt would simply
 * route through a button that asks for nothing. Design rule R5 says a locked
 * session cannot be weakened, and "weakened for a quarter of an hour" reads as
 * still weakened.
 *
 * ## Why relief is different from the weakening R5 forbids
 *
 * R5 is about a session being changed **after** it locks — a policy edited, a
 * lockdown level lowered, a duration shortened, all by someone standing in front
 * of the machine deciding in the moment that today should be easier than the
 * commitment they made. Relief is not that. A relieving break is a property of
 * the policy, chosen and frozen into the snapshot at the same moment as every
 * allowed site and every lockdown level — before the lock, not during it.
 * `assertOperationPermitted` in `session-machine.ts` still refuses every actual
 * weakening; starting a break that a frozen policy already promised is not one
 * of them, any more than `stop.submitCode` succeeding is a weakening of the
 * session it ends. The commitment a stop code protects is "you cannot talk your
 * way out"; the commitment a policy without relief protects is "no break will
 * ever unblock anything" — and only a policy that asked for relief up front ever
 * makes the other promise instead.
 *
 * What a break is for is the other half of the problem, unchanged by any of
 * this. Without a pause, a two-hour session punishes you for eating lunch: the
 * timer runs while you are away from the desk, and you come back having spent
 * forty minutes of focus time on a sandwich. So a break buys back time, whether
 * or not it also lifts anything, and the invariant that follows is the one
 * worth remembering:
 *
 *   **A break can only make a session end later. It can never make it end sooner.**
 *
 * ## Earning a break
 *
 * Break time accrues as you work, at `earnRatio` — a minute of break per five
 * minutes worked, by default. Two things fall out of that for free: you cannot
 * start a session and immediately take a break, and a long session earns more
 * break than a short one without anyone configuring per-duration rules. The
 * ratio is what the interface shows as "break vs work".
 *
 * Everything here is measured against *worked* time, never wall-clock time, so
 * breaks cannot be farmed by leaving the machine running.
 */

/**
 * What happens to enforcement during a break.
 *
 * `'none'` is the eleven-phase behaviour above: the clock pauses, nothing else
 * moves. `'full'` (parity plan phase 12a) re-applies enforcement with every
 * content and network restriction opened — websites, application termination,
 * the firewall's deny-by-default, DNS pinning, VPN resistance — while every
 * anti-tampering capability (Task Manager, the installer/uninstaller kill
 * lists, time and account settings, the refusal to pause, the frozen policy
 * itself) stays exactly as the real plan had it. See `reliefPlanFor` in
 * `core/src/service/enforcer.ts` for the mechanism and why those two groups of
 * capabilities are split there.
 *
 * Still a union rather than a boolean, on the same reasoning as before: a third
 * relief shape arrives as a new member here, and the source scan in
 * `tests/phase12/relief-audit.test.ts` fails the build until every one of the
 * eight sites audited for `'full'` has been reconsidered for it too.
 */
export type BreakRelief = 'none' | 'full';

/** The ceiling no policy may exceed, whatever the user configures — every break type. */
export const BREAK_HARD_MAX_MS = 45 * 60_000;

/**
 * Quick picks beside the slider, in minutes.
 *
 * The slider is the primary control — any whole minute is choosable — and these
 * exist because dragging to exactly 15 is fiddlier than pressing 15. One that
 * costs more than has been earned is shown disabled rather than hidden, so the
 * range does not silently change shape as the budget grows.
 */
export const BREAK_PRESET_MINUTES: readonly number[] = Object.freeze([
  5, 10, 15, 20, 30, 45,
]);

/** The slider moves in whole minutes. Seconds of break are not a decision. */
export const BREAK_STEP_MS = 60_000;

// ── break types (parity plan phase 12b) ─────────────────────────────────────

/**
 * How a break's own length and windows are decided, beyond the universal
 * `maxBreakMs`/`minBreakMs`/`cooldownMs`/`relief` every type shares below.
 *
 * Five kinds. `'accrual'` is the one Cloak has always had — earn at a ratio,
 * spend from a running total that never resets. The other four are parity
 * plan phase 12b, added because a single earn-and-spend model does not fit
 * every way people actually reward themselves for staying on task:
 *
 *  - **`pomodoro`** — fixed work/break cycles. A break of `breakMs` becomes
 *    available once `workMs` has been worked since the last one, with a
 *    longer `longBreakMs` every `cyclesBeforeLongBreak`-th cycle, the way the
 *    technique is actually practised. Nothing is earned by degree — a cycle
 *    is either done or it isn't.
 *  - **`allowance`** — a flat pool per `period`, not earned by working at
 *    all. `{ kind: 'block' }` is one allowance for the whole session, spent
 *    however you like; `{ kind: 'rolling' }` refills continuously, so at
 *    any moment you may have used at most `allowanceMs` within the last
 *    `windowMs` of work.
 *  - **`reward`** — `accrual`'s own earn-at-a-ratio arithmetic, but capped by
 *    a sliding `expiresAfterMs` window rather than a total budget that never
 *    shrinks: reward earned more than `expiresAfterMs` of work ago no longer
 *    counts, so a pool left unspent decays instead of accumulating forever.
 *  - **`sessions`** — a plain count. `allowedUses` breaks of `useMs` each,
 *    however the ratio of work to break would otherwise be argued about.
 *
 * ## What did not make it into this pass, and why
 *
 * The plan's own wording for `allowance` also names daily, weekly and
 * monthly refills. Building those honestly needs a ledger that survives
 * *between* sessions — calendar boundaries, a timezone, state that outlives
 * one session's `BreakState` — which is a different feature (a new store,
 * not a new `BreakSpec` arm) from everything else breaks have ever needed.
 * `rolling` and `block` cover what a single session can express on its own,
 * and are additive: reopening calendar-period allowances later costs a new
 * `period` member and its own persistence, not a redesign of this union.
 *
 * ## Accounting, and why exit test 3 is answered by construction
 *
 * Every quantity these five kinds read — `workedMs`, `usedMs`,
 * `sinceLastBreakMs`, `breaksTaken`, and the usage ledger `sumWithinWindow`
 * reads for `allowance`/`reward` — is derived from `workedMs`, which is
 * `ElapsedTracker`'s own elapsed time with break credit removed.
 * `ElapsedTracker` already treats the wall clock as a witness, never a
 * source, while the service is running (`clock/monotonic-clock.ts`), so
 * every one of these accounting rules inherits that immunity for free rather
 * than needing its own dual-clock arithmetic the way `BreakTimer`'s
 * *within-one-break* progress tracking does. See `sumWithinWindow`'s own doc
 * comment.
 */
export type BreakSpec =
  | {
      readonly kind: 'accrual';
      readonly earnRatio: number;
      readonly totalBudgetMs: number;
    }
  | {
      readonly kind: 'pomodoro';
      readonly workMs: number;
      readonly breakMs: number;
      readonly longBreakMs: number;
      /** Every Nth break is the long one. 0 means "never" — no long break at all. */
      readonly cyclesBeforeLongBreak: number;
    }
  | {
      readonly kind: 'allowance';
      readonly allowanceMs: number;
      readonly period: AllowancePeriod;
    }
  | {
      readonly kind: 'reward';
      readonly earnRatio: number;
      readonly expiresAfterMs: number;
    }
  | { readonly kind: 'sessions'; readonly allowedUses: number; readonly useMs: number };

export type AllowancePeriod =
  { readonly kind: 'block' } | { readonly kind: 'rolling'; readonly windowMs: number };

export type BreakSpecKind = BreakSpec['kind'];

export const BREAK_SPEC_KINDS: readonly BreakSpecKind[] = Object.freeze([
  'accrual',
  'pomodoro',
  'allowance',
  'reward',
  'sessions',
]);

/** The `'accrual'` member of `BreakSpec` on its own, for code that only ever deals with that one type. */
export type AccrualSpec = Extract<BreakSpec, { readonly kind: 'accrual' }>;

export const DEFAULT_ACCRUAL_SPEC: AccrualSpec = Object.freeze({
  kind: 'accrual',
  earnRatio: 0.2,
  totalBudgetMs: 60 * 60_000,
});

// ── start gates (parity plan phase 12b) ─────────────────────────────────────

/**
 * Friction on *starting* a break, so it costs more than a reflexive click —
 * conceptually the same reasoning `LockSpec`'s `delay` gives the stop code,
 * aimed at the other door instead.
 *
 * `'none'` starts immediately, as every break always has. `'delay'` arms a
 * countdown and starts the break on its own once it elapses — the same
 * "attempting always succeeds, only the effect is deferred" shape
 * `canAttemptStop`'s own `delay` case uses. `'randomText'` shows a random
 * string that must be retyped exactly before the break starts, with no
 * expiry: get it wrong and the same challenge stands, get distracted and it
 * simply waits.
 *
 * A gate is chosen with the rest of the policy and frozen at commit, exactly
 * like `relief` — nothing about *how hard it is to start a break* can be
 * loosened mid-session any more than *what a break is allowed to open* can.
 */
export type BreakGate =
  | { readonly kind: 'none' }
  | { readonly kind: 'delay'; readonly delayMs: number }
  | { readonly kind: 'randomText'; readonly length: number };

export const DEFAULT_BREAK_GATE: BreakGate = Object.freeze({ kind: 'none' });

/** Ten seconds — trivial to wait out, but long enough that it cannot be missed. */
export const BREAK_GATE_DELAY_MIN_MS = 10_000;
/** Ten minutes — a gate on starting, not a second cooldown grafted on top of one. */
export const BREAK_GATE_DELAY_MAX_MS = 10 * 60_000;
export const BREAK_GATE_TEXT_MIN_LENGTH = 8;
export const BREAK_GATE_TEXT_MAX_LENGTH = 64;

export interface BreakPolicy {
  readonly enabled: boolean;
  /** Longest single break. Clamped to `BREAK_HARD_MAX_MS` wherever it is used. */
  readonly maxBreakMs: number;
  /** Shortest single break, so the button cannot be used as a stutter-toggle. */
  readonly minBreakMs: number;
  /** Work required after a break ends before another may start. Every type shares it. */
  readonly cooldownMs: number;
  readonly relief: BreakRelief;
  readonly spec: BreakSpec;
  readonly gate: BreakGate;
}

export const DEFAULT_BREAK_POLICY: BreakPolicy = Object.freeze({
  enabled: true,
  maxBreakMs: BREAK_HARD_MAX_MS,
  minBreakMs: 60_000,
  cooldownMs: 10 * 60_000,
  relief: 'none' as const,
  spec: DEFAULT_ACCRUAL_SPEC,
  gate: DEFAULT_BREAK_GATE,
});

/** A completed break's contribution to a usage ledger — see `sumWithinWindow`. */
export interface BreakUsageEntry {
  /** Worked time (never wall-clock) at which this chunk of break was taken. */
  readonly atWorkedMs: number;
  readonly ms: number;
}

/** Everything the interface needs to draw the break card. */
export interface BreakStatus {
  readonly enabled: boolean;
  readonly active: boolean;
  /** How long the running break was granted for. Zero when none is running. */
  readonly plannedMs: number;
  readonly remainingMs: number;
  readonly startedAtWallClock: number | null;
  /**
   * Break time credited so far this session, including the break in progress.
   *
   * This is also exactly how far the session's end has moved later, so the
   * interface adds it to `plannedEndWallClock` to show when the session will
   * really finish.
   */
  readonly usedMs: number;
  /**
   * The size of the current pool, before this session's usage is subtracted.
   * Zero for `pomodoro` and `sessions`, which do not accrue a spendable pool
   * at all — see `earnedBreakMs`'s own doc comment.
   */
  readonly earnedMs: number;
  /** What could be started right now: the type's own rule, capped by `maxBreakMs`. */
  readonly availableMs: number;
  readonly breaksTaken: number;
  /** Worked time since the last break ended, or since the session started. */
  readonly sinceLastBreakMs: number;
  /** Total worked time — session elapsed with break time removed. */
  readonly workedMs: number;
  /** Null when a break may start now; otherwise why not, in the user's words. */
  readonly blockedReason: string | null;
  /** A gate armed by a `startBreak` call, waiting to let the break actually begin. */
  readonly pendingGate: BreakGateChallenge | null;
}

/** What `BreakStatus.pendingGate` shows while a start gate is being cleared. */
export interface BreakGateChallenge {
  readonly kind: BreakGate['kind'];
  /** Counts down to zero, then the break starts on its own. Null outside `delay`. */
  readonly remainingMs: number | null;
  /** The text to retype exactly. Null outside `randomText`. */
  readonly challenge: string | null;
}

export const NO_BREAKS: BreakStatus = Object.freeze({
  enabled: false,
  active: false,
  plannedMs: 0,
  remainingMs: 0,
  startedAtWallClock: null,
  usedMs: 0,
  earnedMs: 0,
  availableMs: 0,
  breaksTaken: 0,
  sinceLastBreakMs: 0,
  workedMs: 0,
  blockedReason: null,
  pendingGate: null,
});

/**
 * Sums usage entries within the last `windowMs` of worked time.
 *
 * Keyed on worked time, never wall-clock time, for the same reason nothing
 * else in this file is: `workedMs` already comes from `ElapsedTracker`'s
 * monotonic-only live accounting, so a window built on it inherits that
 * immunity to clock tampering for free — see the module doc comment's
 * "Accounting, and why exit test 3 is answered by construction".
 */
export function sumWithinWindow(
  log: readonly BreakUsageEntry[],
  nowWorkedMs: number,
  windowMs: number,
): number {
  if (!Number.isFinite(windowMs) || windowMs <= 0) return 0;
  let total = 0;
  for (const entry of log) {
    if (nowWorkedMs - entry.atWorkedMs < windowMs) total += Math.max(0, entry.ms);
  }
  return total;
}

/**
 * The size of the type's own pool, before this session's usage is subtracted.
 *
 * `pomodoro` and `sessions` return 0 deliberately: neither accrues anything
 * that degree of work could partially fill. A cycle either is or is not due;
 * a use either has or has not been spent. Reporting a manufactured number for
 * "earned" there would be less honest than reporting none.
 */
export function earnedBreakMs(policy: BreakPolicy, workedMs: number): number {
  if (!policy.enabled) return 0;
  const worked = Math.max(0, workedMs);
  const spec = policy.spec;
  switch (spec.kind) {
    case 'accrual':
      return Math.min(
        worked * Math.max(0, spec.earnRatio),
        Math.max(0, spec.totalBudgetMs),
      );
    case 'reward':
      return (
        Math.max(0, spec.earnRatio) * Math.min(worked, Math.max(0, spec.expiresAfterMs))
      );
    case 'allowance':
      return Math.max(0, spec.allowanceMs);
    case 'pomodoro':
    case 'sessions':
      return 0;
  }
}

/** Everything `availableBreakMs`/`decideBreak` need beyond the policy itself. */
export interface BreakAccountingInput {
  readonly workedMs: number;
  readonly usedMs: number;
  readonly sinceLastBreakMs: number;
  readonly breaksTaken: number;
  /** Only consulted by `allowance`/`reward`. Ignored, harmlessly, by the rest. */
  readonly usageLog: readonly BreakUsageEntry[];
}

/** The longest break that could start right now, under whichever type is configured. */
export function availableBreakMs(
  policy: BreakPolicy,
  input: BreakAccountingInput,
): number {
  if (!policy.enabled) return 0;
  const ceiling = Math.min(policy.maxBreakMs, BREAK_HARD_MAX_MS);
  const spec = policy.spec;
  switch (spec.kind) {
    case 'accrual': {
      const unspent = earnedBreakMs(policy, input.workedMs) - Math.max(0, input.usedMs);
      return Math.max(0, Math.min(unspent, ceiling));
    }
    case 'reward': {
      const pool = earnedBreakMs(policy, input.workedMs);
      const usedRecently = sumWithinWindow(
        input.usageLog,
        input.workedMs,
        Math.max(0, spec.expiresAfterMs),
      );
      return Math.max(0, Math.min(pool - usedRecently, ceiling));
    }
    case 'allowance': {
      const usedRecently =
        spec.period.kind === 'rolling'
          ? sumWithinWindow(
              input.usageLog,
              input.workedMs,
              Math.max(0, spec.period.windowMs),
            )
          : Math.max(0, input.usedMs);
      return Math.max(0, Math.min(Math.max(0, spec.allowanceMs) - usedRecently, ceiling));
    }
    case 'sessions':
      return input.breaksTaken < Math.max(0, spec.allowedUses)
        ? Math.min(Math.max(0, spec.useMs), ceiling)
        : 0;
    case 'pomodoro': {
      if (input.sinceLastBreakMs < Math.max(0, spec.workMs)) return 0;
      const dueForLong =
        spec.cyclesBeforeLongBreak > 0 &&
        (input.breaksTaken + 1) % spec.cyclesBeforeLongBreak === 0;
      return Math.min(Math.max(0, dueForLong ? spec.longBreakMs : spec.breakMs), ceiling);
    }
  }
}

export type BreakDecision =
  | { readonly ok: true; readonly durationMs: number }
  | { readonly ok: false; readonly reason: string };

/**
 * Decides whether a requested break may start, and for how long.
 *
 * Pure, and shared, so the button can grey itself out with the same rule the
 * core enforces. A request longer than what is available is trimmed rather
 * than refused — being told "you have 7 minutes" and given 7 minutes is
 * kinder than being told "no" for asking for 10 — except for `sessions` and
 * `pomodoro`, where a "use" is a fixed length by definition and trimming it
 * would silently turn a session-based break into an accrual-shaped one.
 */
export function decideBreak(
  policy: BreakPolicy,
  input: BreakAccountingInput & { readonly active: boolean },
  requestedMs: number,
): BreakDecision {
  if (!policy.enabled) {
    return { ok: false, reason: 'Breaks are switched off for this session.' };
  }
  if (input.active) {
    return { ok: false, reason: 'A break is already running.' };
  }
  if (input.breaksTaken > 0 && input.sinceLastBreakMs < policy.cooldownMs) {
    const waitMs = policy.cooldownMs - input.sinceLastBreakMs;
    return {
      ok: false,
      reason: `Another ${minutes(waitMs)} of work before the next break.`,
    };
  }
  const available = availableBreakMs(policy, input);
  if (available < policy.minBreakMs) {
    return { ok: false, reason: reasonForNoneAvailable(policy, input) };
  }
  const fixedLength = policy.spec.kind === 'sessions' || policy.spec.kind === 'pomodoro';
  const wanted = Number.isFinite(requestedMs) ? requestedMs : 0;
  const durationMs = fixedLength
    ? available
    : Math.floor(Math.min(Math.max(wanted, policy.minBreakMs), available));
  return { ok: true, durationMs };
}

/** Why nothing is available right now, worded for whichever type is configured. */
function reasonForNoneAvailable(
  policy: BreakPolicy,
  input: BreakAccountingInput,
): string {
  const spec = policy.spec;
  switch (spec.kind) {
    case 'accrual':
    case 'reward':
      return input.usedMs > 0
        ? 'You have used this session’s break time. Keep working to earn more.'
        : 'Keep going — break time is earned as you work.';
    case 'allowance':
      return spec.period.kind === 'rolling'
        ? 'Your break allowance is used up for now. It refills as time passes.'
        : 'You have used this session’s break allowance.';
    case 'sessions':
      return 'You have used every break this session allows.';
    case 'pomodoro': {
      const remaining = Math.max(0, spec.workMs - input.sinceLastBreakMs);
      return `Keep working — your next break is available after ${minutes(remaining)} more.`;
    }
  }
}

function minutes(ms: number): string {
  const m = Math.max(1, Math.ceil(ms / 60_000));
  return `${String(m)} minute${m === 1 ? '' : 's'}`;
}

// ── validation ───────────────────────────────────────────────────────────

export interface BreakIssue {
  readonly field: string;
  readonly message: string;
}

/** Checks a break spec before its policy can be committed. */
export function validateBreakSpec(spec: BreakSpec): readonly BreakIssue[] {
  const issues: BreakIssue[] = [];
  const bad = (field: string, message: string): void => {
    issues.push({ field: `breaks.spec.${field}`, message });
  };

  switch (spec.kind) {
    case 'accrual':
      if (!Number.isFinite(spec.earnRatio) || spec.earnRatio < 0) {
        bad('earnRatio', 'Break time earned per minute worked cannot be negative.');
      } else if (spec.earnRatio > 1) {
        bad(
          'earnRatio',
          'A ratio above 1 would earn more break time than the work that produced it.',
        );
      }
      if (spec.totalBudgetMs < 0) bad('totalBudgetMs', 'The budget cannot be negative.');
      break;
    case 'reward':
      if (!Number.isFinite(spec.earnRatio) || spec.earnRatio < 0) {
        bad('earnRatio', 'Break time earned per minute worked cannot be negative.');
      } else if (spec.earnRatio > 1) {
        bad(
          'earnRatio',
          'A ratio above 1 would earn more break time than the work that produced it.',
        );
      }
      if (!Number.isFinite(spec.expiresAfterMs) || spec.expiresAfterMs <= 0) {
        bad('expiresAfterMs', 'Reward must expire after a positive amount of time.');
      }
      break;
    case 'allowance':
      if (!Number.isFinite(spec.allowanceMs) || spec.allowanceMs < 0) {
        bad('allowanceMs', 'The allowance cannot be negative.');
      }
      if (spec.period.kind === 'rolling') {
        if (!Number.isFinite(spec.period.windowMs) || spec.period.windowMs <= 0) {
          bad('period.windowMs', 'A rolling window must be a positive length of time.');
        }
      }
      break;
    case 'sessions':
      if (!Number.isInteger(spec.allowedUses) || spec.allowedUses < 0) {
        bad('allowedUses', 'The number of uses must be a whole number, zero or more.');
      }
      if (!Number.isFinite(spec.useMs) || spec.useMs <= 0) {
        bad('useMs', 'Each use must be a positive length of time.');
      }
      break;
    case 'pomodoro':
      if (!Number.isFinite(spec.workMs) || spec.workMs <= 0) {
        bad('workMs', 'The work interval must be a positive length of time.');
      }
      if (!Number.isFinite(spec.breakMs) || spec.breakMs <= 0) {
        bad('breakMs', 'The break length must be a positive length of time.');
      }
      if (!Number.isFinite(spec.longBreakMs) || spec.longBreakMs < 0) {
        bad('longBreakMs', 'The long break length cannot be negative.');
      }
      if (
        !Number.isInteger(spec.cyclesBeforeLongBreak) ||
        spec.cyclesBeforeLongBreak < 0
      ) {
        bad(
          'cyclesBeforeLongBreak',
          'Cycles before a long break must be a whole number, zero or more.',
        );
      }
      break;
  }
  return issues;
}

/** Checks a break gate before its policy can be committed. */
export function validateBreakGate(gate: BreakGate): readonly BreakIssue[] {
  const issues: BreakIssue[] = [];
  const bad = (field: string, message: string): void => {
    issues.push({ field: `breaks.gate.${field}`, message });
  };

  if (gate.kind === 'delay') {
    if (!Number.isFinite(gate.delayMs) || gate.delayMs < BREAK_GATE_DELAY_MIN_MS) {
      bad('delayMs', 'A break delay gate must be at least ten seconds.');
    } else if (gate.delayMs > BREAK_GATE_DELAY_MAX_MS) {
      bad('delayMs', 'A break delay gate cannot exceed ten minutes.');
    }
  }
  if (gate.kind === 'randomText') {
    if (
      !Number.isInteger(gate.length) ||
      gate.length < BREAK_GATE_TEXT_MIN_LENGTH ||
      gate.length > BREAK_GATE_TEXT_MAX_LENGTH
    ) {
      bad(
        'length',
        `A retyped challenge must be between ${String(BREAK_GATE_TEXT_MIN_LENGTH)} and ${String(BREAK_GATE_TEXT_MAX_LENGTH)} characters.`,
      );
    }
  }
  return issues;
}
