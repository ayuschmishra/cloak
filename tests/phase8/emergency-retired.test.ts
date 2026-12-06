import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CORE_METHODS,
  FROZEN_WHILE_LOCKED,
  RETIRED_SESSION_OUTCOMES,
  SESSION_STATES,
  isFrozenWhileLocked,
  isRetiredOutcome,
} from '@cloak/shared';

/**
 * PHASE 8 — the emergency unlock is gone, and the reset is not freezable.
 *
 * Exit tests **1 and 12**:
 *
 *    1. `reset.start`, `reset.status`, `reset.cancel` and `reset.complete` are
 *       absent from `FROZEN_WHILE_LOCKED` — asserted against the list itself
 *   12. no `unlock.*` RPC remains in the contract, and no screen renders an
 *       emergency-unlock affordance — asserted by scanning the contract and the
 *       renderer, not by a call that happens to fail
 *
 * ## Why both halves are written as scans rather than as calls
 *
 * The plan is explicit about this and it is worth restating, because a call-based
 * version of either test is the obvious thing to write and is worth almost
 * nothing.
 *
 * For test 1: `await core.request('reset.start')` succeeding during a locked
 * session proves that *today's* daemon does not refuse it. It proves nothing
 * about the list, and the list is the thing that will be edited. The failure
 * being guarded against is somebody adding the four names to
 * `FROZEN_WHILE_LOCKED` in good faith while tidying up — the array reads like an
 * inventory of mutations, `reset.complete` mutates a great deal, and the comment
 * above it is the only thing that says otherwise. So this walks the array.
 *
 * For test 12: an `unlock.*` call throwing `E_UNKNOWN_METHOD` is equally
 * consistent with the method still being declared in the contract and merely
 * unhandled — which is exactly the half-removed state the plan forbids. And no
 * call at all can prove a *button* is gone. So this reads the source.
 *
 * ## What this test deliberately does not object to
 *
 * `'emergency-unlocked'` still exists, as a retired outcome that no new record
 * can be written with and every old record still parses as. History on disk
 * contains it; deleting the value would drop past sessions out of the weekly
 * totals, which is editing the user's record to tidy a type. The scans below are
 * therefore written to catch *affordances* — a way to do it — and to leave
 * *readings* of it alone, and there are assertions in both directions so the
 * distinction cannot quietly collapse to "no mention anywhere".
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Drops whole-line comments, so the scans below read code and not explanation.
 *
 * This matters more than it looks. Every screen that used to offer the
 * emergency unlock now carries a comment saying what was there and why it went,
 * which is the most useful documentation in those files — and a scan that
 * counted those comments as offences would push whoever next runs this suite
 * into deleting them. What the exit test is about is what the window *shows*.
 *
 * Line-based on purpose: this codebase puts comments on their own lines, so
 * that is all it needs to understand, and it never has to reason about whether
 * a `//` is inside a string. A trailing `// …` comment would therefore be read
 * as code and could fail a scan below. That is the right direction to be wrong
 * in — a loud failure with an obvious fix, rather than a stripper clever enough
 * to hide a real affordance behind a URL.
 */
function withoutComments(text: string): string {
  return text
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line))
    .join('\n');
}

/** Every `.ts`/`.tsx` file under `dir`, recursively, as `[relative, code]`. */
function sources(dir: string): readonly [string, string][] {
  const out: [string, string][] = [];
  const walk = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      const child = `${abs}/${name}`;
      if (statSync(child).isDirectory()) {
        walk(child);
        continue;
      }
      if (!/\.tsx?$/.test(name)) continue;
      out.push([
        child.slice(ROOT.length).replace(/\\/g, '/'),
        withoutComments(readFileSync(child, 'utf8')),
      ]);
    }
  };
  walk(`${ROOT}${dir}`);
  return out;
}

describe('exit test 1 — the way out cannot be frozen', () => {
  const RESET_METHODS = [
    'reset.status',
    'reset.start',
    'reset.cancel',
    'reset.complete',
  ] as const;

  it('declares all four reset methods on the contract', () => {
    // The other half of the same promise. "Absent from the frozen list" is
    // trivially true of a method that does not exist, so the absence below only
    // means something once the presence here is established.
    for (const method of RESET_METHODS) {
      expect(CORE_METHODS).toContain(method);
    }
  });

  it('keeps every reset method out of FROZEN_WHILE_LOCKED', () => {
    // Walking the array, not calling the service. If somebody adds
    // 'reset.complete' to that list, a user two days into their only remaining
    // exit is told the operation is not permitted while a session is locked.
    for (const method of RESET_METHODS) {
      expect(FROZEN_WHILE_LOCKED).not.toContain(method);
      expect(isFrozenWhileLocked(method)).toBe(false);
    }
  });

  it('still freezes the mutations the list exists for', () => {
    // So that a test suite cannot be made green by emptying the array. R5 is a
    // real restriction and this is the proof it survived R9's exemptions.
    expect(isFrozenWhileLocked('profiles.save')).toBe(true);
    expect(isFrozenWhileLocked('settings.clearStopCode')).toBe(true);
    expect(FROZEN_WHILE_LOCKED.length).toBeGreaterThan(0);
  });

  it('leaves the other ways out unfrozen too', () => {
    // Not part of exit test 1, but the same rule and the same one-line mistake.
    // A frozen `stop.submitCode` is a session that cannot be ended by the code
    // that was set to end it.
    expect(isFrozenWhileLocked('stop.submitCode')).toBe(false);
    expect(isFrozenWhileLocked('session.recover')).toBe(false);
    expect(isFrozenWhileLocked('break.end')).toBe(false);
  });
});

