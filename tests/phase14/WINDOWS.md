# Phase 14 — the checks that need a real install

Exit tests **1–4** cannot be automated. `npm run verify:phase14`'s own automated steps
prove every piece in isolation — the DPAPI wrapping, the Task Scheduler XML, the
registry keys, the uninstall lock-check against a real `Daemon`, the three SEA binaries
running standalone, and that `electron-builder --dir` produces a correctly-laid-out
unpacked build. What none of that can prove is that the real NSIS installer, run on a
real machine, actually wires all of it together — registers a real Scheduled Task as
SYSTEM, writes your real registry, and that the real uninstaller actually asks before
removing anything.

## Read this before you start

**Use a VM or another disposable Windows install if you have one.** Every other real-
machine check in this project restores itself the moment you close the terminal —
`check-relief.mjs`, `check-escalation-ladder.mjs`, `check-foreground.mjs`, all of them.
**This one does not.** Installing Cloak for real registers a Scheduled Task that
survives a reboot and writes registry keys that persist until something removes them.
A run that goes wrong partway through — the machine loses power, the installer
crashes — can leave real state on your real machine that only a completed uninstall
(or the by-hand commands in `docs/RECOVERY.md` §4) fully reverses.

If you don't have a spare Windows machine or VM, that's fine — just go in knowing this
is the one check in the whole project that isn't a free look.

**Needs administrator rights** for every step below: installing, registering a
Scheduled Task as SYSTEM, and writing `HKLM` are all elevated operations.

## Before you start

```powershell
npm run build
npm run build:extension
npm run build:sea
npm run build:install-helpers
npm run -w @cloak/ui build
npm run -w @cloak/ui dist:win
```

