import { describe, expect, it } from 'vitest';
import {
  CAPABILITIES,
  LOCKDOWN_LEVELS,
  capabilitiesFor,
  isAtLeast,
  type LockdownCapabilities,
} from './lockdown.js';

describe('lockdown levels', () => {
  it('is ordered light < strict < maximum', () => {
    expect(isAtLeast('maximum', 'strict')).toBe(true);
    expect(isAtLeast('strict', 'strict')).toBe(true);
    expect(isAtLeast('light', 'strict')).toBe(false);
  });

  it('each level is a superset of the one below it', () => {
    // Blueprint §9 describes the levels cumulatively ("everything above plus…").
    // Nothing may be switched off as the level rises.
    const keys = Object.keys(CAPABILITIES.light) as (keyof LockdownCapabilities)[];
    for (let i = 1; i < LOCKDOWN_LEVELS.length; i++) {
      const lower = capabilitiesFor(LOCKDOWN_LEVELS[i - 1]!);
      const higher = capabilitiesFor(LOCKDOWN_LEVELS[i]!);
      for (const k of keys) {
        if (lower[k]) {
          expect(higher[k], `${LOCKDOWN_LEVELS[i]}.${k} must stay on`).toBe(true);
        }
      }
    }
  });

  it('Light is a denylist, not an allowlist', () => {
    // Blueprint §9: Light is "basic productivity restrictions"; allowlist-only
    // behaviour begins at Strict. Getting this wrong made the shipped Light
    // profile fail its own validator.
    expect(capabilitiesFor('light').websiteAllowlist).toBe(false);
    expect(capabilitiesFor('strict').websiteAllowlist).toBe(true);
  });

  it('Strict adds app termination, firewall rules, DNS lock and a frozen policy', () => {
    const s = capabilitiesFor('strict');
    expect(s.appTermination).toBe(true);
    expect(s.firewallRules).toBe(true);
    expect(s.dnsLock).toBe(true);
    expect(s.frozenPolicy).toBe(true);
    expect(s.noPause).toBe(true);
  });

  it('only Maximum adds VPN resistance', () => {
    expect(capabilitiesFor('light').vpnResistance).toBe(false);
    expect(capabilitiesFor('strict').vpnResistance).toBe(false);
    expect(capabilitiesFor('maximum').vpnResistance).toBe(true);
  });

  it('the watchdog runs at every level', () => {
    // Design rule R8: enforcement never depends on the UI, whatever the level.
    for (const level of LOCKDOWN_LEVELS) {
      expect(capabilitiesFor(level).watchdog).toBe(true);
    }
  });

  it('capability tables are frozen', () => {
    expect(Object.isFrozen(CAPABILITIES.maximum)).toBe(true);
  });
});
