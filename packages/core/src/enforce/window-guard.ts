import {
  CompiledTitleRules,
  isProtectedProcess,
  type HardeningUnprotect,
} from '@cloak/shared';
import {
  HEALTHY,
  type EnforcementHealth,
  type EnforcementPlan,
  type Enforcer,
} from '../service/enforcer.js';
import type { CommandResult, CommandRunner } from './ports.js';
import type { RunningProcess } from './process.js';

/**
 * Acting on individual windows (parity plan phase 15) — Cold Turkey's
 * "Minimize (if possible)" action and its "Add window title" block.
 *
 * `ProcessEnforcer` closes whole blocked *programs* by terminating the process.
 * Two things it cannot express need a window, not a process:
 *
 *   - **Minimise instead of close.** When a profile's block action is
 *     `'minimize'`, a blocked app's window is hidden rather than its process
 *     killed, so nothing unsaved is lost. `ProcessEnforcer` stops killing those
 *     apps (it still force-closes the anti-tamper kill lists), and this
 *     minimises them instead.
 *   - **Block one window by its title.** A title rule acts on the single window
 *     whose title matches — one game inside a launcher, one document — without
 *     closing the whole program that drew it. Closing here means a polite
 *     `WM_CLOSE` to that window alone, never `taskkill` of the process.
 *
 * Like `foreground.ts`, there is no cmdlet for this: enumerating windows with
 * their owning process and handle, and `ShowWindow`/`PostMessage`, are Win32
 * calls P/Invoked through an inline `Add-Type`. It runs on the same sweep timer
 * as `ProcessEnforcer`, and only while a plan actually needs it — a session
 * with no title rules and a `'force-close'` action never spawns a process here.
 *
 * Nothing protected is ever touched: the decision runs `isProtectedProcess`
 * against each window's owning program before any action, the same floor
 * `ProcessEnforcer` enforces immediately before a terminate.
 */

export const WINDOW_GUARD_ADAPTER = 'window-guard';

/** `ShowWindow` nCmdShow: minimise without activating. "If possible" — a hung window simply stays. */
const SW_MINIMIZE = 6;
/** `WM_CLOSE`: the same request the window's own close button sends. */
const WM_CLOSE = '0x0010';

export interface WindowInfo {
  readonly pid: number;
  /** Owning process image name, e.g. `chrome.exe`. */
  readonly name: string;
  /** `MainWindowHandle` as a decimal string — passed straight back to Win32. */
  readonly handle: string;
  readonly title: string;
}

export type WindowActionKind = 'minimize' | 'close';

export interface WindowAction {
  readonly handle: string;
  readonly pid: number;
  readonly name: string;
  readonly kind: WindowActionKind;
  /** Why it is being acted on, for the log and the blocked-attempt record. */
  readonly reason: 'window-title' | 'blocked-app';
}

function unprotectFrom(plan: EnforcementPlan): HardeningUnprotect {
  return {
    blockTaskManager: plan.capabilities.blockTaskManager,
    blockTimeSettings: plan.capabilities.blockTimeSettings,
    blockAccountSettings: plan.capabilities.blockAccountSettings,
  };
}

/**
 * Does this plan need the window guard running at all?
 *
 * Only when there is a usable window-title rule, or when blocked apps are to be
 * minimised rather than closed. Otherwise `ProcessEnforcer` does everything and
 * no window needs enumerating.
 */
export function windowGuardWanted(plan: EnforcementPlan): boolean {
  if (!plan.capabilities.appTermination) return false;
  const hasTitleRules =
    CompiledTitleRules.compile(plan.policy.apps.windowTitles).invalidPatterns.length <
    plan.policy.apps.windowTitles.length;
  return hasTitleRules || plan.policy.apps.blockAction === 'minimize';
}

/**
 * What to do with each window, given the plan. Pure, so the whole policy is
 * tested without a machine.
 *
 * A window is acted on when its title matches a rule, or when its owning
 * program is blocked by the app policy and the action is minimise. A protected
 * program's window is never acted on. A window matched both ways produces one
 * action: the title rule wins, since it names the window explicitly.
 */
