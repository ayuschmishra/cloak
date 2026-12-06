import { isProtectedProcess } from '@cloak/shared';
import type { HardeningUnprotect } from '@cloak/shared';
import {
  VPN_EXECUTABLES,
  CLOAK_INSTALLER_EXECUTABLES,
  CLOAK_UNINSTALLER_EXECUTABLES,
  ACCOUNT_SETTINGS_KILL_LIST,
} from './blocklist.js';
import type {
  EnforcementPlan,
  Enforcer,
  EnforcementHealth,
} from '../service/enforcer.js';
import { HEALTHY } from '../service/enforcer.js';
import type { CommandRunner } from './ports.js';

/**
 * Closes applications the policy does not allow.
 *
 * The only adapter that changes nothing persistent — it acts on what is running
 * right now — so it has no journal entry and its restore is simply to stop
 * polling. The care here is all in *what it will not do*.
 *
 * The protected-process list is checked immediately before the terminate call,
 * not when the policy is compiled. That placement is the point: a policy is
 * validated once, but this decision is made hundreds of times a session against a
 * list of process names that arrived from a running machine. Putting the check
 * anywhere earlier would mean trusting that every path into here had already
 * filtered — and a focus tool that ends `lsass.exe` does not inconvenience
 * someone, it takes their machine down.
 *
 * Closing is asked for before it is forced. A `taskkill` without `/F` sends the
 * window a close request, which lets an editor prompt about unsaved work; the
 * forced kill follows only if the process ignores it. Losing an afternoon's
 * writing to a focus app would be a bitter way to learn it was running.
 */

export const PROCESS_ADAPTER = 'process';

export interface RunningProcess {
  readonly name: string;
  readonly pid: number;
}

export interface ProcessEnforcerOptions {
  readonly runner: CommandRunner;
  /** How long a process gets to close itself before it is terminated. */
  readonly graceMs?: number | undefined;
  readonly onBlocked?: ((process: RunningProcess) => void) | undefined;
}

export class ProcessEnforcer implements Enforcer {
  readonly name = PROCESS_ADAPTER;
  readonly #runner: CommandRunner;
  readonly #graceMs: number;
  readonly #onBlocked: (process: RunningProcess) => void;
  /** PIDs already asked to close, and when. */
  readonly #asked = new Map<number, number>();
  #plan: EnforcementPlan | null = null;

