import type { CommandRunner } from './ports.js';

/**
 * Resolves the interactive user's SID (parity plan phase 9).
 *
 * The service runs as LocalSystem, and `HKCU` for a SYSTEM process is SYSTEM's
 * own hive — not the logged-in user's. Writing `HKCU\...\DisableTaskMgr` from
 * this service would land somewhere nothing ever reads, and the Task Manager
 * block would silently do nothing. The only correct target is `HKU\<sid>`, with
 * the SID resolved fresh at apply time rather than cached, because the
 * interactive user can change across a fast user switch.
 *
 * Resolution asks `Win32_ComputerSystem.UserName` (the console user) first,
 * then falls back to `explorer.exe`'s owning account, rather than
 * `Get-Process -IncludeUserName`, which can refuse to report another session's
 * owner without the caller being interactively elevated — a restriction a
 * LocalSystem service does not need help clearing, but the WMI route
 * (`Win32_Process.GetOwner`) does not carry it at all, so there is nothing to
 * work around.
 */

export interface InteractiveUser {
  readonly sid: string;
  readonly account: string;
}

/** Matches a real per-user SID (S-1-5-21-...), never a well-known one. */
const USER_SID_PATTERN = /^S-1-5-21-\d+-\d+-\d+-\d+$/;

const RESOLVE_SCRIPT = [
  // The console user first: with two accounts signed in, the first
  // explorer.exe can belong to the one in a background session, and the
  // hard blocks would land in a hive nobody at the screen reads (VM
  // finding B37). The explorer owner stays as the fallback, for when
  // Win32_ComputerSystem reports no console user (e.g. over RDP).
  '$name = (Get-CimInstance Win32_ComputerSystem).UserName',
  'if ([string]::IsNullOrEmpty($name)) {',
  '  $p = Get-CimInstance Win32_Process -Filter "Name=\'explorer.exe\'" | Select-Object -First 1',
  '  if ($null -eq $p) { exit 1 }',
  '  $o = Invoke-CimMethod -InputObject $p -MethodName GetOwner',
  '  if ($o.ReturnValue -ne 0 -or [string]::IsNullOrEmpty($o.User)) { exit 2 }',
  '  $name = "$($o.Domain)\\$($o.User)"',
  '}',
  '$account = New-Object System.Security.Principal.NTAccount($name)',
  'try {',
  '  $sid = $account.Translate([System.Security.Principal.SecurityIdentifier]).Value',
  '} catch { exit 3 }',
  'Write-Output "$sid`t$name"',
].join('\n');

/**
 * Finds who is at the screen: the console user, else who owns `explorer.exe`.
 *
 * Returns null rather than throwing when nobody is — there is no session to
 * lock down a Task Manager for, and the caller decides whether that is worth
 * logging. It never falls back to a well-known SID (SYSTEM, LOCAL SERVICE):
 * writing a Task Manager block to SYSTEM's own hive would repeat the exact
 * `HKCU` mistake this function exists to avoid.
 */
export async function resolveInteractiveUser(
  runner: CommandRunner,
): Promise<InteractiveUser | null> {
  const result = await runner.run('powershell', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    RESOLVE_SCRIPT,
  ]);
  if (result.code !== 0) return null;
  return parseResolution(result.stdout);
}

/** Pure, so the parsing can be asserted on Linux without a real machine. */
export function parseResolution(stdout: string): InteractiveUser | null {
  const line = stdout.trim().split(/\r?\n/).pop() ?? '';
  const [sid, account] = line.split('\t');
  if (sid === undefined || account === undefined) return null;
  if (!USER_SID_PATTERN.test(sid)) return null;
  return { sid, account };
}
