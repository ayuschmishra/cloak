; Phase 14 — custom install/uninstall hooks, included via electron-builder's
; `nsis.include`. Almost everything real happens in `main-install.js` /
; `main-uninstall.js` (packages/core/src/install/), run here through the
; packaged Electron binary under ELECTRON_RUN_AS_NODE=1.
;
; Restored from the 23 Sep 2026 snapshot (_vmtest\src.tgz) on 19 Oct 2026: the
; October source had lost all four fixes below, and the VM hit defects 1, 2
; and 4 again (VM test X54-X67).
;
; First real-machine run, 23 Sep 2026 (VirtualBox, Windows 11) found four
; defects in this file, all fixed below:
;
;   1. `System::Call 'kernel32::SetEnvironmentVariableA(t, t) i("...", "1")'`
;      is not valid System plugin syntax. The variable was never set, so
;      `Cloak.exe main-uninstall.js` started the full GUI app instead of the
;      script. Parameters go inside the parentheses: `(t "NAME", t "VALUE")`.
;   2. The call that cleared the variable ended in `.r0`, writing
;      SetEnvironmentVariable's return value (1 = success) into $0 *after*
;      `Pop $0`. The uninstaller therefore said "Cloak is locked" on every
;      machine, every time, whatever the helper decided.
;   3. "Refused" was exit code 1 — also Node's uncaught-error code and
;      taskkill's. A refusal now has its own code, 20 (UNINSTALL_REFUSED in
;      main-uninstall.ts); anything else non-zero is a helper failure.
;   4. electron-builder's default CHECK_APP_RUNNING stops *every* process
;      whose image lives under $INSTDIR — cloak-core and cloak-watchdog
;      included — before customUnInstall runs. The lock check could never
;      reach a live service, so "uninstall refused while locked" (phase 9,
;      R2) could never trigger. customCheckAppRunning below closes the
;      interface only; the services are stopped by customUnInstall, after the
;      check, and only when it says to proceed.

!define CLOAK_UNINSTALL_REFUSED 20

!macro cloakRunHelper SCRIPT ARGS
  System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1") i'
  nsExec::ExecToLog '"$INSTDIR\Cloak.exe" "$INSTDIR\resources\install\${SCRIPT}" ${ARGS}'
  Pop $0
  System::Call 'Kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", p 0) i'
!macroend

; Replaces electron-builder's "stop everything under $INSTDIR" (defect 4).
; Only the interface is closed here; it holds no authority (R8).
!macro customCheckAppRunning
  nsExec::Exec 'taskkill /F /T /IM Cloak.exe'
  Pop $1
!macroend

!macro customInstall
  DetailPrint "Cloak: setting up the enforcement service"
  !insertmacro cloakRunHelper "main-install.js" '--install-dir="$INSTDIR"'
  ${If} $0 != 0
    MessageBox MB_OK|MB_ICONSTOP "Cloak could not finish setting up ($0). Check the install log, or run RECOVERY.md's by-hand steps."
    Abort
  ${EndIf}
!macroend

!macro customUnInstall
  DetailPrint "Cloak: checking whether a session is locked"
  !insertmacro cloakRunHelper "main-uninstall.js" ""
  ${If} $0 == ${CLOAK_UNINSTALL_REFUSED}
    MessageBox MB_OK|MB_ICONSTOP "Cloak is locked. End the session first — with your stop code, or with the 48-hour reset — then uninstall again." /SD IDOK
    Abort
  ${ElseIf} $0 != 0
    ; A broken helper must not trap anyone in an install they cannot remove
    ; (see uninstall-check.ts). Say so, then carry on — recovery still runs.
    DetailPrint "Cloak: the lock check did not complete ($0); continuing"
  ${EndIf}

  DetailPrint "Cloak: stopping the background service"
  nsExec::Exec 'schtasks /End /TN Cloak-Watchdog'
  Pop $1
  nsExec::Exec 'taskkill /F /IM cloak-watchdog.exe'
  Pop $1
  nsExec::Exec 'taskkill /F /IM cloak-core.exe'
  Pop $1

  DetailPrint "Cloak: restoring the machine"
  ExecWait '"$INSTDIR\cloak-recover.exe"' $1
  ${If} $1 != 0
    ; R2: uninstall never finishes quietly over a machine it could not restore.
    MessageBox MB_OK|MB_ICONSTOP "Cloak could not confirm this machine is fully restored (cloak-recover exit $1). Nothing has been removed. Run cloak-recover.exe from $INSTDIR, or follow RECOVERY.md section 4, then uninstall again." /SD IDOK
    Abort
  ${EndIf}
!macroend
