import type {
  AppPolicy,
  LockdownCapabilities,
  Policy,
  WebsitePolicy,
} from '@cloak/shared';
import { CompiledAppPolicy, CompiledWebsitePolicy, capabilitiesFor } from '@cloak/shared';

/**
 * The boundary between deciding and doing.
 *
 * Everything above this line — the session state machine, the clock, the store —
 * is pure and portable. Everything below it touches the operating system: the
 * hosts file, firewall rules, running processes. Phase 4 implements the Windows
 * side against this interface; nothing above needs to change when it lands.
 */

export interface EnforcementPlan {
  readonly policy: Policy;
  readonly capabilities: LockdownCapabilities;
  readonly websites: CompiledWebsitePolicy;
  readonly apps: CompiledAppPolicy;
  /** Identifies the session in anything the enforcer writes, so cleanup is targeted. */
  readonly sessionId: string;
  /**
   * YouTube must be blocked outright, because the filter is not running.
   *
   * The one part of a plan that is *not* a function of the policy alone. The
   * browser extension can be switched off mid-session, and an unfiltered YouTube
   * inside a session that reports itself protected is the worst failure this
   * product has — so the service watches for the filter and re-plans without it.
   * See `youtube-guard.ts`; design rule R4.
   */
  readonly blockYouTubeOutright: boolean;
  /**
   * The website filter must be treated as absent — the heartbeat went quiet,
   * an unsupported browser is open, or incognito was never granted (parity
   * plan phase 11b). The same non-function-of-the-policy-alone shape as
   * `blockYouTubeOutright`, and the same reason: this is the input the hosts
   * layer's `blockedHostsFor` reads to fold in `hostOnlySinkableDenyHosts`,
   * the `urlRules` denies the extension normally carries alone. See
   * `youtube-guard.ts`'s `websiteFilterStatus`.
   */
  readonly blockWebsitesOutright: boolean;
}

export function planFor(
  policy: Policy,
  sessionId: string,
  blockYouTubeOutright = false,
  blockWebsitesOutright = false,
): EnforcementPlan {
  const levelCaps = capabilitiesFor(policy.lockdown);
  return {
    policy,
    sessionId,
    capabilities: {
      ...levelCaps,
      // Blocking every site not excepted is the user's choice (`*.*`, or the
      // default action set to block), never something a lockdown level turns
      // on by itself. The level decides how hard the block is held.
      websiteAllowlist: levelCaps.websiteAllowlist && blocksEverySite(policy.websites),
    },
    websites: CompiledWebsitePolicy.compile(policy.websites),
    apps: CompiledAppPolicy.compile(policy.apps),
    blockYouTubeOutright,
    blockWebsitesOutright,
  };
}

/** True when the policy blocks every site that is not an exception. */
export function blocksEverySite(websites: WebsitePolicy): boolean {
  return (
    websites.defaultAction === 'block' ||
    websites.urlRules.some(
      (r) => r.action === 'deny' && (r.pattern === '*.*' || r.pattern === '*'),
    )
  );
}

/**
 * A website policy that matches nothing and blocks nothing.
 *
 * Exported so the extension bridge can serve the same shape `reliefPlanFor`
 * builds internally — see `daemon.ts`'s `website` callback — without either
 * side having to agree on it by coincidence.
 */
export const OPEN_WEBSITE_POLICY: WebsitePolicy = Object.freeze({
  allow: [],
  deny: [],
  allowCategories: [],
  denyCategories: [],
  allowDependencies: true,
  allowLoopback: true,
  allowPrivateNetwork: true,
  defaultAction: 'allow',
  urlRules: [],
});

const OPEN_APP_POLICY: AppPolicy = Object.freeze({
  allow: [],
  deny: [],
  defaultAction: 'allow',
  terminateOnLaunch: false,
  allowedBrowsers: [],
  blockAction: 'force-close',
  windowTitles: [],
});

/**
 * The plan enforced while a `'full'`-relief break is running (parity plan
 * phase 12).
 *
 * Built from the plan already in force rather than from the policy alone,
 * because relief is a temporary substitution for the current plan and not a
 * different session: when the break ends, `SessionEngine` re-applies the very
 * `EnforcementPlan` this was derived from, picking up whatever it had most
 * recently learned about the YouTube and website filters while the break ran.
 *
 * It opens exactly the capabilities a break is about — the website allowlist,
 * application termination, the firewall's deny-by-default, DNS pinning, VPN
 * resistance — and leaves every anti-tampering capability (Task Manager, the
 * installer and uninstaller kill lists, time and account settings, the
 * refusal to pause, the frozen policy itself) exactly where the real plan had
 * it. A relieving break lifts distraction-blocking; it is not a window to
 * disable the session's own defences, and nothing about choosing relief in a
 * policy asks for that. See `shared/src/types/breaks.ts`.
 *
 * `policy.websites` and `policy.apps` are replaced too, not only
 * `capabilities` and the compiled forms — `enforce/hosts.ts`'s
 * `blockedHostsFor` reads the raw policy fields directly rather than the
 * compiled ones, and would otherwise keep sinking the real policy's denies
 * during a break meant to lift them.
 */