The last command produces the real NSIS installer under `packages\ui\release\`. Note
its filename — something like `Cloak Setup 0.1.0.exe`.

---

## Check 1 — the full install / uninstall round trip (exit test 1)

1. **Run the installer** (`packages\ui\release\Cloak Setup 0.1.0.exe`), as administrator.
   Windows SmartScreen will likely warn — this build is unsigned on purpose (see
   `docs/RECOVERY.md`'s note on this). Choose **More info → Run anyway**.
2. Confirm it finished cleanly:
   ```powershell
   Test-Path "C:\Program Files\Cloak\cloak-core.exe"
   Test-Path "C:\Program Files\Cloak\cloak-watchdog.exe"
   Test-Path "C:\Program Files\Cloak\cloak-recover.exe"
   schtasks /query /tn Cloak-Watchdog
   Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Google\Chrome\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' -ErrorAction SilentlyContinue
   Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' -ErrorAction SilentlyContinue
   ```
   All three files should exist, the task should show `Status: Running`, and at least
   one of the two registry keys should have real `bridgeToken`/`bridgeUrl` values (both
   are written; whichever browser you actually have installed is the one that matters).
3. **Open Cloak and start a short session** — any built-in profile, a 2-minute duration.
4. **While it's locked, try to uninstall** (Settings → Apps → Cloak → Uninstall). It
   must refuse, with a message telling you to end the session first.
5. **End the session** with your stop code (or wait the 2 minutes out).
6. **Uninstall again.** It should now succeed.
7. Confirm the machine is clean:
   ```powershell
   Get-Content C:\Windows\System32\drivers\etc\hosts | Select-String CLOAK
   Get-NetFirewallRule -Group 'Cloak' -ErrorAction SilentlyContinue
   Get-NetFirewallProfile -Profile Domain,Private,Public | Select-Object Name, DefaultOutboundAction
   schtasks /query /tn Cloak-Watchdog 2>&1
   Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Google\Chrome\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' -ErrorAction SilentlyContinue
   Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' -ErrorAction SilentlyContinue
   Test-Path "C:\Program Files\Cloak"
   ```
   Expect: no hosts output, no firewall rules, `Allow` on all three profiles, `schtasks`
   reporting the task cannot be found, no registry values, and the install directory
   gone.

If anything is left over, `docs/RECOVERY.md` §4 has the by-hand commands for every
piece of it.

## Check 2 — Safe Mode (exit test 2)

1. Install Cloak again (same as Check 1, steps 1–2).
2. Start a session and let it lock.
3. Boot into Safe Mode (`docs/RECOVERY.md` §6: **Settings → System → Recovery →
   Advanced startup**, then **Troubleshoot → Advanced options → Startup Settings →
   Restart**, then **4**).
4. Confirm the background task did not start: `schtasks /query /tn Cloak-Watchdog`
   should show it as not running (Task Scheduler's minimal Safe Mode service set does
   not include it) — but the hosts file, firewall rules and blocked pages from the
   locked session are still there, exactly as `docs/RECOVERY.md` §6 already says.
5. Confirm ordinary Windows tools work normally in Safe Mode — Task Manager, Settings —
   since nothing is enforcing anything while the task isn't running.
6. Boot back normally. The watchdog task should resume, `cloak-core` should come back
   up, and the session should still be exactly where it was (still locked, elapsed time
   unaffected — R8).
7. End the session and confirm the machine goes clean, same checks as Check 1 step 7.

## Check 3 — the 48-hour reset on an installed build (exit test 3)

This is the same claim `tests/phase8/WINDOWS.md`'s Check W1 already proves against a
dev build — what's new here is running it through the real Scheduled-Task-launched
`cloak-watchdog`/`cloak-core` pair instead of a directly spawned process, to confirm
nothing about Task Scheduler's own restart behavior fights the in-process
watchdog-supervises-core mechanism (`supervisor.ts`).

1. Install Cloak, start a session, lock it, then forget your stop code on purpose.
2. Open the **48-hour reset** from the locked session screen.
3. Confirm the countdown is running: `state.reset.kind` should read `counting-down`
   (check via the app's own UI, or `npm run doctor` pointed at the real data directory).
4. Restart the machine at least once during the wait. Confirm on each reboot that
   `cloak-watchdog` comes back (`schtasks /query /tn Cloak-Watchdog`) and the countdown
   resumed rather than restarting from zero.
5. Once the real 48 hours have elapsed (or you've shortened `RESET_DURATION_MS` in a
   throwaway build for this check alone — never in anything you'd actually ship),
   confirm the session ends, the stop code is cleared, and the machine goes clean.

## Check 4 — `cloak-recover.exe` against a real corrupted install (exit test 4)

1. With Cloak installed and a session locked, stop the background task by force
   (`schtasks /end /tn Cloak-Watchdog`, then kill `cloak-core.exe`/`cloak-watchdog.exe`
   in Task Manager) to simulate a crash that left the machine mid-restriction.
2. Confirm the machine is still restricted (hosts file still has the `CLOAK SESSION`
   block, firewall still has the `Cloak` group).
3. Run the recovery tool:
   ```powershell
   cd "C:\Program Files\Cloak"
   .\cloak-recover.exe
   ```
4. Confirm it reports what it fixed and exits `0`, and that the machine is clean by the
   same checks as Check 1 step 7.

## Check 5 — full suite green (exit test 5)

Already covered by `npm run verify:phase14`'s automated half — nothing further to do
here.

## Check 6 — sign-in, notifications and their cleanup (Cold Turkey parity, batch 3)

The pieces only a real installed build can show: Windows refuses toasts from an app with no
Start-menu shortcut, and a development build cannot register itself to open at sign-in. Every
command line is unit-tested (`packages/ui/src/main/sign-in-task.test.ts`,
`packages/core/src/install/sign-in-tasks.test.ts`); this is the part that needs Windows.

1. With Cloak installed, open **Settings → Startup and window** and turn on **Open Cloak when
   I sign in to Windows**, then **Start in the notification area**. Confirm the task exists,
   carries the tray flag, and is named for your account:
   ```powershell
   Get-ScheduledTask -TaskName 'Cloak-Interface-*' |
     Select-Object TaskName, @{n='Args'; e={$_.Actions.Arguments}}
   ```
   Expect one task, `Cloak-Interface-<DOMAIN>_<you>`, with `--start-in-tray`.
2. **Sign out and back in.** Cloak should appear in the notification area with no window,
   and with no UAC prompt.
3. Turn **Start in the notification area** off, sign out and in again: the window opens.
4. **Notifications.** Start a 2-minute session from the tray. When it ends, a "Session
   complete" toast should appear. Clicking it opens Cloak. If nothing appears, check
   Windows Settings → System → Notifications → Cloak, and that Do not disturb is off.
5. **The uninstaller removes it.** With the task still registered, uninstall Cloak (no
   session running), then:
   ```powershell
   Get-ScheduledTask -TaskName 'Cloak-Interface-*' -ErrorAction SilentlyContinue
   ```
   Expect no output. If a second Windows account also turned the switch on, its task must be
   gone too.

## Check 7 — a session that starts at sign-in or on waking (Cold Turkey parity, batch 4)

The watcher's decisions are unit-tested (`core/src/session/autostart-watcher.test.ts`) and the
whole path runs against a real daemon with a stand-in desktop list (`daemon.test.ts`). What only
a real machine shows is that `tasklist` sees a real sign-in and a real wake.

1. With Cloak installed and a stop code set, open **Schedule → When I sign in**, turn it on,
   pick a profile, **30m**, every day, and also turn on **Also when the computer wakes from
   sleep**. Save.
2. **Sign out and back in.** Within about fifteen seconds of the desktop appearing, a session
   should be running, and a "Session started when you signed in" notification should appear
   if the window is open.
3. End it with your stop code. **Put the computer to sleep for at least three minutes**, then
   wake it and sign in. A session should start again, with "Session started when the computer
   woke".
4. Turn the setting off and sign out and in once more: nothing starts.
5. To see the service's own account, run it by hand in a development build
   (`npm run app`): its console prints one `autostart at sign-in: started …` or
   `autostart on waking: started …` line per start, and a `skipped — …` line saying why
   when it does not.