export function decideWindowActions(
  windows: readonly WindowInfo[],
  plan: EnforcementPlan,
): readonly WindowAction[] {
  if (!plan.capabilities.appTermination) return [];
  const unprotect = unprotectFrom(plan);
  const titleRules = CompiledTitleRules.compile(plan.policy.apps.windowTitles);
  const minimiseBlockedApps = plan.policy.apps.blockAction === 'minimize';
  const kind: WindowActionKind = minimiseBlockedApps ? 'minimize' : 'close';

  const actions: WindowAction[] = [];
  for (const w of windows) {
    if (w.handle === '' || w.handle === '0') continue;
    if (isProtectedProcess(w.name, unprotect)) continue;

    if (titleRules.matches(w.title)) {
      actions.push({
        handle: w.handle,
        pid: w.pid,
        name: w.name,
        kind,
        reason: 'window-title',
      });
      continue;
    }
    if (minimiseBlockedApps && plan.apps.decide(w.name, unprotect).verdict === 'block') {
      actions.push({
        handle: w.handle,
        pid: w.pid,
        name: w.name,
        kind: 'minimize',
        reason: 'blocked-app',
      });
    }
  }
  return actions;
}

/** Lists visible top-level windows with their owning process and handle. */
export const WINDOW_LIST_SCRIPT = `
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
  Write-Output "$($_.Id)\`t$($_.ProcessName).exe\`t$([int64]$_.MainWindowHandle)\`t$($_.MainWindowTitle)"
}
`.trim();

/** `PID<TAB>name<TAB>handle<TAB>title` lines — title last, since it may contain tabs. */
export function parseWindowList(stdout: string): readonly WindowInfo[] {
  const out: WindowInfo[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const [pidText, name, handle, ...rest] = line.split('\t');
    const pid = Number.parseInt(pidText ?? '', 10);
    if (!Number.isInteger(pid) || !name || !handle) continue;
    out.push({ pid, name, handle, title: rest.join('\t') });
  }
  return out;
}

/**
 * One PowerShell script that applies every action, or null when there are
 * none. Pure and tested, so the Win32 calls it emits are asserted on Linux and
 * only their execution needs Windows.
 */
export function buildActionScript(actions: readonly WindowAction[]): string | null {
  if (actions.length === 0) return null;
  const lines = actions.map((a) =>
    a.kind === 'minimize'
      ? `[void][CloakWindow]::ShowWindow([IntPtr]${a.handle}, ${String(SW_MINIMIZE)})`
      : `[void][CloakWindow]::PostMessage([IntPtr]${a.handle}, ${WM_CLOSE}, [IntPtr]::Zero, [IntPtr]::Zero)`,
  );
  return `Add-Type @'
using System;
using System.Runtime.InteropServices;
public class CloakWindow {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
}
'@
${lines.join('\n')}`;
}

export interface WindowGuardOptions {
  readonly runner: CommandRunner;
  readonly onActed?: ((process: RunningProcess) => void) | undefined;
}

/**
 * In the `Enforcer` seam like `ProcessEnforcer`, so its plan is set on every
 * change, but it writes no journal: a minimised or closed window is a live
 * action on what is running right now, with nothing persistent to undo — exactly
 * `ProcessEnforcer`'s own shape. `verify` has nothing to drift.
 */
export class WindowGuard implements Enforcer {
  readonly name = WINDOW_GUARD_ADAPTER;
  readonly #runner: CommandRunner;
  readonly #onActed: (process: RunningProcess) => void;
  #plan: EnforcementPlan | null = null;

  constructor(options: WindowGuardOptions) {
    this.#runner = options.runner;
    this.#onActed = options.onActed ?? ((): void => undefined);
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async apply(plan: EnforcementPlan): Promise<void> {
    this.#plan = windowGuardWanted(plan) ? plan : null;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async verify(): Promise<EnforcementHealth> {
    return HEALTHY;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async restore(): Promise<void> {
    this.#plan = null;
  }

  /** One pass. Call on the same timer as `ProcessEnforcer.sweep`. */
  async sweep(): Promise<readonly RunningProcess[]> {
    const plan = this.#plan;
    if (plan === null) return [];

    const listed = await this.#powershell(WINDOW_LIST_SCRIPT);
    if (listed.code !== 0) return [];

    const actions = decideWindowActions(parseWindowList(listed.stdout), plan);
    const script = buildActionScript(actions);
    if (script === null) return [];

    // A failed action is "try again next sweep", never a reason to fail the
    // session closed: minimising is a convenience, and a window-title close is
    // backed by the hosts/firewall layers for anything network-facing.
    await this.#powershell(script);

    const acted: RunningProcess[] = [];
    for (const a of actions) {
      const process = { name: a.name, pid: a.pid };
      this.#onActed(process);
      acted.push(process);
    }
    return acted;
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
