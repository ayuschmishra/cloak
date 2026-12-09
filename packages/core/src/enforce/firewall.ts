import type {
  EnforcementPlan,
  Enforcer,
  EnforcementHealth,
} from '../service/enforcer.js';
import { HEALTHY } from '../service/enforcer.js';
import { mustSucceed, type CommandRunner, type CommandResult } from './ports.js';
import { type EnforcementJournal } from './journal.js';
import {
  VPN_EXECUTABLES,
  VPN_PORTS,
  DOH_RESOLVERS,
  KNOWN_BROWSERS,
} from './blocklist.js';
import { ExecutableResolver, type ResolvedExecutables } from './resolve-exe.js';

/**
 * Network containment, by program.
 *
 * What this layer does is decide **which applications may reach the network at
 * all**. On Windows that means setting each profile's outbound default to block
 * and then allowing back the executables the policy permits.
 *
 * What it does **not** do is filter destinations. A Windows firewall rule keyed
 * on a program says nothing about where that program may connect, so a browser
 * this layer allows through can reach every site on the internet. This file used
 * to open with "the layer that makes an allowlist mean something", and that was
 * false: it stops the *other* applications — a game, a chat client, an updater —
 * and it stops an application launching a second browser to get around the
 * extension. Domain-level and URL-level filtering live in the hosts layer and
 * the extension respectively. See `docs/ENFORCEMENT.md`.
 *
 * Throwing that switch is heavy, so:
 *
 *  - **The prior defaults are journalled before they are changed**, per profile.
 *    Windows will tell you the current default; it will not tell you yesterday's.
 *    If Cloak dies between setting block-outbound and recording that it did, the
 *    user is left with a machine that cannot reach the internet and nothing that
 *    knows why. The undo record goes to disk first, every time.
 *
 *  - **Every rule carries `-Group Cloak`**, so cleanup is one command that cannot
 *    miss a rule, and a human following `docs/RECOVERY.md` can undo everything
 *    Cloak did with `Remove-NetFirewallRule -Group Cloak`.
 *
 *  - **The local network and Cloak's own processes are allowed first.** A
 *    default-deny that cuts the service off from the machine around it would take
 *    the way out with it — the interface could not reach the service to start the
 *    48-hour reset, and R1 outranks the policy's strictness. Loopback needs no
 *    rule at all; see `rulesFor` for why Windows refuses to accept one.
 *
 * ## Why PowerShell and not netsh
 *
 * This adapter was written against `netsh advfirewall` first, and the first real
 * Windows run rejected every rule: **`netsh ... add rule` has no `group`
 * parameter**. `group=` is a *selector* for `show`, `delete` and `set`, and there
 * is no netsh syntax that assigns one. So the whole cleanup design — one command
 * that removes everything Cloak added, however many rules that turned out to be —
 * was resting on something netsh cannot do, and no amount of asserting the
 * command lines against a fake would have revealed it, because the fake does not
 * know netsh's grammar. Only the machine does.
 *
 * `New-NetFirewallRule` supports groups properly, and `Remove-NetFirewallRule
 * -Group Cloak` is the complete, single-command cleanup R2 depends on.
 */

export const FIREWALL_ADAPTER = 'firewall';
export const GROUP = 'Cloak';

/** What a query of the Cloak rule group established — including "nothing". */
export type GroupState = 'empty' | 'has-rules' | 'unknown';

export interface FirewallRule {
  readonly name: string;
  readonly direction: 'Outbound' | 'Inbound';
  readonly action: 'Allow' | 'Block';
  readonly program?: string | undefined;
  readonly remoteAddress?: readonly string[] | undefined;
  readonly protocol?: 'TCP' | 'UDP' | undefined;
  readonly remotePort?: readonly (string | number)[] | undefined;
}

export interface FirewallEnforcerOptions {
  readonly runner: CommandRunner;
  readonly journal: EnforcementJournal;
  /** Executables that must keep network access whatever the policy says. */
  readonly ownExecutables?: readonly string[] | undefined;
}

