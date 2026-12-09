# Getting your machine back

**Print this, or keep it somewhere that is not on the machine Cloak is running on.**

Cloak changes three things while a session is running: your `hosts` file, your Windows
Firewall rules, and sometimes your DNS settings. It puts all three back when the session
ends. This page is for when it does not — because the app will not start, because the
install was deleted mid-session, because Windows refused a change, or for any other
reason.

It also covers the other question people arrive here with, which is not about a broken
machine at all: **I cannot get out of a session.** That is section 1.

Nothing here needs Cloak to be working. Sections 3 and 4 do not even need Cloak to be
installed.

---

## Read this first

**You are not locked out of your computer.** Cloak never touches your Windows password,
your account, or Safe Mode. What it does is block network destinations and close
applications.

A locked session may also block a small, named set of Windows programs and pages — **Task
Manager, the Cloak installer and uninstaller, and the time and account settings pages**.
Do not plan a way out through any of those: they are not on the guaranteed list below. Each
is an ordinary documented Windows policy setting, written down before it is changed and
undone when the session ends, so nothing there is hidden or irreversible — and section 4
undoes all of it by hand if a session ever ends badly.

Three things are never taken away, in any session, at any lockdown level:

1. **Windows Safe Mode.** Cloak's services do not run there, and no version of Cloak will
   ever try to stop you booting into it. Blocking it would make Cloak malware.
2. **The 48-hour master reset** — section 1. It cannot be frozen, delayed, shortened, or
   made conditional on anything.
3. **The registry editor**, `regedit.exe`. It is not a quick way out — Cloak re-applies the
   Task Manager setting every few seconds if you change it back by hand — but it is not
   blocked, so you can always see and edit what has been set on your own machine.

**The worst case is a machine that cannot reach the internet.** That happens if a restore
stops halfway: the firewall is left refusing outbound traffic while the rules that allowed
your browser through have already been removed. Section 4 fixes exactly that, and it is
two commands.

---

## 1. If you cannot get out of a session

There are two ways out of a locked session, and both are always available.

### The stop code

The PIN or passphrase you set before the session started. Open Cloak, press **Stop
session**, type it in. The session ends immediately and everything is restored.

Wrong attempts cost a short wait that tops out at one minute — the third costs 5 seconds,
the fourth 15, then 30, then 60 and no more. It never grows past that, and the wait is
measured on a clock you cannot move.

A code can only be *set or changed between sessions*, never during one. That is the whole
point of it: deciding in advance that leaving should be easy is a fair choice, deciding it
twenty minutes in is the impulse Cloak exists to interrupt.

### If you cannot remember it: the 48-hour master reset

Open Cloak and press the **48-hour reset** button. It is on the active session screen, on
the stop-session screen, and on the "could not finish putting your machine back" screen —
the three places you can be when you need it. It opens a screen headed **Forgotten your
stop code?**, which explains the wait and then offers one button: **Start the 48-hour
reset**.

This works at every lockdown level, in every state, including when Cloak is showing the
"could not finish putting your machine back" screen. Cloak refuses most requests while a
session is locked; this is deliberately not one of them.

**What the 48 hours actually are.** Not 48 hours on a calendar — 48 hours of *credited*
time, and the difference matters:

- Time with Cloak's service running counts second for second.
- Time while the machine is switched off counts too, but **at most 24 hours of it in
  total** — across the whole countdown, however many times you restart. Once that 24 hours
  is spent, switching the machine off credits nothing more.
- So **at least 24 hours must be served with the machine on**, and a machine that is never
  switched on never finishes. Leave it off for a week and the countdown will credit 24
  hours and stop there.
- **Moving the system clock forward credits nothing.** Cloak notices, writes a line to its
  log, and carries on from where it was.

The countdown runs *beside* the session, not instead of it. Every restriction stays exactly
as it was for the whole two days; the reset is a wait, not a partial unlock. You can close
Cloak, log out, and reboot as often as you like — the service keeps the countdown, and it
finishes it even if nobody is at the keyboard.

