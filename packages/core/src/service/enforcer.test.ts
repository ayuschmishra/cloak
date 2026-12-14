import { describe, expect, it } from 'vitest';
import { STUDY_POLICY } from '../policy/defaults.js';
import { planFor, reliefPlanFor, OPEN_WEBSITE_POLICY } from './enforcer.js';

/**
 * `reliefPlanFor` — parity plan phase 12.
 *
 * `session-engine.test.ts`'s `describe('relief', ...)` block proves this is
 * wired into a real session's break lifecycle; what belongs here is the pure
 * transformation itself, checked against every capability it touches and
 * every one it must leave alone.
 */
describe('reliefPlanFor', () => {
  const real = planFor(STUDY_POLICY, 'session-1'); // STUDY_POLICY is Strict

  it('opens the content and network capabilities', () => {
    const relief = reliefPlanFor(real);
    expect(relief.capabilities.websiteAllowlist).toBe(false);
    expect(relief.capabilities.appTermination).toBe(false);
    expect(relief.capabilities.firewallRules).toBe(false);
    expect(relief.capabilities.dnsLock).toBe(false);
    expect(relief.capabilities.vpnResistance).toBe(false);
  });

  it('leaves every anti-tampering capability exactly as the real plan had it', () => {
    const relief = reliefPlanFor(real);
    expect(relief.capabilities.blockTaskManager).toBe(real.capabilities.blockTaskManager);
    expect(relief.capabilities.blockUninstaller).toBe(real.capabilities.blockUninstaller);
    expect(relief.capabilities.blockInstaller).toBe(real.capabilities.blockInstaller);
    expect(relief.capabilities.blockTimeSettings).toBe(
      real.capabilities.blockTimeSettings,
    );
    expect(relief.capabilities.blockAccountSettings).toBe(
      real.capabilities.blockAccountSettings,
    );
    expect(relief.capabilities.noPause).toBe(real.capabilities.noPause);
    expect(relief.capabilities.frozenPolicy).toBe(real.capabilities.frozenPolicy);
    expect(relief.capabilities.watchdog).toBe(real.capabilities.watchdog);
    // Strict has all five hard blocks on — the assertions above are only
    // meaningful if that is true, otherwise they would pass by both sides
    // being false.
    expect(real.capabilities.blockTaskManager).toBe(true);
  });

  it('replaces the raw policy websites/apps, not only the compiled and capability forms', () => {
    // `enforce/hosts.ts`'s `blockedHostsFor` reads `plan.policy.websites`
    // directly. A relief plan that left the raw policy denying everything
    // while only flipping `capabilities.websiteAllowlist` would still sink
    // every seeded distraction outright — see the `forced` set in
    // `blockedHostsFor`, which does not consult that capability at all.
    const relief = reliefPlanFor(real);
    expect(relief.policy.websites).toEqual(OPEN_WEBSITE_POLICY);
    expect(relief.policy.apps.defaultAction).toBe('allow');
    expect(relief.policy.apps.terminateOnLaunch).toBe(false);
    expect(relief.websites.decide('reddit.com').verdict).not.toBe('block');
  });

  it('forces neither YouTube nor websites outright — relief means reachable, not sunk', () => {
    const gapOpen = planFor(STUDY_POLICY, 'session-1', true, true);
    const relief = reliefPlanFor(gapOpen);
    expect(relief.blockYouTubeOutright).toBe(false);
    expect(relief.blockWebsitesOutright).toBe(false);
  });

  it('keeps the same session id, so cleanup during the break still targets the right session', () => {
    const relief = reliefPlanFor(real);
    expect(relief.sessionId).toBe(real.sessionId);
  });

  it('leaves the policy the real plan was not about (lockdown, breaks, youtube) untouched', () => {
    const relief = reliefPlanFor(real);
    expect(relief.policy.lockdown).toBe(real.policy.lockdown);
    expect(relief.policy.breaks).toEqual(real.policy.breaks);
    expect(relief.policy.youtube).toEqual(real.policy.youtube);
  });
});

describe('planFor — blocking every site is the user’s choice', () => {
  it('enforces an allowlist at strict only when the block blocks everything', () => {
    const open = {
      ...STUDY_POLICY,
      lockdown: 'strict' as const,
      websites: { ...STUDY_POLICY.websites, defaultAction: 'allow' as const },
    };
    expect(planFor(open, 's').capabilities.websiteAllowlist).toBe(false);

    const withStar = {
      ...open,
      websites: {
        ...open.websites,
        urlRules: [{ pattern: '*.*', action: 'deny' as const }],
      },
    };
    expect(planFor(withStar, 's').capabilities.websiteAllowlist).toBe(true);
  });

  it('never enforces an allowlist at light, even with *.*', () => {
    const light = {
      ...STUDY_POLICY,
      lockdown: 'light' as const,
      websites: { ...STUDY_POLICY.websites, defaultAction: 'block' as const },
    };
    expect(planFor(light, 's').capabilities.websiteAllowlist).toBe(false);
  });
});