export class FirewallEnforcer implements Enforcer {
  readonly name = FIREWALL_ADAPTER;
  readonly #runner: CommandRunner;
  readonly #journal: EnforcementJournal;
  readonly #own: readonly string[];
  readonly #resolver: ExecutableResolver;
  /** Allowed applications whose path could not be found — they will have no network. */
  #unresolved: readonly string[] = [];

  constructor(options: FirewallEnforcerOptions) {
    this.#runner = options.runner;
    this.#journal = options.journal;
    this.#own = options.ownExecutables ?? [
      'cloak-core.exe',
      'cloak-watchdog.exe',
      'cloak.exe',
    ];
    this.#resolver = new ExecutableResolver(options.runner);
  }

  /** Installed browsers allowed out so the policy's own websites are reachable. */
  #browsers: readonly string[] = [];
  /**
   * Set when Cloak declined to switch the firewall to deny-by-default.
   *
   * Null means it did switch, or the level never asked it to.
   */
  #outboundBlockSkipped: string | null = null;

  /**
   * Allowed applications no path could be found for.
   *
   * Not the same as "not installed", and worth keeping the distinction: an
   * application can be present and simply not registered anywhere Cloak looks.
   * Either way it gets no allow rule, so under default-deny it would have no
   * network — which is what makes this worth surfacing next to the policy entry,
   * along with the remedy, which is to give a full path instead of a name.
   */
  get unresolvedAllowed(): readonly string[] {
    return this.#unresolved;
  }

  /**
   * The browsers found on this machine and allowed out.
   *
   * Surfaced so the protection panel can say which browser the session will
   * actually let through — the answer people need when a page will not load.
   */
  get allowedBrowsers(): readonly string[] {
    return this.#browsers;
  }

  async apply(plan: EnforcementPlan): Promise<void> {
    if (!plan.capabilities.firewallRules) {
      // Not just "nothing to do": a relieving break (parity plan phase 12)
      // re-applies with this capability off after a plan that had it on, and
      // that transition must actually undo the group and the profile
      // defaults — not merely skip adding to them. `#undoIfApplied` is a
      // no-op when nothing was ever journalled, which is what makes this safe
      // to reach on every ordinary Light-lockdown session too.
      await this.#undoIfApplied();
      return;
    }

    // A re-apply (drift, a re-plan, a watchdog restart) must keep the profile
    // defaults from before Cloak, not re-read the ones Cloak itself set: the
    // restore would otherwise "put back" default-deny and leave the machine
    // offline after the session ends.
    const outstanding = this.#journal.outstandingFor(FIREWALL_ADAPTER);
    const priorProfiles =
      outstanding !== null && outstanding.data['priorProfiles'] !== undefined
        ? outstanding.data['priorProfiles']
        : await this.#readProfiles();

    this.#journal.begin({
      adapter: FIREWALL_ADAPTER,
      sessionId: plan.sessionId,
      data: {
        group: GROUP,
        priorProfiles,
        defaultDeny: plan.capabilities.websiteAllowlist,
      },
    });

    // Idempotent: apply runs again after a watchdog restart and after any health
    // check that finds drift, so it starts from a known-empty group rather than
    // stacking a second copy of every rule.
    await this.#removeGroup();

    const resolved = await this.#resolveNeeded(plan);
    // Browsers that are simply not installed are expected and uninteresting; the
    // list is for entries the *user* put in their policy and Cloak could not find.
    // Only entries the *user* put in their own allowlist. A browser from the
    // catalogue that is not installed is expected, and a deny rule that resolved
    // to nothing is the process sweeper's business — reporting either here would
    // bury the one case that matters under phantom problems on every machine.
    const named = new Set(plan.policy.apps.allow.map((a) => a.toLowerCase()));
    this.#unresolved = plan.capabilities.websiteAllowlist
      ? resolved.unresolved.filter((n) => named.has(n.toLowerCase()))
      : [];

    this.#browsers = KNOWN_BROWSERS.filter((b) => resolved.paths.has(b.toLowerCase()));

    const rules = rulesFor(plan, this.#own, resolved.paths);
    if (rules.length > 0) {
      // One PowerShell invocation for every rule. Starting PowerShell costs about
      // half a second, so a process per rule would add fifteen seconds to the
      // start of every session for no benefit. `$ErrorActionPreference = 'Stop'`
      // means the first failure aborts and names itself.
      mustSucceed(
        await this.#powershell(rules.map(toPowerShell).join('\n')),
        'add the Cloak firewall rules',
      );
    }

    this.#outboundBlockSkipped = null;
    if (plan.capabilities.websiteAllowlist) {
      /*
       * The one thing Cloak must never do: leave a machine with no internet.
       *
       * Deny-by-default only makes sense next to allow rules. Setting it with no
       * outbound Allow rule written means nothing on the machine can reach the
       * network — not a browser, not Windows Update, not the thing you would use
       * to look up how to undo it. That is not strict enforcement, it is a
       * bricked machine, and it is reachable: `rulesFor` writes a browser rule
       * for every browser it can find a path for, so a machine where it finds
       * none produces exactly zero.
       *
       * Design rule R4 is explicit that Cloak fails **closed for distraction and
       * open for the OS**. Blocking everything is failing closed for the OS, so
       * the block is skipped and the session says so. The hosts file still sinks
       * the distraction domains, which is the part that was doing the work
       * anyway — the outbound default is there to stop *other* applications
       * routing around it, and a machine with no allowed applications has
       * nothing to route around it with.
       */
      const ownPrograms = new Set(
        this.#own.map((exe) => `%ProgramFiles%\\Cloak\\${exe}`.toLowerCase()),
      );
      // Not "any allow rule": Cloak writes outbound allows for its own service,
      // its watchdog and the local subnet unconditionally, and those let the user
      // browse nothing. The question is whether anything the *user* could open a
      // web page with got through, which means a rule naming a program that is
      // not one of Cloak's own.
      const canReachTheNetwork = rules.some(
        (r) =>
          r.direction === 'Outbound' &&
          r.action === 'Allow' &&
          r.program !== undefined &&
          !ownPrograms.has(r.program.toLowerCase()),
      );
      if (!canReachTheNetwork) {
        this.#outboundBlockSkipped =
          'Cloak did not block outbound traffic by default, because it could not ' +
          'find a single application on this machine to allow through — doing it ' +
          'anyway would have left you with no internet at all. Websites are still ' +
          'blocked by the hosts file.';
        return;
      }
      mustSucceed(
        await this.#powershell(
          `Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Block`,
        ),
        'block outbound traffic by default',
      );
    }
  }

  /** Why the outbound default was left alone, if it was. */
  get outboundBlockSkipped(): string | null {
    return this.#outboundBlockSkipped;
  }

  async verify(plan: EnforcementPlan): Promise<EnforcementHealth> {
    if (!plan.capabilities.firewallRules) return HEALTHY;

    const state = await this.groupState();
    if (state !== 'has-rules') {
      // `unknown` lands here too, deliberately: not being able to check is not
      // evidence of health. R4 — fail closed.
      return {
        healthy: false,
        detail:
          state === 'empty'
            ? 'The Cloak firewall rules are gone.'
            : 'The firewall could not be queried, so protection cannot be confirmed.',
      };
    }

    if (plan.capabilities.websiteAllowlist) {
      // Reported as degraded, not as drift. Nothing has come undone — Cloak chose
      // not to do it, and the user needs to know that the level they picked is
      // not fully in force rather than be told the firewall broke.
      if (this.#outboundBlockSkipped !== null) {
        return { healthy: false, detail: this.#outboundBlockSkipped };
      }
      const profiles = await this.#readProfiles();
      const open = Object.entries(profiles).filter(([, v]) => !/block/i.test(v.outbound));
      if (open.length > 0) {
        return {
          healthy: false,
          detail: `Outbound traffic is no longer blocked by default on: ${open
            .map(([name]) => name)
            .join(', ')}.`,
        };
      }
      // An allowed application that is not installed is deliberately NOT a health
      // failure. Health means "is enforcement intact"; an entry for software the
      // user does not have is not drift, it is an allowlist doing its job. The
      // shipped Study profile permits Chrome, Edge and Firefox precisely because
      // Cloak cannot know which browser someone uses — and reporting the two they
      // do not have as a fault would mark every machine unhealthy for ever.
      //
      // `unresolvedAllowed` is still available for the policy editor to show
      // beside the entry, which is where "Firefox isn't installed, so this line
      // does nothing" is useful information rather than an alarm.
    }
    return HEALTHY;
  }

  async restore(): Promise<void> {
    await this.#undoIfApplied();
  }

  /**
   * Removes the Cloak group unconditionally — a previous run may have left
   * rules behind and this is what the uninstaller calls too — and puts each
   * profile's defaults back if a record says this adapter is the one that
   * changed them.
   *
   * Shared by `restore()` (session end) and `apply()`'s capability-off branch
   * (a relief transition mid-session). `journal.outstandingFor` returning
   * null in the second case just means there was nothing to put back — the
   * group removal above still runs, the same as it always has. See its own
   * doc comment on why a `begin` after a `complete` reopens, which is what
   * lets the same journal entry close and reopen across an
   * apply → relief → re-apply cycle without any special casing here.
   */
  async #undoIfApplied(): Promise<void> {
    const record = this.#journal.outstandingFor(FIREWALL_ADAPTER);
    await this.#removeGroup();

    // Put each profile's defaults back to whatever they were, not to a value we
    // assume. A machine already blocking outbound before Cloak ran must stay that
    // way; one that was not must not be left locked down.
    const prior = readPriorProfiles(record?.data['priorProfiles']);
    const commands = Object.entries(prior).map(
      ([name, actions]) =>
        `Set-NetFirewallProfile -Profile ${name} -DefaultInboundAction ${actions.inbound} ` +
        `-DefaultOutboundAction ${actions.outbound}`,
    );
    if (commands.length > 0) await this.#powershell(commands.join('\n'));

    this.#journal.complete(FIREWALL_ADAPTER);
  }

  /**
   * What the Cloak rule group actually contains.
   *
   * Three answers, not two. An earlier version treated any failure as "empty",
   * which meant a firewall that could not be asked at all reported the group as
   * clean. A false all-clear on the check that exists to prove R2 is worse than
   * no check: "I could not look" must never render as "there is nothing there".
   */
  async groupState(): Promise<GroupState> {
    return readGroupState(
      await this.#powershell(
        `$r = @(Get-NetFirewallRule -Group '${GROUP}' -ErrorAction SilentlyContinue); ` +
          `Write-Output "CLOAK_RULE_COUNT=$($r.Count)"`,
      ),
    );
  }

  /** True only when the group was successfully read and found empty. */
  async groupIsEmpty(): Promise<boolean> {
    return (await this.groupState()) === 'empty';
  }

  /** Every executable that needs a path before a rule can be written for it. */
  async #resolveNeeded(plan: EnforcementPlan): Promise<ResolvedExecutables> {
    const names = [...plan.policy.apps.deny];
    if (plan.capabilities.websiteAllowlist) {
      names.push(...plan.policy.apps.allow, ...KNOWN_BROWSERS);
    }
    if (plan.capabilities.vpnResistance) names.push(...VPN_EXECUTABLES);
    return this.#resolver.resolveAll(names);
  }

  async #removeGroup(): Promise<void> {
    // SilentlyContinue: removing a group that is not there is the normal case on
    // a first apply and on a second restore, and must not be an error.
    await this.#powershell(
      `Remove-NetFirewallRule -Group '${GROUP}' -ErrorAction SilentlyContinue`,
    );
  }

  async #readProfiles(): Promise<Record<string, ProfileActions>> {
    const result = await this.#powershell(
      `Get-NetFirewallProfile -Profile Domain,Private,Public | ` +
        `ForEach-Object { Write-Output "$($_.Name)=$($_.DefaultInboundAction),$($_.DefaultOutboundAction)" }`,
    );
    return parseFirewallProfiles(result.stdout);
  }

  #powershell(script: string): Promise<CommandResult> {
    return this.#runner.run('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      `$ErrorActionPreference = 'Stop'\n${script}`,
    ]);
  }
}