**When it finishes:** the session ends, the hosts file, firewall and DNS are put back
exactly as an ordinary ended session puts them back, and **your stop code is cleared**. You
will need to set a new one before your next session — a session cannot start without one.

**Cancelling throws away the time served.** A reset you cancel and start again begins at
zero. There is no way to keep a partial wait.

**Where the countdown lives:** `C:\ProgramData\Cloak\reset.json`. Deleting that file
*cancels* the reset and loses the time served — it does not end a session and it does not
undo anything on the machine. Nor can it be edited to finish early: the file is sealed, and
one whose contents have been changed reads as *no reset started at all*. A missing or
corrupt file fails safe in your favour; a forged one fails safe in the session's.

**If Cloak will not open at all, you do not need the reset.** Sections 2 to 4 put the
machine back without it, and they are much faster.

---

## 2. The easy way: the app tells you

If Cloak opens and shows **"Cloak could not finish putting your machine back"**, press
**Undo and restore** on that screen. It replays the record of what was changed and puts it
back. If it fails, it says why, and the same commands as section 4 are printed underneath
it.

---

## 3. `cloak-recover`

A separate program, installed alongside Cloak, that does the same job without the app or
the background service. Use it when Cloak will not open at all.

Open **PowerShell as administrator** — press Start, type `powershell`, right-click
**Windows PowerShell**, choose **Run as administrator** — then:

```powershell
cd "C:\Program Files\Cloak"
.\cloak-recover.exe
```

It prints a line per item and exits `0` when nothing is left behind.

```
Cloak recovery

 fixed  hosts file: removed 34 lines
 fixed  firewall rules: removed 7 rules from the Cloak group
  ok    DNS settings: the journal records no outstanding change

Nothing known to be left on this machine.
```

To see what it would do without changing anything:

```powershell
.\cloak-recover.exe --dry-run
```

**It will not guess at DNS.** If Cloak's record of your original DNS servers is gone,
`cloak-recover` says so and stops rather than setting DNS to "automatic" — that would be
the wrong answer on a work network or behind a VPN, and wrong without telling you. Section
5 covers setting it yourself.

**"Access is denied"** means the window is not elevated. Close it and open PowerShell again
with **Run as administrator**.

---

## 4. By hand, without Cloak at all

Use this if `cloak-recover` is missing, will not run, or reports a failure. These are
ordinary Windows commands; they work whether or not Cloak is installed.

In **PowerShell as administrator**:

### Firewall — do both lines

```powershell
Remove-NetFirewallRule -Group 'Cloak'
Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Allow
```

The second line is the one that matters most. Cloak's strongest levels set outbound traffic
to **Block** by default and then add rules permitting the applications you allowed. Removing
the rules without restoring the default leaves a machine that blocks everything.

`Remove-NetFirewallRule` printing "No MSFT_NetFirewallRule objects found" is fine — it means
there was nothing to remove.

### Hosts file

```powershell
notepad C:\Windows\System32\drivers\etc\hosts
```

Find the section fenced by these two lines and delete it, **including both fence lines**:

```
# >>> CLOAK SESSION <some-id> — DO NOT EDIT — auto-removed at 18:30 >>>
0.0.0.0 reddit.com
0.0.0.0 www.reddit.com
...
# <<< CLOAK SESSION <some-id> <<<
```

Leave everything outside those two lines exactly as it is. Save.

**If Notepad will not save** — "Access is denied" — the window is not elevated. Close it and
start again with `notepad` from an administrator PowerShell, not by double-clicking the file.

**If it still will not save**, something is holding the file open. Restart, then try again
before starting anything else.

### The blocked Windows pages

If a session was locked when things went wrong, Task Manager or the settings pages may still
be blocked. These undo it:

```powershell
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' -Name DisableTaskMgr -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer' -Name SettingsPageVisibility -ErrorAction SilentlyContinue
```

