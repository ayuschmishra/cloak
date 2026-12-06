/**
 * How aggressively Cloak enforces a session.
 *
 * These are ordered: every level includes everything the level below it does.
 */
export const LOCKDOWN_LEVELS = ['light', 'strict', 'maximum'] as const;

export type LockdownLevel = (typeof LOCKDOWN_LEVELS)[number];

/** Numeric rank, so code can ask "is this at least strict?" without a switch. */
export const LOCKDOWN_RANK: Readonly<Record<LockdownLevel, number>> = Object.freeze({
  light: 0,
  strict: 1,
  maximum: 2,
});

export function isAtLeast(level: LockdownLevel, floor: LockdownLevel): boolean {
  return LOCKDOWN_RANK[level] >= LOCKDOWN_RANK[floor];
}

/**
 * What each level actually switches on. The service reads this rather than
 * scattering `if (level === 'maximum')` checks across the enforcers.
 */
export interface LockdownCapabilities {
  /** Websites not on the allowlist are blocked (rather than merely discouraged). */
  readonly websiteAllowlist: boolean;
  /** Applications outside the allowlist are terminated. */
  readonly appTermination: boolean;
  /** Per-application outbound firewall rules. */
  readonly firewallRules: boolean;
  /** Pin DNS and block DNS-over-HTTPS resolvers so the hosts layer can't be skipped. */
  readonly dnsLock: boolean;
  /** Block known VPN/proxy clients and ports. */
  readonly vpnResistance: boolean;
  /** Refuse to let the session be paused. */
  readonly noPause: boolean;
  /** Refuse to let the policy be edited, even by an administrator. */
  readonly frozenPolicy: boolean;
  /** Watchdog restarts enforcement if it stops. */
  readonly watchdog: boolean;
  /**
   * The five hard-lockdown blocks (parity plan phase 9), each a documented,
   * reversible Windows mechanism rather than a hidden one — see
   * `docs/ENFORCEMENT.md`. Off at Light, on at Strict and Maximum, matching
   * how Cold Turkey ships them.
   */
  /** `DisableTaskMgr` under the interactive user's hive; re-asserted on drift. */
  readonly blockTaskManager: boolean;
  /** The uninstaller refuses to run, and its filename is on the kill list. */
  readonly blockUninstaller: boolean;
  /** The installer's filename is on the kill list, so it cannot run over a locked session. */
  readonly blockInstaller: boolean;
  /** `SeSystemtimePrivilege` removed; the classic and modern date/time UIs closed. */
  readonly blockTimeSettings: boolean;
  /** The classic and modern account-management UIs closed. */
  readonly blockAccountSettings: boolean;
}

const LIGHT: LockdownCapabilities = Object.freeze({
  // Light is a denylist: it blocks the obvious distractions and leaves the rest
  // alone. Allowlist-only behaviour starts at Strict (blueprint §9).
  websiteAllowlist: false,
  appTermination: false,
  firewallRules: false,
  dnsLock: false,
  vpnResistance: false,
  noPause: false,
  frozenPolicy: false,
  watchdog: true,
  blockTaskManager: false,
  blockUninstaller: false,
  blockInstaller: false,
  blockTimeSettings: false,
  blockAccountSettings: false,
});

const STRICT: LockdownCapabilities = Object.freeze({
  ...LIGHT,
  websiteAllowlist: true,
  appTermination: true,
  firewallRules: true,
  dnsLock: true,
  noPause: true,
  frozenPolicy: true,
  blockTaskManager: true,
  blockUninstaller: true,
  blockInstaller: true,
  blockTimeSettings: true,
  blockAccountSettings: true,
});

const MAXIMUM: LockdownCapabilities = Object.freeze({
  ...STRICT,
  vpnResistance: true,
});

export const CAPABILITIES: Readonly<Record<LockdownLevel, LockdownCapabilities>> =
  Object.freeze({ light: LIGHT, strict: STRICT, maximum: MAXIMUM });

export function capabilitiesFor(level: LockdownLevel): LockdownCapabilities {
  return CAPABILITIES[level];
}