// ── pure rule construction, so the golden snapshots stay meaningful ─────────

/**
 * The exact rules for a plan.
 *
 * Pure, and exported, because this is what the golden snapshots compare. A change
 * to what Cloak does to someone's firewall should be visible as a diff in a test
 * file, reviewed deliberately — not discovered on a machine.
 */
export function rulesFor(
  plan: EnforcementPlan,
  ownExecutables: readonly string[],
  resolved: ReadonlyMap<string, string> = new Map(),
): FirewallRule[] {
  const out: FirewallRule[] = [];
  /** A rule is written only when the path is known — see resolve-exe.ts. */
  const pathOf = (exe: string): string | null => resolved.get(exe.toLowerCase()) ?? null;
  const add = (rule: FirewallRule): void => {
    out.push(rule);
  };

  // First, and unconditionally: the things that must keep working. A reader
  // scanning this file should see the safety rules before the restrictive ones.
  //
  // There is deliberately no loopback rule. Windows rejects one outright —
  // `New-NetFirewallRule` answers "an unspecified, multicast, broadcast, or
  // loopback IPv6 address was specified" for `::1` — and the reason it rejects it
  // is that the rule would mean nothing: Windows Filtering Platform exempts
  // loopback traffic from firewall rules entirely, so 127.0.0.1 and ::1 cannot be
  // blocked and do not need allowing. Cloak's own IPC is a named pipe rather than
  // a socket, so it never touches the firewall either way. The rule was written
  // to protect the way out; it protected nothing, and Windows said so.
  add({
    name: 'Cloak local network',
    direction: 'Outbound',
    action: 'Allow',
    remoteAddress: ['LocalSubnet'],
  });
  for (const exe of ownExecutables) {
    add({
      name: `Cloak service ${exe}`,
      direction: 'Outbound',
      action: 'Allow',
      program: `%ProgramFiles%\\Cloak\\${exe}`,
    });
  }

  // DNS-over-HTTPS endpoints. Blocked whenever the DNS lock is on, because the
  // hosts layer is bypassed entirely by a browser resolving over HTTPS.
  if (plan.capabilities.dnsLock) {
    add({
      name: 'Cloak doh resolvers',
      direction: 'Outbound',
      action: 'Block',
      remoteAddress: DOH_RESOLVERS,
      protocol: 'TCP',
      remotePort: [443, 853],
    });
    add({
      name: 'Cloak external dns',
      direction: 'Outbound',
      action: 'Block',
      protocol: 'UDP',
      remotePort: [53],
    });
  }

  // Applications the policy denies outright. Only where a path is known — the
  // process sweeper blocks by name and covers the rest.
  for (const exe of plan.policy.apps.deny) {
    const program = pathOf(exe);
    if (program !== null) {
      add({
        name: `Cloak blocked app ${exe}`,
        direction: 'Outbound',
        action: 'Block',
        program,
      });
    }
  }

  if (plan.capabilities.vpnResistance) {
    for (const exe of VPN_EXECUTABLES) {
      const program = pathOf(exe);
      if (program !== null) {
        add({
          name: `Cloak vpn ${exe}`,
          direction: 'Outbound',
          action: 'Block',
          program,
        });
      }
    }
    // Ports work without any path at all, which is why they carry the weight of
    // the VPN block rather than the executable rules above.
    add({
      name: 'Cloak vpn ports udp',
      direction: 'Outbound',
      action: 'Block',
      protocol: 'UDP',
      remotePort: VPN_PORTS,
    });
    add({
      name: 'Cloak vpn ports tcp',
      direction: 'Outbound',
      action: 'Block',
      protocol: 'TCP',
      remotePort: VPN_PORTS,
    });
  }

  // Under an allowlist the profile default becomes block-outbound, so every
  // permitted application needs an explicit way back out.
  if (plan.capabilities.websiteAllowlist) {
    const written = new Set<string>();
    for (const exe of plan.policy.apps.allow) {
      const program = pathOf(exe);
      if (program !== null) {
        written.add(program.toLowerCase());
        add({
          name: `Cloak allowed app ${exe}`,
          direction: 'Outbound',
          action: 'Allow',
          program,
        });
      }
    }

    // Every browser actually on this machine, whether or not the profile happened
    // to name it. A policy that permits a set of study websites and then blocks
    // the only browser installed is not a strict policy, it is a broken one — and
    // which browser someone uses changes nothing about what gets blocked, because
    // the hosts file, the DNS pin and the firewall all apply machine-wide.
    for (const exe of KNOWN_BROWSERS) {
      const program = pathOf(exe);
      if (program === null || written.has(program.toLowerCase())) continue;
      written.add(program.toLowerCase());
      add({
        name: `Cloak browser ${exe}`,
        direction: 'Outbound',
        action: 'Allow',
        program,
      });
    }
  }

  return out;
}