export function reliefPlanFor(plan: EnforcementPlan): EnforcementPlan {
  const capabilities: LockdownCapabilities = {
    ...plan.capabilities,
    websiteAllowlist: false,
    appTermination: false,
    firewallRules: false,
    dnsLock: false,
    vpnResistance: false,
  };
  return {
    ...plan,
    policy: { ...plan.policy, websites: OPEN_WEBSITE_POLICY, apps: OPEN_APP_POLICY },
    capabilities,
    websites: CompiledWebsitePolicy.compile(OPEN_WEBSITE_POLICY),
    apps: CompiledAppPolicy.compile(OPEN_APP_POLICY),
    // Nothing to sink outright either: both flags exist to force a host into
    // the hosts-file block regardless of the (now wide open) allowlist, and a
    // relieving break has decided the opposite on purpose.
    blockYouTubeOutright: false,
    blockWebsitesOutright: false,
  };
}

export interface EnforcementHealth {
  readonly healthy: boolean;
  /** What is wrong, in words a user can act on. Null when healthy. */
  readonly detail: string | null;
}

export const HEALTHY: EnforcementHealth = Object.freeze({ healthy: true, detail: null });

export interface Enforcer {
  /** Shown in logs and in the UI's protection panel. */
  readonly name: string;

  /**
   * Puts the plan into force.
   *
   * Must be idempotent: it is called again after a crash, after a watchdog
   * restart, and whenever a health check finds the machine has drifted.
   */
  apply(plan: EnforcementPlan): Promise<void>;

  /** Checks the machine still matches the plan. Cheap enough to run every 10s. */
  verify(plan: EnforcementPlan): Promise<EnforcementHealth>;

  /**
   * Puts everything back.
   *
   * Must succeed even if `apply` failed halfway, and must be safe to call when
   * nothing was applied — design rule R2 depends on it.
   */
  restore(): Promise<void>;
}

/** Does nothing, successfully. The enforcer used in development and on Linux. */
export class NoopEnforcer implements Enforcer {
  readonly name = 'noop';

  async apply(): Promise<void> {
    /* nothing to do */
  }
  // eslint-disable-next-line @typescript-eslint/require-await
  async verify(): Promise<EnforcementHealth> {
    return HEALTHY;
  }

  async restore(): Promise<void> {
    /* nothing to undo */
  }
}

/**
 * Runs several enforcers as one.
 *
 * `apply` is all-or-nothing from the caller's point of view: if any member
 * throws, everything already applied is rolled back before the error is
 * re-raised, so a half-enforced machine is never left behind. `restore` runs
 * every member even if one fails, because a single stubborn adapter must not
 * strand the rest of the user's settings.
 */
export class CompositeEnforcer implements Enforcer {
  readonly name: string;
  readonly #members: readonly Enforcer[];

  constructor(members: readonly Enforcer[]) {
    this.#members = members;
    this.name = members.map((m) => m.name).join('+') || 'empty';
  }

  async apply(plan: EnforcementPlan): Promise<void> {
    const applied: Enforcer[] = [];
    try {
      for (const m of this.#members) {
        await m.apply(plan);
        applied.push(m);
      }
    } catch (err) {
      for (const m of applied.reverse()) {
        try {
          await m.restore();
        } catch {
          /* best effort — the original failure is what matters */
        }
      }
      throw err;
    }
  }

  async verify(plan: EnforcementPlan): Promise<EnforcementHealth> {
    const problems: string[] = [];
    for (const m of this.#members) {
      try {
        const health = await m.verify(plan);
        if (!health.healthy)
          problems.push(`${m.name}: ${health.detail ?? 'not in force'}`);
      } catch (err) {
        problems.push(
          `${m.name}: ${err instanceof Error ? err.message : 'check failed'}`,
        );
      }
    }
    return problems.length === 0
      ? HEALTHY
      : { healthy: false, detail: problems.join('; ') };
  }

  async restore(): Promise<void> {
    const failures: string[] = [];
    for (const m of [...this.#members].reverse()) {
      try {
        await m.restore();
      } catch (err) {
        failures.push(
          `${m.name}: ${err instanceof Error ? err.message : 'restore failed'}`,
        );
      }
    }
    if (failures.length > 0) {
      throw new Error(`Some settings could not be restored — ${failures.join('; ')}`);
    }
  }
}

/**
 * Records what it was asked to do instead of doing it.
 *
 * The test double for the engine: it lets a test assert that enforcement was
 * applied before the session was declared locked, and restored before it was
 * declared over, without touching the machine.
 */
export class RecordingEnforcer implements Enforcer {
  readonly name = 'recording';
  readonly calls: string[] = [];
  applied = false;
  /** Set to make the next apply throw, standing in for a hostile machine. */
  failNextApply: string | null = null;
  /** Set to make verify report the machine has drifted. */
  unhealthy: string | null = null;
  failRestore = false;
  /**
   * The plan the most recent `apply` call was given, success or failure —
   * `sessionId` alone does not distinguish a real plan from the relief plan
   * derived from it (parity plan phase 12), since `reliefPlanFor` deliberately
   * keeps it. Tests that need to tell the two apart read `capabilities` or
   * `policy.websites` off this instead of parsing `calls`.
   */
  lastPlan: EnforcementPlan | null = null;

  // eslint-disable-next-line @typescript-eslint/require-await
  async apply(plan: EnforcementPlan): Promise<void> {
    this.calls.push(`apply:${plan.sessionId}`);
    this.lastPlan = plan;
    if (this.failNextApply !== null) {
      const reason = this.failNextApply;
      this.failNextApply = null;
      throw new Error(reason);
    }
    this.applied = true;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async verify(): Promise<EnforcementHealth> {
    this.calls.push('verify');
    return this.unhealthy === null ? HEALTHY : { healthy: false, detail: this.unhealthy };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async restore(): Promise<void> {
    this.calls.push('restore');
    if (this.failRestore) throw new Error('restore failed');
    this.applied = false;
  }
}
