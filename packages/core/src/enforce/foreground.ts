import { advanceDwell, type ActiveDwell, type DwellReport } from '@cloak/shared';
import type { CommandResult, CommandRunner } from './ports.js';

/**
 * Which application has the user's actual window focus (parity plan phase 13b).
 *
 * `ProcessEnforcer` (`process.ts`) already knows every process that is *running*;
 * it has no notion of which one the user is *looking at*, because nothing before
 * this needed one — closing a disallowed app does not care what is on screen.
 * "Where did the time go" does care, and running-but-backgrounded is not an
 * answer to that question (see `types/activity.ts`'s "Foreground-only for apps").
 *
 * There is no cmdlet or WMI class for "the foreground window's owning process" —
 * `GetForegroundWindow`/`GetWindowThreadProcessId` are Win32 calls with no
 * PowerShell equivalent, so this shells out to a `CommandRunner`, the same way
 * `firewall.ts`/`dns.ts`/`hardening.ts` already do, and P/Invokes them via an
 * inline `Add-Type` rather than shipping a compiled helper binary. Every call
 * spawns a fresh `powershell.exe` (see `RealCommandRunner`), so recompiling the
 * same few lines of C# on every poll never collides with an earlier definition —
 * there is no persistent session for a type to already exist in.
 *
 * A failed read (non-zero exit — PowerShell missing, timed out, anything else
 * unexpected) is "no data this tick", never "nothing is in the foreground": the
 * open dwell is left exactly as it was, and the next tick tries again. That is
 * a different failure mode from every enforcer in this file on purpose — a
 * missed reading here loses a few seconds of a statistics number, where the
 * same shape of failure in `ProcessEnforcer` or `firewall.ts` would mean failing
 * closed. Genuinely *no* foreground window (the lock screen, a secure desktop
 * UAC prompt) is real information the script itself reports by printing
 * nothing, and does close the open dwell — attention really did leave.
 */

const FOREGROUND_PROCESS_SCRIPT = `
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class CloakForeground {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
'@
$hwnd = [CloakForeground]::GetForegroundWindow()
if ($hwnd -eq [IntPtr]::Zero) { exit 0 }
$procId = 0
[void][CloakForeground]::GetWindowThreadProcessId($hwnd, [ref]$procId)
if ($procId -eq 0) { exit 0 }
$proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
if ($null -eq $proc) { exit 0 }
Write-Output "$($proc.ProcessName).exe"
`.trim();

/**
 * Reads the trimmed process name off the script's stdout, or null for "no
 * foreground window right now" (blank output) — never throws on bad input,
 * since it only ever sees output this module's own script produced.
 */
export function parseForegroundProcessName(stdout: string): string | null {
  const line = stdout.split(/\r?\n/)[0]?.trim() ?? '';
  return line === '' ? null : line;
}

export interface ForegroundTrackerOptions {
  readonly runner: CommandRunner;
}

/**
 * Polls "what has focus right now" and turns changes into completed dwells.
 *
 * `id` is always 0 in the `ActiveDwell` this keeps internally — unlike a
 * browser tab, `GetForegroundWindow` never needs a second key to disambiguate
 * "the same thing": there is exactly one foreground window, and its owning
 * process name is the only identity that matters (see `advanceDwell`'s doc
 * comment). Call `poll` on a timer from `daemon.ts`, independently of
 * `ProcessEnforcer.sweep` — see this file's own doc comment for why the two
 * are not the same adapter.
 */
export class ForegroundTracker {
  readonly #runner: CommandRunner;
  #current: ActiveDwell | null = null;

  constructor(options: ForegroundTrackerOptions) {
    this.#runner = options.runner;
  }

  /**
   * One tick.
   *
   * `active` is the caller's `engine.locked` (or equivalent) — mirrored here
   * rather than this class watching the engine itself, the same seam
   * `RpcServer`'s `isLocked: () => engine.locked` already uses elsewhere in
   * `daemon.ts`. Inactive closes out whatever was open (attention cannot stay
   * "in" an app once the session tracking it has ended) without spawning a
   * PowerShell process for a session that is not running.
   */
  async poll(nowWallClock: number, active: boolean): Promise<DwellReport | null> {
    if (!active) {
      if (this.#current === null) return null;
      const { completed } = advanceDwell(this.#current, null, nowWallClock);
      this.#current = null;
      return completed;
    }

    const result = await this.#read();
    if (!result.ok) return null;

    const next =
      result.name === null ? null : { id: 0, target: result.name, incognito: false };
    const { completed, current } = advanceDwell(this.#current, next, nowWallClock);
    this.#current = current;
    return completed;
  }

  async #read(): Promise<
    { readonly ok: true; readonly name: string | null } | { readonly ok: false }
  > {
    const result = await this.#powershell(FOREGROUND_PROCESS_SCRIPT);
    if (result.code !== 0) return { ok: false };
    return { ok: true, name: parseForegroundProcessName(result.stdout) };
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