describe('exit test 12 — no unlock RPC remains in the contract', () => {
  const contract = readFileSync(`${ROOT}packages/shared/src/ipc/contract.ts`, 'utf8');

  it('declares no method whose name begins with unlock', () => {
    // The scan the plan asks for. There were eight of these.
    const unlocks = CORE_METHODS.filter((m) => m.startsWith('unlock.'));
    expect(unlocks).toEqual([]);
  });

  it('has no unlock method name anywhere in the contract source', () => {
    // `CORE_METHODS` is derived from `ALL_METHODS`, so a name declared in
    // `CoreRequests` and left out of that object would be a compile error rather
    // than something this could miss — but the contract also carries payload
    // types, and a dangling `UnlockHoldParams` is the seam a method gets
    // reinstated through.
    const quoted = [...contract.matchAll(/'unlock[^']*'/g)].map((m) => m[0]);
    expect(quoted).toEqual([]);
    expect(contract).not.toMatch(/\bEmergency[A-Za-z]*\b/);
  });

  it('carries no unlock field on CoreState', () => {
    // It was `unlock: UnlockStatus | null` — null unless a hold was running,
    // which is why nothing noticed for a while that it was the only report of
    // the second door. `reset` replaced it and is present in every state.
    expect(contract).toMatch(/readonly reset: ResetStatus;/);
    expect(contract).not.toMatch(/readonly unlock:/);
  });

  it('has no unlocking session state left to be in', () => {
    // The hold had a state of its own because it ended the session at the end
    // of it. The reset runs beside a session rather than inside one, so there
    // is no state to add back — and a lingering `'unlocking'` in this union
    // would be a state nothing can enter and nothing can leave.
    expect(SESSION_STATES).not.toContain('unlocking');
    expect(SESSION_STATES).toContain('locked');
  });
});

describe('exit test 12 — no screen renders an emergency-unlock affordance', () => {
  const renderer = sources('packages/ui/src/renderer');

  /** Files whose *job* is to read the retired feature's records. */
  const ALLOWED = new Set([
    // The fixtures deliberately contain a pre-8.4 history row, and the Stats
    // screen deliberately still renders the count of them — a tile that appears
    // only when it is true of the user's own history. Both are readings of the
    // past, which is exactly what the migration exists to preserve; the plan is
    // explicit that deleting the value would drop past sessions out of the
    // weekly totals.
    'packages/ui/src/renderer/core/FakeCore.ts',
    // Holds that fixture's week to its figures, the retired count among them
    // (Cold Turkey parity, batch 4) — a reading of past history, nothing more.
    'packages/ui/src/renderer/core/FakeCore.test.ts',
    'packages/ui/src/renderer/screens/Stats.tsx',
    // The tests say the words in order to assert their absence.
    'packages/ui/src/renderer/__tests__/App.test.tsx',
  ]);

  it('ships no emergency unlock screen', () => {
    const files = renderer.map(([path]) => path);
    expect(files.filter((p) => /[Ee]mergency/.test(p))).toEqual([]);
    expect(files.filter((p) => /[Uu]nlock/.test(p))).toEqual([]);
  });

  it('calls no unlock RPC from any screen', () => {
    // The affordance test proper: a button is only an affordance if pressing it
    // does something, and this is the something.
    const offenders = renderer
      .filter(([, code]) => /request\(\s*'unlock\./.test(code))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('offers no unlock control outside the files that read history', () => {
    /*
     * Deliberately a word scan over code, and deliberately narrow.
     *
     * "Emergency" or "unlock" surviving `withoutComments` in a renderer file
     * that is not one of the three above is, in practice, a button, a heading,
     * a label, or body copy telling the user about a door — and all of those are
     * the thing exit test 12 forbids. The allowlist is the honest way to write
     * the exception: an exclusion that names files and says why is auditable,
     * whereas a cleverer regex that happened to skip them would quietly start
     * skipping their replacements too.
     */
    const offenders = renderer
      .filter(([path]) => !ALLOWED.has(path))
      .filter(([, code]) => /emergency|unlock/i.test(code))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('points at the reset in the places the unlock used to be offered', () => {
    // The complement, and the more important direction. Every assertion above
    // is satisfied by deleting the second door entirely rather than replacing
    // it, which would leave a user who forgot their stop code with nothing —
    // the R1 violation this whole phase exists to prevent.
    const code = (name: string): string =>
      renderer.find(([path]) => path.endsWith(name))?.[1] ?? '';

    // Since the Cold Turkey layout (19 Oct 2026) the running block is shown on
    // the dashboard (Overview) and blocks are started from Blocks' start dialog.
    for (const screen of [
      'screens/Overview.tsx',
      'screens/StopSession.tsx',
      'screens/Failed.tsx',
      'screens/Blocks.tsx',
    ]) {
      expect(code(screen), `${screen} must name the 48-hour reset`).toMatch(
        /48-hour reset/,
      );
    }
    expect(code('screens/MasterReset.tsx')).not.toBe('');
  });
});

describe('the history it was right to keep', () => {
  it('still recognises emergency-unlocked as a readable outcome', () => {
    // Exit test 14 asserts the aggregation; this asserts the classification the
    // scans above are careful not to have deleted. A user's journal outlives
    // the feature that wrote it.
    expect(RETIRED_SESSION_OUTCOMES).toContain('emergency-unlocked');
    expect(isRetiredOutcome('emergency-unlocked')).toBe(true);
    expect(isRetiredOutcome('cancelled')).toBe(false);
  });
});