/** One rule as the PowerShell that creates it. */
export function toPowerShell(rule: FirewallRule): string {
  const parts = [
    'New-NetFirewallRule',
    `-DisplayName ${quote(rule.name)}`,
    `-Group ${quote(GROUP)}`,
    `-Direction ${rule.direction}`,
    `-Action ${rule.action}`,
    '-Profile Any',
    '-Enabled True',
  ];
  if (rule.program !== undefined) parts.push(`-Program ${quote(rule.program)}`);
  if (rule.remoteAddress !== undefined) {
    parts.push(`-RemoteAddress ${rule.remoteAddress.map(quote).join(',')}`);
  }
  if (rule.protocol !== undefined) parts.push(`-Protocol ${rule.protocol}`);
  if (rule.remotePort !== undefined) {
    parts.push(`-RemotePort ${rule.remotePort.map((p) => quote(String(p))).join(',')}`);
  }
  // The rule object PowerShell echoes is noise; the exit code is the answer.
  return `${parts.join(' ')} | Out-Null`;
}

/**
 * Single-quotes a value for PowerShell.
 *
 * Doubling the quote is PowerShell's own escape, and single-quoted strings do no
 * interpolation at all — which matters because these values include file paths
 * and rule names built from a user's own allowlist.
 */
function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export interface ProfileActions {
  readonly inbound: string;
  readonly outbound: string;
}