Sign out and back in, or restart, for them to take effect. Both are ordinary Windows policy
values; removing them is what Cloak itself does at the end of a session.

### The background task

Cloak keeps itself running across reboots with one Scheduled Task, not a Windows Service —
`Get-Service` will not show it. To stop and remove it by hand:

```powershell
schtasks /end /tn Cloak-Watchdog
schtasks /delete /tn Cloak-Watchdog /f
```

`schtasks /query /tn Cloak-Watchdog` confirms it is gone (it prints "The system cannot find
the file specified" once it is).

If anyone on the machine turned on Settings › Open Cloak when I sign in to Windows, there is
also one `Cloak-Interface-…` task per Windows account that did. It only opens the Cloak
window — nothing is blocked by it — and the uninstaller removes all of them. By hand:

```powershell
Get-ScheduledTask -TaskName 'Cloak-Interface-*' | Unregister-ScheduledTask -Confirm:$false
```

### The extension's bridge credentials

If you loaded the Cloak browser extension, it was given a token via a policy key. Removing
it stops the extension from being able to talk to any Cloak service at all:

```powershell
Remove-Item -Path 'HKLM:\SOFTWARE\Policies\Google\Chrome\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' -ErrorAction SilentlyContinue
Remove-Item -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Edge\3rdparty\extensions\oofiohagocannoldohlnjehecoekebkm\policy' -ErrorAction SilentlyContinue
```

### Check it worked

```powershell
Get-Content C:\Windows\System32\drivers\etc\hosts | Select-String CLOAK
Get-NetFirewallRule -Group 'Cloak'
Get-NetFirewallProfile -Profile Domain,Private,Public | Select-Object Name, DefaultOutboundAction
```

No output from the first two, and `Allow` on all three profiles, means the machine is clean.

---

## 5. DNS

Cloak changes DNS only at its stronger lockdown levels, and only to stop encrypted DNS being
used to route around the hosts file. To put it back:

**Settings → Network & Internet →** your adapter **→ Edit DNS server assignment → Automatic
(DHCP)**.

If you had your own DNS servers before — a corporate resolver, a Pi-hole, `1.1.1.1` — set
those back instead of Automatic. Cloak's record of what they were is in
`enforcement.journal` (section 7); look for the line with `"adapter":"dns"`.

Cloak also sets DNS-over-HTTPS to off in your browsers' policies. To re-enable it:

```powershell
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Google\Chrome' -Name DnsOverHttpsMode -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' -Name DnsOverHttpsMode -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\BraveSoftware\Brave' -Name DnsOverHttpsMode -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Mozilla\Firefox\DNSOverHTTPS' -Name Enabled -ErrorAction SilentlyContinue
```

Or turn it back on in the browser's own settings, which does the same thing.

During allowlist blocks Cloak also turns private browsing off (InPrivate in Edge, Incognito in
Chrome and Brave). If private windows are still unavailable after a block has ended:

```powershell
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Microsoft\Edge' -Name InPrivateModeAvailability -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\Google\Chrome' -Name IncognitoModeAvailability -ErrorAction SilentlyContinue
Remove-ItemProperty -Path 'HKLM:\SOFTWARE\Policies\BraveSoftware\Brave' -Name IncognitoModeAvailability -ErrorAction SilentlyContinue
```

If your organisation had set these values itself, the earlier values are in
`enforcement.journal` on the line with `"adapter":"incognito"`.

---

## 6. Safe Mode

Windows Safe Mode does not start Cloak's services. Booting into it gives you a machine with
no enforcement running at all, which is useful if something is going wrong every time the
service starts.

**Settings → System → Recovery → Advanced startup → Restart now**, then **Troubleshoot →
Advanced options → Startup Settings → Restart**, then press **4**.

Note what Safe Mode does and does not do:

- The services do not run, so nothing new is applied and nothing is closed.
- **The hosts file, the firewall rules and the blocked pages from the last session are still
  there.** They are settings on the machine, not something a running program maintains. Do
  section 4 while you are in Safe Mode.
- Booting back normally with the hosts file cleaned leaves the machine clean. Cloak reads
  its journal at startup, finds nothing outstanding, and starts idle.

**Safe Mode does not end a session, and it does not stop the 48-hour countdown.** The
countdown does not need Cloak to be running to keep going — time while the service is down
is credited when it comes back, up to the 24-hour limit in section 1. Safe Mode is for
getting a machine back, not for getting out of a session.

Cloak does not, and will not, prevent Safe Mode from working. Blocking it would make Cloak
malware.

---

## 7. Where things are

| What | Where |
|---|---|
| Program | `C:\Program Files\Cloak\` |
| The enforcement service | `C:\Program Files\Cloak\cloak-core.exe` |
| Keeps the service running across reboots | `C:\Program Files\Cloak\cloak-watchdog.exe` (as the `Cloak-Watchdog` Scheduled Task) |
| The recovery tool (section 3) | `C:\Program Files\Cloak\cloak-recover.exe` |
| Data | `C:\ProgramData\Cloak\` |
| Record of every change, newest last | `C:\ProgramData\Cloak\enforcement.journal` |
| Copy of your hosts file from before the session | `C:\ProgramData\Cloak\hosts.backup` |
| The 48-hour countdown | `C:\ProgramData\Cloak\reset.json` |
| Session state and history | `C:\ProgramData\Cloak\state\` |
| The IPC secret and seal key, DPAPI-wrapped at rest | `C:\ProgramData\Cloak\keys\` |

This build is **unsigned** — no code-signing certificate is configured yet. Windows SmartScreen
or Defender may warn on first install or first run of `Cloak.exe`, `cloak-core.exe`,
`cloak-watchdog.exe` or `cloak-recover.exe`. That is expected, not a sign anything is wrong: an
application that blocks Task Manager, its own installer and its own uninstaller is exactly the
profile those tools exist to flag, signed or not, and signing only clears the warning — it
would not change anything about what Cloak does.

`enforcement.journal` is plain text, one JSON object per line, deliberately **not**
encrypted — a record you cannot read during an emergency is not a record. Every line
beginning `{"op":"begin"` describes something that was changed and carries what it takes to
change it back; a matching `{"op":"complete"` line means it already has been.

`hosts.backup` is a copy of your hosts file as it was before the session started. If the
hosts file is beyond repairing by hand, copy this over it:

```powershell
Copy-Item "C:\ProgramData\Cloak\hosts.backup" C:\Windows\System32\drivers\etc\hosts -Force
```

Only do this if you have not edited your hosts file yourself since that session began —
anything you added would be lost.

`reset.json` is sealed and is kept deliberately *outside* `state\`, so that a corrupt or
unreadable session — the situation the reset exists for — cannot take the countdown down
with it. Section 1 explains what deleting it does.

The files under `state\` are sealed and cannot be read or edited by hand. Deleting that
folder erases your history and settings; it does **not** undo anything on the machine, so it
is never a recovery step, and it does **not** end a session or shorten a reset.

---

## 8. Removing Cloak entirely

Uninstall from **Settings → Apps → Installed apps → Cloak → Uninstall**. The uninstaller
restores everything before it removes any files, and refuses to finish quietly if it cannot
— it will tell you what is left.

**While a session is locked, the uninstaller is refused.** That is deliberate, and it is the
one promise in this document that got narrower rather than wider: uninstalling used to be a
way out of a session, and a way out that takes thirty seconds is not a commitment. End the
session first — with your stop code, or with the 48-hour reset — and then uninstall. If you
need the machine back *now* and cannot wait, sections 3 and 4 undo every change Cloak has
made without uninstalling anything.

If Cloak has already been deleted and the machine is still restricted, section 4 is the
answer. Those commands do not need Cloak to exist.
