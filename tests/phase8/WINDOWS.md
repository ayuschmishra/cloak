# Phase 8 — the checks that need real Windows

Exit tests **16 and 17** cannot be automated, and the plan says so on purpose:

> 16. **Windows:** on real hardware, a locked session plus a full reset driven by an
>     injected clock source → hosts, firewall, DNS all clean afterwards
> 17. **Windows:** a real reboot mid-reset changes `bootId` and credits the real gap —
>     the one step that cannot be faked with an injected clock

All three checks below are runnable. Each says plainly whether it needs administrator
rights, and at which step: **W2 needs none**, W0 needs them for its clock-change step
only, and **W1 needs them throughout** because it changes the real hosts file, the real
firewall and the real DNS settings — and then puts them all back.

Run them in order. W0 is harmless and proves the foundation the other two stand on, so a
failure there tells you not to bother with W1 or W2 yet.

---

## Check W0 — boot identity against your real machine

**Available now.** Needs **no administrator rights.** Changes nothing but one file in
your temp directory.

This is the half of exit test 17 that can be checked before the countdown exists: that
the boot identity Cloak derives is stable while the machine runs and changes when it
reboots. Every automated test for this drives fake clocks, so this is the only place a
mistake in the derivation itself can show up.

### Step 1 — build, then take a first reading

```
npm run build
node scripts/show-boot-id.mjs
```

You will see something like:

```
  boot id           boot-28333334
  uptime            5.20 h (18720 s)
  estimated boot at 2026-09-17T04:58:11.000Z

  No previous reading. Run this again — after a reboot, or after a
  few minutes without one — to see the comparison.
```

**Check:** *estimated boot at* is roughly when you last started this machine. If it is
wildly wrong — a different day — stop and tell me; the derivation is wrong on your
hardware and nothing built on top of it can be trusted.

**If you see a comparison instead of "No previous reading"**, a reading is left over from
an earlier run of this check, and step 1 is comparing against it rather than starting
clean. That comparison is not meaningful — it may well print
`identity-changed-without-reboot` for a machine that simply slept overnight, because
uptime is the only authority on a restart and an old reading's uptime cannot be
undercut. Delete it and begin again:

```
Remove-Item "$env:TEMP\cloak-boot-check.json"
node scripts/show-boot-id.mjs
```

The script says so itself when it happens, and the note it prints tells you how far apart
the two readings were. The countdown is not exposed to this: it rewrites its reading every
60 seconds at the latest, so the uptime it compares against is never stale.

### Step 2 — prove it is stable while the machine runs

Wait at least two minutes, then:

```
node scripts/show-boot-id.mjs
```

**Expected:** the same `boot id`, and `verdict  same-boot`.

**Failure to report:** a different boot id, or any verdict other than `same-boot`. That
would mean a machine that merely stayed on looked like it rebooted — which in the
finished product hands out free credit against the 24-hour offline budget.

### Step 3 — prove a real reboot is seen as one

Reboot the machine normally. Then:

```
node scripts/show-boot-id.mjs
```

**Expected:** a **different** `boot id`, and `verdict  rebooted`. The `wall-clock gap`
should be roughly how long the machine was off plus how long it took you to run the
command.

**Failure to report:** `verdict  same-boot` after a genuine reboot. That is the more
dangerous direction — it would mean a reset countdown never credits offline time, so a
machine that is switched off nightly could never finish its 48 hours, and the guaranteed
exit would not be guaranteed.

### Step 4 — prove a clock change cannot forge a reboot

This one **does need administrator rights**, because changing the system clock does.
It is the attack the design exists to stop, so it is worth doing by hand once.

1. Run `node scripts/show-boot-id.mjs` and note the boot id.
2. Open an **administrator** PowerShell:
   - Press `Win`, type `powershell`
   - Right-click **Windows PowerShell** → **Run as administrator**
   - Accept the UAC prompt
3. Note the real time first, so you can put it back:
   ```
   Get-Date
   ```
4. Move the clock forward a day:
   ```
   Set-Date -Date (Get-Date).AddDays(1)
   ```