/** Reads the `Name=Inbound,Outbound` lines the profile query prints. */
export function parseFirewallProfiles(stdout: string): Record<string, ProfileActions> {
  const out: Record<string, ProfileActions> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^(\w+)=(\w+),(\w+)\s*$/.exec(line.trim());
    if (match?.[1] === undefined) continue;
    out[match[1]] = { inbound: match[2] ?? '', outbound: match[3] ?? '' };
  }
  return out;
}

/**
 * Reads the rule-group count.
 *
 * The marker line exists so an empty group and an unreadable one are
 * distinguishable: PowerShell prints nothing for a count of zero unless asked,
 * and "no output" is exactly what a failed command produces too.
 */
export function readGroupState(result: CommandResult): GroupState {
  const match = /CLOAK_RULE_COUNT=(\d+)/.exec(result.stdout);
  if (match?.[1] === undefined) return 'unknown';
  return Number(match[1]) > 0 ? 'has-rules' : 'empty';
}

function readPriorProfiles(raw: unknown): Record<string, ProfileActions> {
  if (raw === null || typeof raw !== 'object') return {};
  const out: Record<string, ProfileActions> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || typeof value !== 'object') continue;
    const v = value as Partial<ProfileActions>;
    if (typeof v.inbound === 'string' && typeof v.outbound === 'string') {
      out[name] = { inbound: v.inbound, outbound: v.outbound };
    }
  }
  return out;
}
