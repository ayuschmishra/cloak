/**
 * Processes Cloak will never terminate, whatever the policy says.
 *
 * This list is a hard safety floor, not a default. A user who types `explorer.exe`
 * into their block list gets it silently ignored, because honouring it would leave
 * them staring at an empty desktop with no way to reach the 48-hour reset — which
 * is design rule R1 failing in the worst possible way, and under R9 a defect at
 * that same severity, since a reset nobody can get to the screen for is a reset
 * that has been made conditional.
 *
 * Security software is on the list for the same reason Cloak has no anti-debugging:
 * a focus tool that disables antivirus is indistinguishable from malware.
 */
const PROTECTED: readonly string[] = Object.freeze([
  // Windows shell and session plumbing — killing any of these bricks the desktop.
  'system',
  'system idle process',
  'registry',
  'smss.exe',
  'csrss.exe',
  'wininit.exe',
  'winlogon.exe',
  'services.exe',
  'lsass.exe',
  'lsm.exe',
  'svchost.exe',
  'explorer.exe',
  'dwm.exe',
  'fontdrvhost.exe',
  'sihost.exe',
  'ctfmon.exe',
  'runtimebroker.exe',
  'shellexperiencehost.exe',
  'startmenuexperiencehost.exe',
  'searchhost.exe',
  'textinputhost.exe',
  'userinit.exe',
  'taskhostw.exe',
  'spoolsv.exe',
  'audiodg.exe',
  'conhost.exe',
  'dllhost.exe',
  'wudfhost.exe',
  'logonui.exe',
  'consent.exe',

  // Recovery and administration — the user must always be able to reach these.
  'taskmgr.exe',
  'mmc.exe',
  'control.exe',
  'systemsettings.exe',
  'msconfig.exe',
  'regedit.exe',
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'windowsterminal.exe',
  'rstrui.exe',
  'recoverydrive.exe',

  // Accessibility — blocking these can lock a user out of their own machine.
  'narrator.exe',
  'magnify.exe',
  'osk.exe',
  'utilman.exe',

  // Security software.
  'msmpeng.exe',
  'nissrv.exe',
  'securityhealthservice.exe',
  'securityhealthsystray.exe',
  'mpcmdrun.exe',
  'windefend',

  // Cloak's own processes.
  'cloak.exe',
  'cloak-core.exe',
  'cloak-watchdog.exe',
  'cloak-recover.exe',
]);

const PROTECTED_SET = new Set(PROTECTED);

/**
 * Which of the four conditionally-unprotected names phase 9's hard blocks have
 * switched off, keyed by the capability responsible.
 *
 * A minimal shape rather than the full `LockdownCapabilities` — this module has
 * no other dependency, and a caller that only has these three booleans (a
 * hardening plan, a test) should not need to fabricate an entire capability set
 * to use it. `regedit.exe` is deliberately not configurable here at all: it is
 * never in this shape because it is never conditional (decision 5).
 */
export interface HardeningUnprotect {
  readonly blockTaskManager?: boolean | undefined;
  readonly blockTimeSettings?: boolean | undefined;
  readonly blockAccountSettings?: boolean | undefined;
}

/**
 * True if this executable must never be terminated.
 *
 * `unprotect` narrows the floor for exactly four names, and only while the
 * capability responsible for narrowing it is on — see `docs/PARITY_PLAN.md`
 * phase 9, "Which processes actually come off the protected list". Omitting it
 * (every call site before phase 9, and every call that is not evaluating a
 * hardening plan) is identical to passing all-false: the floor is exactly what
 * it was.
 *
 * This says nothing about *when* one of the four should actually be closed —
 * that still needs a window title or command line to match a specific offending
 * window, which lives in the hardening enforcer, not here. This function only
 * ever answers "is closing this name allowed at all right now".
 */
export function isProtectedProcess(
  executable: string,
  unprotect?: HardeningUnprotect,
): boolean {
  const name = basename(executable).toLowerCase();
  if (unprotect !== undefined) {
    if (name === 'taskmgr.exe' && unprotect.blockTaskManager === true) return false;
    const settingsUiUnprotected =
      unprotect.blockTimeSettings === true || unprotect.blockAccountSettings === true;
    if (name === 'control.exe' && unprotect.blockTimeSettings === true) return false;
    if (name === 'systemsettings.exe' && settingsUiUnprotected) return false;
    if (name === 'mmc.exe' && settingsUiUnprotected) return false;
  }
  return PROTECTED_SET.has(name);
}

export function protectedProcessList(): readonly string[] {
  return PROTECTED;
}

/** Cross-platform basename that understands both separators. */
export function basename(p: string): string {
  const cleaned = p.trim().replace(/["']/g, '');
  const idx = Math.max(cleaned.lastIndexOf('\\'), cleaned.lastIndexOf('/'));
  return idx === -1 ? cleaned : cleaned.slice(idx + 1);
}