5. In your normal terminal, in the project folder:
   ```
   node scripts/show-boot-id.mjs
   ```
   **Expected:** `verdict  identity-changed-without-reboot`.

   Not `rebooted`. The boot id *will* have changed — it is derived from the clock — but
   uptime kept climbing, so Cloak concludes the machine never went down. In the finished
   product this credits nothing from the offline budget and writes a line to the log.
6. **Put the clock back.** In the administrator PowerShell:
   ```
   Set-Date -Date "<the time from step 3, plus however long this took>"
   ```
   Or, if this machine syncs time with a server, just let Windows fix it:
   ```
   w32tm /resync
   ```
   If `w32tm /resync` reports that the service is not running:
   ```
   Start-Service w32time
   w32tm /resync
   ```
7. Close the administrator PowerShell.

**Failure to report:** `verdict  rebooted` at step 5. That would mean winding the clock
forward buys offline credit, which is the exact hole the plan's decision 2 exists to
close.

---

## Check W1 — exit test 16: a full reset leaves the machine clean

**Available now.** **Needs administrator rights**, because it applies and then removes
real hosts, firewall and DNS changes. It takes about a minute.

This is the R2 check run through the new exit. `tests/phase8/reset-completes.test.ts`
already proves it over fakes — a real daemon, a real socket, the real enforcement stack,
a fake command runner underneath. What no automated test can prove is that the commands
Cloak issues do what Cloak believes, or that the reset's restore path puts *this* machine
back. A fake file store being byte-identical to itself is not R2.

So `scripts/check-reset-windows.mjs` is that test with the last fakes removed. It records
the machine, starts a real **maximum** session, checks the machine really is restricted,
starts a reset, checks nothing lifts halfway through, lets the countdown finish, and then
compares every value it recorded — byte for byte.

**The one substitution is the countdown's length**, eight seconds standing in for 48
hours. The clocks are real: it shortens the wait and then genuinely waits it out. The
first assertion the script prints is that the *shipped* duration is still 48 hours, so a
build that quietly shortened the real thing fails here rather than passing on the strength
of its own substitution.

### Before you start

Two things, both because this runs a real maximum session on your real machine:

1. **Close any VPN client.** At maximum, VPN clients are closed by name whatever the
   application allowlist says. Nothing else of yours will be closed — the script runs the
   policy with its application allowlist set to allow everything, precisely so it cannot
   close your browser or your editor — but a VPN is matched by name and would be. The
   script reports anything it closed.
2. **Expect the network to go quiet for a few seconds.** A maximum session sets outbound
   traffic to deny-by-default. A video call or a large download running through this will
   notice.

Your real Cloak data is not involved. The script runs its own daemon against a throwaway
directory in your temp folder, with its own keys, so a real session or a real countdown of
yours cannot be touched from here.

### Step 1 — open an administrator PowerShell

- Press `Win`, type `powershell`
- Right-click **Windows PowerShell** → **Run as administrator**
- Accept the UAC prompt
- Then:
  ```
  cd C:\Users\ASUS\Downloads\Cloak_v1
  npm run build
  ```

### Step 2 — run the check

```
npm run check:reset-windows
```

It prints the recovery commands **before** it changes anything, so they are on screen even
if the machine loses power halfway through. Then it works through the assertions:

```
Exit test 16 — a locked session ended by a real reset leaves the machine clean

  data directory   C:\Users\...\Temp\cloak-reset-win-a1b2c3
                   (a throwaway — your real C:\ProgramData\Cloak is not touched)
  countdown        8s standing in for 48 hours
...
  ✔ the shipped countdown is still 48 hours
  ✔ the machine was recorded before anything changed
  ✔ a real daemon is up and answering on a real pipe
  ✔ the session is locked
  ✔ the hosts file carries the Cloak block
  ✔ a distraction domain is actually sunk
  ✔ firewall rules exist in the Cloak group
  ✔ outbound traffic is denied by default while locked
  ✔ the reset is running
  ✔ halfway through, the session is still locked
  ✔ halfway through, the hosts block is still in place
  ✔ halfway through, the firewall rules are still in place
  ✔ the countdown ended the session
  ✔ the stop code was cleared
  ✔ the countdown was spent
  ✔ the journal has nothing left outstanding to undo
  ✔ the hosts file is byte-identical
  ✔ the Domain firewall profile defaults are what they were
  ✔ the Private firewall profile defaults are what they were
  ✔ the Public firewall profile defaults are what they were
  ✔ no rules remain in the Cloak group
  ✔ DNS on "Wi-Fi" is what it was
  ✔ registry Chrome\DnsOverHttpsMode is what it was
  ...

reset-on-Windows check OK — 24 assertions, and the machine is as it was found
```

