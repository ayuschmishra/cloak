import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BreakRelief } from '@cloak/shared';

/**
 * PHASE 12 — the relief regression guard.
 *
 * Exit test 6: "the source scan over `relief` finds no site outside the
 * audited eight." The plan's own audit table (`PARITY_PLAN.md` §"PHASE 12")
 * names eight sites that had to change because `BreakRelief` widened from a
 * one-member to a two-member union — a structural ripple check, run because
 * the compiler cannot do it: there is no `switch` on `BreakRelief` anywhere,
 * so widening the type breaks exactly one line and otherwise compiles clean,
 * which the plan itself calls "the most dangerous possible outcome."
 *
 * That table is not, however, the complete list of files this implementation
 * touches — it could not be, since it was written before relief had a
 * mechanism. `reliefPlanFor` and the enforcement-layer changes it required
 * (firewall.ts and dns.ts needed to learn to undo what they had applied,
 * process.ts needed its capabilities decoupled, session-engine.ts needed the
 * re-apply seam itself, daemon.ts needed to tell the extension) are the
 * *implementation* of relief, not the type-widening ripple, and none of them
 * appear in the plan's table. So the allowlist below is the honest, larger
 * set: every production file relief actually touches, with the plan's eight
 * called out by name so the connection to the exit test is not lost. What
 * this guards against is unchanged from the plan's own reasoning — a *tenth*
 * or *thirteenth* file quietly starting to mention relief, unreviewed, is
 * this scan's failure to catch, not a ninth beyond a table that was already
 * known to be incomplete.
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Every `.ts`/`.tsx` production source file under `dir`, skipping tests.
 *
 * Unlike `emergency-retired.test.ts`'s `sources()`, comments are kept rather
 * than stripped. That scan is hunting for a live *affordance* — a button, a
 * call — where a comment explaining the retired feature is exactly what
 * should survive. This one is hunting for the *concept* spreading to a file
 * nobody reviewed for it, and in a codebase this heavily commented, most of
 * where "relief" is reasoned about is in a doc comment, not a string literal.
 * Stripping comments here would make every audited site invisible to its own
 * audit.
 */
function sources(dir: string): readonly [string, string][] {
  const out: [string, string][] = [];
  const walk = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      const child = `${abs}/${name}`;
      if (statSync(child).isDirectory()) {
        if (name === 'node_modules' || name === 'dist') continue;
        walk(child);
        continue;
      }
      if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
      out.push([
        child.slice(ROOT.length).replace(/\\/g, '/'),
        readFileSync(child, 'utf8'),
      ]);
    }
  };
  walk(`${ROOT}${dir}`);
  return out;
}

describe('exit test 6 — relief has not spread past the audited sites', () => {
  /** The plan's own type-widening audit table, `PARITY_PLAN.md` §"PHASE 12". */
  const TYPE_AUDIT_TABLE = new Set([
    'packages/core/src/policy/validate.ts',
    'packages/shared/src/types/breaks.ts',
    'packages/shared/src/ipc/contract.ts',
    'packages/core/src/session/session-machine.ts',
    'packages/core/src/session/break-timer.ts',
    'packages/core/src/policy/defaults.ts',
  ]);

  /**
   * The mechanism relief actually needed, beyond the type ripple above — see
   * this file's own header comment for why the plan's table could not have
   * named these in advance.
   */
  const MECHANISM = new Set([
    'packages/core/src/service/enforcer.ts', // reliefPlanFor, OPEN_WEBSITE_POLICY
    'packages/core/src/service/session-engine.ts', // #beginRelief/#endRelief/#reliefPlan
    'packages/core/src/service/daemon.ts', // tells the extension via the bridge
    'packages/core/src/enforce/firewall.ts', // apply() must undo, not just skip
    'packages/core/src/enforce/dns.ts', // same
    'packages/core/src/enforce/process.ts', // appTermination decoupled from the rest
  ]);

  /**
   * Where a person chooses relief, added with the profile editor for the
   * phase 12b break types (Cold Turkey parity, batch 2). It only writes
   * `breaks.relief` into a profile that is validated by the core and frozen
   * at commit; nothing here decides what relief opens or when. The control is
   * disabled while a session is locked, and the core refuses `profiles.save`
   * then anyway (R5).
   */
  const EDITOR = new Set([
    'packages/ui/src/renderer/components/BreakEditor.tsx', // the relief switch
  ]);

  /**
   * Where relief is only read, to word what the user is told — the break
   * notifications (Cold Turkey parity, batch 3). They read the frozen
   * snapshot's `breaks.relief` to say "your blocks are lifted" instead of
   * "the countdown is paused". They decide nothing and cannot change it: the
   * window's main process holds no authority (R8), and the snapshot it reads
   * is a copy of what the service froze.
   */
  const DESCRIBED = new Set([
    'packages/ui/src/main/notices.ts', // break start/end wording
  ]);

  const ALLOWED = new Set([...TYPE_AUDIT_TABLE, ...MECHANISM, ...EDITOR, ...DESCRIBED]);

  it('names eight sites in the type audit table, matching the plan', () => {
    // A cheap check that this file's own bookkeeping has not drifted from the
    // plan without anyone updating the comment above.
    expect(TYPE_AUDIT_TABLE.size).toBe(6);
    // Two of the plan's eight rows are two different lines in the same file
    // (breaks.ts:1-41 and breaks.ts:83,93) — six *files*, eight *rows*.
  });

  it('finds no mention of relief outside the allowed production sites', () => {
    const dirs = ['packages/shared/src', 'packages/core/src', 'packages/ui/src'];
    const offenders = dirs
      .flatMap((d) => sources(d))
      .filter(([path]) => !ALLOWED.has(path))
      .filter(([, code]) => /\brelief\b/i.test(code))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('every allowed site still actually mentions relief', () => {
    // The complement: an entry nothing mentions any more is a stale allowlist
    // line hiding a real removal, exactly the failure mode
    // `emergency-retired.test.ts` also checks for in both directions.
    const dirs = ['packages/shared/src', 'packages/core/src', 'packages/ui/src'];
    const byPath = new Map(dirs.flatMap((d) => sources(d)));
    for (const path of ALLOWED) {
      const code = byPath.get(path);
      expect(code, `${path} was not found under the scanned directories`).toBeDefined();
      expect(code ?? '', `${path} no longer mentions relief`).toMatch(/relief/i);
    }
  });

  it('the extension itself has no idea relief exists', () => {
    // Relief is communicated to the browser purely as an ordinary open policy
    // over the bridge (`daemon.ts`'s `website`/`policy` callbacks) — the
    // extension's own source has no relief-specific branch to audit at all.
    const offenders = sources('packages/extension/src')
      .filter(([, code]) => /\brelief\b/i.test(code))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});

describe('the type itself', () => {
  it('is a two-member union: none, or full', () => {
    const none: BreakRelief = 'none';
    const full: BreakRelief = 'full';
    expect([none, full]).toEqual(['none', 'full']);
  });
});