  constructor(options: ProcessEnforcerOptions) {
    this.#runner = options.runner;
    this.#graceMs = options.graceMs ?? 5_000;
    this.#onBlocked = options.onBlocked ?? ((): void => undefined);
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async apply(plan: EnforcementPlan): Promise<void> {
    // Not just `appTermination`: `sweep` below also closes VPN clients and the
    // Cloak installer/uninstaller/account-settings dialogs, each gated on its
    // own capability. Every lockdown level ships these five in lockstep
    // (LIGHT: all off; STRICT/MAXIMUM: all on), so gating on `appTermination`
    // alone was never wrong until a relieving break (parity plan phase 12)
    // became the first plan to turn `appTermination` off while asking
    // `blockInstaller`/`blockUninstaller`/etc. to stay on — a break lifting
    // distraction-blocking must not also stop closing the running
    // uninstaller, which is a much larger weakening than anything relief was
    // meant to permit. See `reliefPlanFor` in `service/enforcer.ts`.
    const active =
      plan.capabilities.appTermination ||
      plan.capabilities.vpnResistance ||
      plan.capabilities.blockInstaller ||
      plan.capabilities.blockUninstaller ||
      plan.capabilities.blockAccountSettings;
    this.#plan = active ? plan : null;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async verify(): Promise<EnforcementHealth> {
    // Nothing to drift: there is no persistent state to check.
    return HEALTHY;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async restore(): Promise<void> {
    this.#plan = null;
    this.#asked.clear();
  }

  /**
   * One pass over the process list. Call on a timer — every two seconds.
   *
   * Returns what it acted on, so the caller can record blocked attempts without
   * this adapter needing to know what a session journal is.
   */
  async sweep(nowMs: number): Promise<readonly RunningProcess[]> {
    const plan = this.#plan;
    if (plan === null) return [];

    const running = await this.#list();
    const acted: RunningProcess[] = [];
    const unprotect: HardeningUnprotect = {
      blockTaskManager: plan.capabilities.blockTaskManager,
      blockTimeSettings: plan.capabilities.blockTimeSettings,
      blockAccountSettings: plan.capabilities.blockAccountSettings,
    };

    for (const process of running) {
      if (isProtectedProcess(process.name, unprotect)) continue;

      // VPN and proxy clients are blocked here rather than at the firewall,
      // because this is the layer that can match by name. `program=` in a
      // firewall rule takes a path, so a rule naming `wireguard.exe` matches
      // nothing wherever the user installed it — see resolve-exe.ts.
      const isVpn =
        plan.capabilities.vpnResistance &&
        VPN_EXECUTABLES.includes(process.name.toLowerCase());

      // Same reasoning as VPN clients: closed by name, unconditionally, the
      // moment the matching capability is on — not gated on the user's own
      // policy, which would never think to mention an installer at all.
      const isCloakInstaller =
        plan.capabilities.blockInstaller &&
        CLOAK_INSTALLER_EXECUTABLES.includes(process.name.toLowerCase());
      const isCloakUninstaller =
        plan.capabilities.blockUninstaller &&
        CLOAK_UNINSTALLER_EXECUTABLES.includes(process.name.toLowerCase());
      const isAccountSettingsDialog =
        plan.capabilities.blockAccountSettings &&
        ACCOUNT_SETTINGS_KILL_LIST.includes(process.name.toLowerCase());

      // The app the user's own policy blocks, closed here — unless the profile
      // asks for `'minimize'`, in which case `WindowGuard` minimises its window
      // instead and this adapter leaves it running. The four kill lists above
      // are anti-tamper, not distraction-blocking, so they are always
      // force-closed regardless of that choice.
      //
      // Gated on `appTermination` explicitly, since `this.#plan` can be non-null
      // with `appTermination` off (a relieving break that keeps the other four
      // capabilities on).
      const policyBlocked =
        plan.capabilities.appTermination &&
        plan.policy.apps.blockAction !== 'minimize' &&
        plan.apps.decide(process.name, unprotect).verdict === 'block';

      if (
        !isVpn &&
        !isCloakInstaller &&
        !isCloakUninstaller &&
        !isAccountSettingsDialog &&
        !policyBlocked
      )
        continue;

      const askedAt = this.#asked.get(process.pid);
      if (askedAt === undefined) {
        this.#asked.set(process.pid, nowMs);
        await this.#runner.run('taskkill', ['/PID', String(process.pid)]);
        this.#onBlocked(process);
        acted.push(process);
        continue;
      }
      if (nowMs - askedAt >= this.#graceMs) {
        // It was asked politely and is still there.
        await this.#runner.run('taskkill', ['/PID', String(process.pid), '/F']);
        this.#asked.delete(process.pid);
        acted.push(process);
      }
    }

    // A pid that is gone should not be remembered: Windows reuses them, and a
    // stale entry would mean the next process to inherit that number skipped
    // straight to being force-killed.
    const live = new Set(running.map((p) => p.pid));
    for (const pid of [...this.#asked.keys()]) {
      if (!live.has(pid)) this.#asked.delete(pid);
    }
    return acted;
  }

  async #list(): Promise<readonly RunningProcess[]> {
    const result = await this.#runner.run('tasklist', ['/FO', 'CSV', '/NH']);
    return parseTasklist(result.stdout);
  }
}

/**
 * Parses `tasklist /FO CSV /NH`.
 *
 * CSV rather than the default table because process names contain spaces, and
 * splitting a table on whitespace turns "Microsoft Edge.exe" into two fields and
 * a wrong decision.
 */
export function parseTasklist(stdout: string): readonly RunningProcess[] {
  const out: RunningProcess[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const fields = trimmed.match(/"([^"]*)"/g);
    if (fields === null || fields.length < 2) continue;
    const name = fields[0]?.slice(1, -1) ?? '';
    const pid = Number.parseInt(fields[1]?.slice(1, -1) ?? '', 10);
    if (name === '' || !Number.isInteger(pid)) continue;
    out.push({ name, pid });
  }
  return out;
}