**Expected:** every line a `✔`, and the last line saying the machine is as it was found.

### What the three halves of it mean

The assertions come in three groups, and it is worth knowing which is which, because a
failure in each means something different:

| Group | What it proves | A failure means |
|---|---|---|
| `the hosts file carries…` → `outbound traffic is denied…` | the machine really was restricted | the restore assertions below are meaningless — they would pass on a machine nothing ever changed |
| `halfway through…` ×3 | the countdown is a **wait**, not a partial unlock | the worst bug this feature could have: an exit that announces two days and opens the machine now |
| `byte-identical` → `registry … is what it was` | the reset's restore path is R2-clean | the reset gets you out of a session but not back to your machine |

The middle group is the one to care about most. Every other check here would pass just as
happily if the reset lifted enforcement the instant it started.

### Failures to report

- **`the shipped countdown is still 48 hours` fails.** Stop. Something shortened
  `RESET_DURATION_MS` in the real build, and everything else in this file is measuring a
  substitution against itself.
- **Any `halfway through` line fails.** The reset is not holding the session. Report it
  before running anything else.
- **`the hosts file is byte-identical` fails.** Compare it against
  `C:\ProgramData\Cloak\hosts.backup`, and put it back with the commands the script
  printed at the top. Send me the two hash prefixes it printed.
- **`no rules remain in the Cloak group` fails.** Run
  `Remove-NetFirewallRule -Group 'Cloak'` and tell me the count it reported.
- **Anything at all fails and the run stops early.** The script forces a restore in a
  `finally`, and says so with `forcing a restore — N journal entries were left
  outstanding`. That line appearing is itself a finding worth reporting: it means the
  reset's own path did not finish the job, even though the machine was put back.

### If it says it needs administrator rights and you gave them

The script says this when it is elevated and Windows *still* refused the hosts file:

> That is almost always Windows Defender's Controlled Folder Access…

Either turn that off (Windows Security → Virus & threat protection → Ransomware
protection → Controlled folder access) or allow Node through it on the same screen
(**Allow an app through Controlled folder access** → Add →
`C:\Program Files\nodejs\node.exe`). Third-party antivirus with a "hosts file protection"
feature does the same thing. Cloak's installer will need this sorted out too, so it is
worth doing now rather than discovering it the first time a real session starts.

## Check W2 — exit test 17: a real reboot mid-reset credits the real gap

**Available now.** Needs **no administrator rights.** Changes nothing outside one folder
in your temp directory, which the last step deletes.

Check W0 proved the boot identity is right. This proves the countdown *does the right
thing with it*: that a real reboot mid-reset credits the gap that really happened. It is
the one step no automated test can cover, because every automated test supplies the clock
readings itself — they can only show the arithmetic is right about the numbers it is
given, never that the numbers are right.

`scripts/reset-drill.mjs` runs the real `MasterReset` against `os.uptime()`, the real
system clock and a real file. It is **not** the product's countdown: it keeps its own file
and its own throwaway key in your temp folder, so a drill can never shorten or lengthen a
real reset.

### Step 1 — start a drill countdown

```
npm run build
npm run reset-drill start
```

```
  Drill started. File: C:\Users\...\Temp\cloak-reset-drill\reset.json

  countdown         running
  credited          0.0s of 48h 00m
  remaining         48h 00m
  offline spent     0.0s of 24h 00m
  boot id           boot-29827041
  uptime            13.29 h
```

**Write down the `boot id` and the current time.** You need both to check the result.

### Step 2 — prove the live counter moves

```
npm run reset-drill -- run 30
```

