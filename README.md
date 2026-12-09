<p align="center">
  <img src="docs/images/logo.png" width="96" alt="Cloak logo">
</p>

<h1 align="center">Cloak</h1>

<p align="center">
  <b>Lock your Windows PC into focus.</b><br>
  Block distracting websites and apps for as long as you choose — and make it genuinely hard to quit early.<br>
  Free, local, no account, no cloud.
</p>

<p align="center">
  <a href="https://github.com/ayuschmishra/cloak/releases"><b>⬇ Download Cloak for Windows</b></a>
  &nbsp;·&nbsp; <a href="#install">How to install</a>
  &nbsp;·&nbsp; <a href="docs/media/cloak-demo.mp4">Watch the 1-minute demo</a>
</p>

<p align="center">
  <a href="docs/media/cloak-demo.mp4">
    <img src="docs/media/cloak-demo.webp" width="860" alt="A one-minute silent tour of Cloak: blocks, lockdown levels, starting a locked session, the stop code, focus sessions, statistics and settings">
  </a>
</p>

---

## Contents

- [What Cloak is](#what-cloak-is)
- [Is it safe?](#is-it-safe)
- [Install](#install)
- [Using Cloak, step by step](#using-cloak-step-by-step)
  - [1. Make a block](#1-make-a-block)
  - [2. Set a stop code](#2-set-a-stop-code)
  - [3. Start a session](#3-start-a-session)
  - [4. Ending a session](#4-ending-a-session)
  - [Focus session (timer, goals, tasks, music)](#focus-session)
  - [Statistics](#statistics)
  - [Settings](#settings)
- [Questions people ask](#questions-people-ask)
- [For technical users](#for-technical-users)
- [If something goes wrong](#if-something-goes-wrong)
- [For developers](#for-developers)

---

## What Cloak is

Cloak is a desktop app for Windows 10 and 11 that helps you focus by **taking distractions
away for a set time**. You decide what to block (YouTube, Instagram, games, a chat app — anything),
how long for, and how strict to be. Then you start a session and Cloak holds you to it.

What makes it different from a website blocker in your browser:

- **It works across the whole computer**, not just one browser. Blocked sites stay blocked in
  every browser, and blocked apps are closed if you open them.
- **It is hard to cheat on purpose.** While a session is locked, closing Cloak, restarting the
  PC or changing the clock does not end it. The only ways out are your stop code or a 48-hour
  reset (more on both below).
- **Everything stays on your computer.** No account, no sign-in, no data sent anywhere, no
  subscription.

What you see:

| | |
| --- | --- |
| **Dashboard** — what's running, what's next today, and how today went. | **Blocks** — your saved lists of sites and apps, each with its own rules and schedule. |
| <img src="docs/images/dashboard.png" alt="Dashboard"> | <img src="docs/images/blocks.png" alt="Blocks"> |
| **Focus session** — a simple focus timer with a daily goal, a task list and a music shortcut. | **Statistics** — where your time went, by day and by block. |
| <img src="docs/images/focus-session.png" alt="Focus session"> | <img src="docs/images/statistics.png" alt="Statistics"> |

---

## Is it safe?

Yes — Cloak is built so that you can **never be locked out of your own computer**.

- **It never touches your Windows password, your account or your files.** It blocks network
  destinations and closes apps. That's all.
- **Windows Safe Mode always works.** Cloak doesn't run there and never tries to stop you
  booting into it.
- **There is always a way out of a session:** your stop code, or the 48-hour reset, which needs
  nothing from you — no code, no password.
- **Everything it changes is written down first and put back** when the session ends: the
  Windows `hosts` file, a few Windows Firewall rules, and (in Strict mode) a handful of Windows
  policy settings such as Task Manager. Nothing is hidden.
- **No antivirus tricks, no drivers, no hiding.** Only ordinary, documented Windows features.

If anything ever goes wrong, [docs/RECOVERY.md](docs/RECOVERY.md) explains, step by step, how to
put your machine back by hand — even without Cloak installed. It's worth printing.

---

## Install

> **Cloak v0.1.0 is out as a pre-release.** It works and has been tested, and the final
> round of checks on a clean Windows install is still running. Download it from the
> [Releases page](https://github.com/ayuschmishra/cloak/releases). Pre-releases are listed
> there but not in the repository's sidebar.

**Download** from the [latest release](https://github.com/ayuschmishra/cloak/releases), under
**Assets**:

- **`Cloak-Setup-0.1.0.exe`**: the app. This is the one you need.
- **`Cloak-Extension-1.0.1.zip`**: the browser extension for Chrome and Edge. It is optional,
  but it is what lets Cloak allow single pages, filter YouTube and show its own blocked page.

The installer isn't code-signed yet, so Windows SmartScreen may say it "protected your PC".
Click **More info**, then **Run anyway**.

1. Run **`Cloak-Setup-0.1.0.exe`**. Windows will ask for permission — Cloak needs administrator rights
   because blocking sites for the whole computer means editing system settings.
2. Choose where to install and finish the wizard. Cloak starts and puts an icon in the system
   tray (by the clock).
3. That's it. Open Cloak from the Start menu or the tray icon any time.

**To uninstall**, use *Settings → Apps → Cloak → Uninstall* like any other program. Uninstalling
is refused while a session is locked; end the session first.

**To add the browser extension** (Chrome or Edge, version 120 or later):

1. Unzip `Cloak-Extension-1.0.1.zip` into a folder you'll keep. The browser loads it from there.
2. Open `chrome://extensions` (or `edge://extensions`) and switch on **Developer mode**.
3. Click **Load unpacked** and choose the unzipped folder.

The extension only filters while a Cloak session is running. When it blocks a page, you'll see
Cloak's mascot and a **Close this tab** button.

---

## Using Cloak, step by step

### 1. Make a block

A **block** is a saved set of rules — for example *Study* or *Deep Work*.

1. Open **Blocks** in the sidebar and press **New block**.
2. Give it a name and add what to block:
   - **Websites** — type a site such as `youtube.com`. Everything under it is blocked.
   - **Exceptions** — sites that stay allowed even inside a blocked one.
   - **Apps** — pick programs (games, Discord, Steam…) to close while the block runs.
3. Choose how strict it is:
   - **Light** blocks websites only.
   - **Strict** also blocks apps, and closes Task Manager and a few Windows settings pages so
     the block is hard to get around.
4. Optional: **breaks** (earned rest time during a long session) and a **schedule** (run it
   automatically, e.g. weekdays 9–12).
5. Save.

<img src="docs/images/blocks.png" width="760" alt="The Blocks screen">

### 2. Set a stop code

Go to **Settings → Stop code** and choose a PIN or passphrase. This is how you end a session
early on purpose. Pick something you'll remember — but that's a little annoying to type, so it
stops you in a weak moment.

<img src="docs/images/stop-code.png" width="760" alt="Setting a stop code">

### 3. Start a session

On **Blocks**, press **Start** on a block and pick how long (for example 50 minutes or 2 hours).
From now until the time runs out:

- the sites and apps in that block are blocked,
- the **Dashboard** shows the block, the time left and when it ends,
- closing the Cloak window or restarting the PC **does not** end it.

### 4. Ending a session

- **It ends by itself** when the time is up. Everything is unblocked automatically.
- **End early with your stop code:** on the Dashboard press **End with your PIN** and type it.
  A few wrong tries in a row make you wait a little (never more than a minute).
- **Forgot your stop code?** Use the **48-hour reset**. Start it, and after 48 hours Cloak ends
  the session, lifts every block and clears your stop code. You can cancel it any time.

<img src="docs/images/reset.png" width="620" alt="The 48-hour reset">

### Focus session

The **Focus session** tab is a plain focus timer, like the one in the Windows Clock app. It
**doesn't block anything** — use it on its own, or alongside a block.

- **Pick a length** and press **Start focus session**. Pause, resume or reset any time.
- **⋯ → Show time remaining** — turn it off to see a calm little plant instead of the countdown.
- **Keep on top** (the icon in the top-right corner) shrinks the timer into a small window that
  floats above everything in the corner of your screen. Drag it anywhere.
- **Daily progress** shows yesterday's minutes, your daily goal (change it with the pencil) and
  your streak of days you hit the goal.
- **Tasks** — jot down what you'll work on and tick it off.
- **Music** — pick **Spotify** or **YouTube Music** and open it in one click. (If a running block
  blocks those sites, the block still wins.)

<p>
  <img src="docs/images/focus-session.png" width="640" alt="Focus session">
  <img src="docs/images/keep-on-top.png" width="220" alt="The keep-on-top timer window">
</p>

### Statistics

**Statistics** shows your focused time per day, split by block in each block's colour, how
sessions ended, and where the time went. There are also tabs for time spent on **websites** and
**apps**. You can export your history as a CSV file.

### Settings

- **Preferences** — open Cloak at sign-in, keep it in the notification area, first day of the week.
- **Notifications** — what Cloak tells you about, and when.
- **Stop code** — set, change or remove it (not while a session is locked).
- **Recovery** — the 48-hour reset and recovery tools.

---

## Questions people ask

**Can I really not get out?**
You can — that's the point of the stop code and the 48-hour reset. What you *can't* do is get out
*on impulse* by closing the app, restarting or changing the clock.

**Does it work in every browser?**
Website blocking works for the whole computer, in every browser. Blocking whole apps needs
**Strict** mode.

**Does Cloak collect my data?**
No. Everything — your blocks, your history, your stats — stays in files on your PC.

**What if my PC is shut down during a session?**
The session is still there when Windows starts again — Cloak starts with Windows and picks it
back up. Restarting is not a way out.

**Is the Focus session timer the same as a block?**
No. A block locks things; the Focus session timer is only a timer. Use them together if you like.

---

## For technical users

**How blocking works.** A session combines five Windows mechanisms: the `hosts` file (domains),
Windows Firewall rules (programs), DNS settings (closing routes around the hosts file), process
control (closing apps), and — in Strict mode — documented policy settings for Task Manager, the
installer/uninstaller and the time and account settings pages. Exactly what each layer does and
doesn't catch is in **[docs/ENFORCEMENT.md](docs/ENFORCEMENT.md)**.

**What runs.**
- `Cloak.exe` — the desktop app (Electron + React).
- **Cloak service** — runs elevated and applies or removes the rules; it is what keeps a session
  alive when the app is closed.
- **Watchdog** — restarts the service if it's killed during a session.
- `cloak-recover.exe` — a standalone tool that restores everything from Cloak's journal.

**What it changes on disk.** The `hosts` file, firewall rules prefixed for Cloak, per-adapter DNS
(Strict), and a few `HKLM` / `HKCU` policy values. Every change is journaled before it is made and
reversed from the journal when the session ends.

**Clock tampering.** Session time is measured on a monotonic clock, so changing the Windows time
doesn't shorten a session.

### Build the installer

Requires Windows 10/11, [Node.js](https://nodejs.org) 20.11 or later, and Git.

```powershell
git clone https://github.com/ayuschmishra/cloak.git
cd cloak
npm ci
npm run dist:win
```

`npm run dist:win` runs every step in order: the TypeScript build, the service executables, the
installer's setup scripts, the extension, the interface, and finally the installer itself.

The installer is written to `packages\ui\release\Cloak Setup <version>.exe`.

---

## If something goes wrong

**[docs/RECOVERY.md](docs/RECOVERY.md)** — what to do if the app won't start, a session won't
end, or the internet stays blocked after a session. Sections 3 and 4 work even if Cloak has been
deleted.

---

## For developers

Everything about the code — layout, setup, scripts, tests, the design rules the code follows and
how to cut a release — is in **[docs/DEVELOPER.md](docs/DEVELOPER.md)**.

More reading:

- [docs/ENFORCEMENT.md](docs/ENFORCEMENT.md) — what each enforcement layer actually does
- [docs/RECOVERY.md](docs/RECOVERY.md) — getting a machine back by hand
- [docs/HANDOFF.md](docs/HANDOFF.md) — project history and current status
- [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md) — the phased build plan
