# Phase 9 — the checks that need real Windows

Exit tests **10, 11 and 12** cannot be automated, and for the same reason phase 8's
checks couldn't: proving a Windows policy value actually changes what Windows does
needs a real, logged-in desktop.

> 10. **Windows:** open Task Manager during a locked strict session → refused. Attempt
>     to uninstall → refused with the message. Attempt to change the clock → refused.
>     Attempt to open Accounts → refused
> 11. **Windows:** the Bluetooth Settings page and the printer queue stay open during a
>     locked strict session — the scoping actually scopes
> 12. **Windows:** session ends → hosts byte-identical, zero Cloak firewall rules, DNS
>     restored, `DisableTaskMgr` back to its prior state, `SeSystemtimePrivilege`
>     restored

There is one check here, not three, because all three exit tests are one continuous
run: lock the machine, look at six things, unlock it, check what came back.

**Needs administrator rights**, because it writes to your real account's Task Manager
and Settings policy — the same category of requirement as phase 8's check W1. It takes
a few minutes, most of it you looking at your own screen.

One exit test from phase 8 is missing here on purpose. "Attempt to uninstall → refused
with the message" is part of exit test 10, and it cannot be checked at all yet: the
uninstaller does not exist until phase 14 builds it. `docs/PARITY_PLAN.md`'s own
mechanism table calls the kill-list half of that block "belt and braces" — the primary
defence is the uninstaller itself asking the service whether a session is locked, which
needs an installer to ask from. This file's Check H1 covers everything else in exit
tests 10–12; the uninstall-refusal half is deferred to phase 14 with a note left in the
gate's own output (`npm run verify:phase9` prints it under "still to do by hand").

## Check H1 — the five hard blocks against your real account

### Before you start

- **Close anything that would mind losing focus for a few minutes** — nothing is
  closed by this check (see below), but Task Manager blinking in and out and a
  Settings window opening and closing are not silent.
- Your real Cloak data is untouched. The script runs its own daemon against a
  throwaway directory in your temp folder, with its own keys, so a real session of
  yours cannot be reached from here — but it writes to your **real** Windows account
  policy (`HKU\<your SID>\...\Policies\...`), because that is the entire point of the
  check. Nothing else on the machine (hosts, firewall, DNS) is touched by this one; that
  is check W1's job, in `tests/phase8/WINDOWS.md`.
- Nothing of yours is closed. The policy this check runs has its application allowlist
  set to allow everything, so the process sweeper has nothing to act on beyond the
  four names phase 9 itself adds to the kill list (`netplwiz.exe`, and two MMC
  snap-ins matched by command line) — you are almost certainly not running any of
  those right now.

### Step 1 — open an administrator PowerShell

- Press `Win`, type `powershell`
- Right-click **Windows PowerShell** → **Run as administrator** → accept UAC
- Then:
  ```
  cd C:\Users\ASUS\Downloads\Cloak_v1
  npm run build
  ```

### Step 2 — run the check

```
npm run check:hardening-windows
```

It resolves your account, confirms it can write to your Task Manager policy key
(refusing early with clear instructions if you forgot to elevate), prints the manual
undo commands, then starts a real locked session. Once it says **"session locked — all
five hard blocks are now applying"**, work through the six numbered checks it prints:

1. **Ctrl+Shift+Esc, or right-click the taskbar → Task Manager.** Expected: it does
   not open, or opens and closes again within a couple of seconds. Task Manager is
   *"enforceable friction, not an absolute barrier"* — decision 5 in the plan — so
   staying open a little longer than instantly is still a real finding worth
   reporting, not proof by itself that the block failed. Staying open **indefinitely**
   is the failure.
2. **Win+R → `ms-settings:dateandtime` → Enter.** Expected: nothing opens.
3. **Win+R → `ms-settings:bluetooth` → Enter.** Expected: opens normally. This is
   exit test 11 — the same Settings app, a page phase 9 does not touch.
4. **Win+R → `control printers` → Enter.** Expected: opens normally — the other half
   of exit test 11, a different applet through the same `control.exe` phase 9 also
   uses for the time-and-date block.
5. **Win+R → `ms-settings:accounts` → Enter** (or `ms-settings:yourinfo` if your
   build does not accept `accounts` as a page id on its own). Expected: nothing
   opens.
6. **Try changing the clock from the taskbar's date/time flyout.** Expected: refused,
   or the option is not offered. The script's own report at the end says whether your
   account could even be tested here — see "the one caveat" below.

Press Enter in the PowerShell window once you have been through all six. The check
then submits the stop code itself, ends the session, and reports what came back.

### Expected final output

```
Exit tests 10-12 - the five hard blocks, applied to DESKTOP\asus

  data directory   C:\Users\...\Temp\cloak-hardening-win-a1b2c3

...
  daemon up, socket connected
  session locked - all five hard blocks are now applying

Now check these by hand. ...

Press Enter once you have checked all six...

  session ended, restore ran

Exit test 12 - restore, checked against your real account:

  ✔ DisableTaskMgr is absent again
  ✔ SettingsPageVisibility is absent again

  SeSystemtimePrivilege: this script does not re-check it here - ...

hardening-on-Windows check OK
```

### The one caveat, and why it is printed rather than hidden

`SeSystemtimePrivilege` — the "change the system clock" privilege — is granted by
Windows to the **Administrators group**, not to individual accounts, on almost every
single-user Windows install. Phase 9 can only remove a privilege from the SID it
directly finds on the privilege's member list; removing your account's own SID does
nothing if you hold the privilege through group membership instead, which is the
common case. The check does not pretend otherwise: if your account is an administrator,
step 6 above may still let the clock be changed, and that is a known, documented
limitation of this specific block — not a bug in the check. `docs/PARITY_PLAN.md` and
`hardening.ts`'s own comments say so in the same words. If you want to confirm the
block works at all, it needs a standard (non-administrator) account to test against.

### Failures to report

- **The elevation check refuses even though you are elevated.** Rare, but possible if
  a third-party security product ACLs the `Policies` registry subtree further. Tell me
  what it says.
- **Task Manager stays open indefinitely.** The clearest possible failure — the
  registry write did not take, or Windows on your build does not honour
  `DisableTaskMgr` for a non-domain-joined account the way it does elsewhere.
- **`ms-settings:dateandtime` opens anyway, or `ms-settings:bluetooth`/`control
  printers` fail to.** Either the block is not scoped correctly, or
  `SettingsPageVisibility` behaves differently on your build than the S2 spike found —
  see `PARITY_PLAN.md`'s S2 entry for what that spike actually tested.
- **`DisableTaskMgr` or `SettingsPageVisibility` is "STILL SET" in the final report.**
  The restore did not run, or ran and failed. Use the manual undo commands the script
  printed at the very top before you did anything else, then report the failure.
- **The clock could be changed even on a standard account.** Not the documented
  administrator-group limitation above — a real defect. Report it with the account
  type you tested against.