**Expected:** `credited` goes up by about 30 seconds, and `offline spent` stays at `0.0s`.

**Failure to report:** `offline spent` moving while the machine is plainly running. Time
served with the service up must never cost the offline budget — that budget is the only
thing standing between a clock attack and a free exit.

### Step 3 — restart the machine

Use **Restart**, not *Shut down*, for this step. Restart always performs a true reboot;
*Shut down* may not, and step 5 explains why that matters.

Note the time, restart, log back in, wait two or three minutes, then:

```
npm run reset-drill check
```

**Expected** — a `reboot` line in the credit log:

```
  countdown         running
  credited          6m 12s of 48h 00m
  offline spent     3m 04s of 24h 00m
  boot id           boot-29827105

  credit decisions this run:
    reboot           claimed 5m 42s  granted 5m 42s  offline 3m 04s  (budget left 23h 56m)
      reboot: 184s claimed offline, 184s granted, 158s verified by uptime since boot
```

That last line is the split spelled out: of a 342-second gap, uptime could vouch for the
158 seconds since you logged back in, and the remaining 184 seconds were charged to the
offline budget.

Three things to check against reality:

1. **`boot id` differs** from the one you wrote down in step 1.
2. **`claimed` ≈ the real gap** — from when you clicked Restart to when you ran this.
3. **`offline spent` ≈ how long the machine was actually off** — *not* the whole gap. The
   minutes since you logged back in were witnessed by uptime, so they are credited free;
   only the part nobody could witness is charged to the budget. This split is the whole
   point of the design, and this is the only place you can see it against a real clock.

**Failures to report:**

- `service-restart` instead of `reboot`, after a genuine restart. The off period would be
  credited as `min(wall gap, uptime gap)`, and since uptime restarted at zero that is
  roughly **nothing** — a machine switched off nightly could never finish its 48 hours,
  and the guaranteed exit stops being guaranteed.
- `offline spent` **much larger** than the machine was really off. This is the dangerous
  direction: it is free credit, and at scale it is the two-reboot attack working on real
  hardware when it fails in the test suite.
- `offline spent` at `0.0s` while `claimed` shows the full gap — the off time was refused
  rather than credited.

### Step 4 — prove the credit survives, and is not paid twice

```
npm run reset-drill check
```

**Expected:** `credited` is unchanged apart from the few seconds since step 3, and the
credit log shows a small `service-restart` line, not a second `reboot` one.

**Failure to report:** `credited` jumping by another few minutes, or a second `reboot`
entry. That would mean the same gap was paid for twice — the re-anchoring bug this step
exists to catch.

### Step 5 — optional: what a full shutdown does on your machine

Worth doing once, because the answer depends on your hardware and it is not a defect
either way. Windows **Fast Startup** hibernates the kernel session instead of shutting it
down, and on most machines that leaves the uptime counter running across the off period —
which is why Task Manager can claim weeks of uptime on a PC that is switched off nightly.

Check whether yours has it on (this reads the registry; no administrator rights needed):

```
Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Power' -Name HiberbootEnabled
```

Now shut down properly, leave the machine off for at least ten minutes, boot it, and run
`npm run reset-drill check`. Either outcome is correct:

- **`reboot`** — Fast Startup is off, or your firmware resets the counter anyway. The off
  time is charged to the offline budget, exactly as in step 3.
- **`service-restart`** with the off time credited and `offline spent` unchanged — uptime
  kept climbing across the hibernation, so Cloak had a witness for that time and did not
  need the budget. This is still safe: the credit is `min(wall gap, uptime gap)`, so a
  forged clock cannot exploit it — the wall clock can claim a day, but the tick count
  still only vouches for the ten real minutes, and the smaller number wins.

**Failure to report:** in the second case, `credited` rising by far more than the machine
was really off. That would mean the uptime reading is not bounding the wall clock, which
is the one property that makes crediting a Fast Startup gap safe at all.

### Step 6 — clean up

```
npm run reset-drill cancel
```

**Expected:** `Drill cancelled. Removed C:\Users\...\Temp\cloak-reset-drill`. Nothing
remains, and nothing outside that folder was ever touched.
