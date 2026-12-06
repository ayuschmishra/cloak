/**
 * Phase 11b exit test 4: the escalation ladder in order — filter goes quiet
 * → hosts sink first, browser still running; only a browser observed
 * reaching a blocked host is closed; the kill rate limit holds and the third
 * failure degrades rather than looping.
 *
 * The exhaustive suites live next to the code, the same split every phase's
 * exit test 1 in this project uses:
 *   - `packages/core/src/service/browser-guard.test.ts` — the rate limit and
 *     the process-closing mechanics, in isolation from a running session.
 *   - `packages/core/src/service/daemon.test.ts`, describe block "the
 *     escalation ladder (parity plan phase 11b)" — the same mechanism wired
 *     into a real service over the real RPC transport.
 *   - `packages/core/src/service/fortress.test.ts` — `websiteFilterStatus`,
 *     the pure function that decides a browser is unfiltered in the first
 *     place, and `hosts.test.ts`'s "the website filter going quiet" suite —
 *     stage one, the hosts-file fallback, on its own.
 *
 * This file restates the ladder at the level the plan states it: one
 * escalation, start to finish, asserted in order rather than in pieces.
 */
import { describe, expect, it } from 'vitest';
import {
  BrowserGuard,
  FakeCommandRunner,
  KILL_COOLDOWN_MS,
  MAX_KILLS_PER_SESSION,
  STUDY_POLICY,
  blockedHostsFor,
  planFor,
} from '@cloak/core';

const RUNNING_FIREFOX = '"firefox.exe","4210","Console","1","300 K"';

describe('the escalation ladder, start to finish', () => {
  it('stage 1: the hosts layer sinks what it can while the browser keeps running', () => {
    const policy = {
      ...STUDY_POLICY,
      websites: {
        ...STUDY_POLICY.websites,
        urlRules: [{ pattern: 'timewaster.example', action: 'deny' as const }],
      },
    };
    // Filter healthy: the extension-only rule is not sunk — it does not need
    // to be, the extension is enforcing it.
    const filtered = blockedHostsFor(planFor(policy, 'sess-1', false, false));
    expect(filtered).not.toContain('timewaster.example');

    // Filter confirmed quiet: stage 1 sinks it. Nothing about the browser is
    // touched at this stage — the "browser still running" half of the claim.
    const quiet = blockedHostsFor(planFor(policy, 'sess-1', false, true));
    expect(quiet).toContain('timewaster.example');
  });

  it('stage 2: only once a gap the hosts layer cannot cover is confirmed does closing begin', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', { stdout: RUNNING_FIREFOX });
    const guard = new BrowserGuard({ runner, graceMs: 10 });

    // Asked politely first — the same courtesy every closed process gets.
    const askedOnly = await guard.sweep(['firefox.exe'], 0, 'unsupported-browser');
    expect(askedOnly).toEqual([]);
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(0);

    // Still there past its grace period: now it is actually closed.
    const closed = await guard.sweep(['firefox.exe'], 100, 'unsupported-browser');
    expect(closed.map((p) => p.name)).toEqual(['firefox.exe']);
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(1);
  });

  it('stage 3: the rate limit holds, and the third failure degrades rather than looping', async () => {
    const runner = new FakeCommandRunner();
    const guard = new BrowserGuard({ runner, graceMs: 0 });
    let t = 0;

    for (let i = 0; i < MAX_KILLS_PER_SESSION; i++) {
      runner.clear();
      runner.reply('tasklist', {
        stdout: `"firefox.exe","${String(5000 + i)}","Console","1","300 K"`,
      });
      await guard.sweep(['firefox.exe'], t, 'unsupported-browser'); // ask
      await guard.sweep(['firefox.exe'], t, 'unsupported-browser'); // force (graceMs: 0)
      t += KILL_COOLDOWN_MS;
    }
    expect(guard.killCount).toBe(MAX_KILLS_PER_SESSION);
    expect(guard.degraded).toBe(true);

    // A fourth reappearance is not closed — the hosts layer holds the line
    // alone from here, exactly as stage 1 already does for what it can reach.
    runner.clear();
    runner.reply('tasklist', { stdout: '"firefox.exe","9999","Console","1","300 K"' });
    await guard.sweep(['firefox.exe'], t, 'unsupported-browser');
    await guard.sweep(['firefox.exe'], t + 10, 'unsupported-browser');
    expect(runner.matching('taskkill')).toHaveLength(0);
  });
});
