# Cold Turkey and Cloak — what's done and what's left

Updated 17 October 2026.

This lists every feature of Cold Turkey Blocker — taken from the copy installed on this computer,
by reading its screens and settings — and says what Cloak has for each one. No Cold Turkey code
was copied.

**The end of this document** has the three things you asked for: the decisions you need to
make, how far we've got, and what's left.

## Words used in this document

| Word               | Meaning                                                                                                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Profile**        | Cloak's name for what Cold Turkey calls a _block_: a set of rules saying which websites and apps are blocked.                                                                                                |
| **Session**        | A profile that is running. While it runs it is _locked_: it can't be edited or switched off.                                                                                                                 |
| **Stop code**      | A PIN or passphrase you set beforehand. Typing it ends a session early. It is Cloak's version of Cold Turkey's password lock.                                                                                |
| **48-hour reset**  | Cloak's way out if you forget your stop code. Start it any time; after 48 hours the session ends and everything is unblocked. Cold Turkey has nothing like it.                                               |
| **Lockdown level** | How strict a profile is. **Light** blocks the sites you list. **Strict** blocks every site and app you haven't allowed, and also blocks things like Task Manager. **Maximum** is Strict plus blocking VPNs. |
| **Extension**      | Cloak's add-on for your web browser. It is what blocks single pages, searches and exceptions.                                                                                                                |

## How to read the tables

| Mark                 | Means                                                                                  |
| -------------------- | -------------------------------------------------------------------------------------- |
| ✅ Done              | Works in Cloak today.                                                                  |
| ◐ Partly             | Some of it works. The note says what is missing.                                       |
| ❌ Not built yet     | Planned. No decision needed — it just needs building.                                  |
| ❓ Your decision     | Needs your answer first. See **Decisions you need to make** near the end.              |
| ➖ Not planned       | Doesn't fit Cloak, for example Cold Turkey's paid licence.                             |

## 1. Blocking websites

| Cold Turkey                                                | Cloak            | Notes                                                                                                                                                                       |
| ---------------------------------------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A list of websites to block                                | ✅ Done          | Websites screen › Blocked.                                                                                                                                                  |
| Exceptions: allow one page inside a blocked site           | ✅ Done          | Websites › _Pages, searches and exceptions_ › Allow. At Light, block the site with a page rule there, not in the Blocked list — the screen tells you when an exception can't open. |
| Block one page or path, such as `reddit.com/r/funny/*`     | ✅ Done          | Same card, _Page or path_.                                                                                                                                                  |
| Block searches containing a word                           | ✅ Done          | Same card, _Search contains_.                                                                                                                                               |
| Block any web address containing a word                    | ✅ Done          | Same card, _URL contains_.                                                                                                                                                  |
| Block all adult websites                                   | ◐ Partly         | One button: Cloak's list of adult sites plus every `.xxx` site. Cold Turkey also catches sites that label themselves as adult; Cloak can't.                                  |
| Block the entire internet, allowing only exceptions        | ✅ Done          | One button at Light. Strict already blocks every site you haven't allowed.                                                                                                  |
| Ready-made lists (social media, news, games and so on)     | ✅ Done          | Cloak now has 17 lists, including dating, proxies and search engines. Search engines are pinned to their search page, so the list doesn't also take out Gmail or Drive.      |
| Import sites from a text file                              | ✅ Done          | _Import .txt_ on Allowed and Blocked, up to 5,000 at a time.                                                                                                                |
| Copy sites from another block                              | ✅ Done          | Websites › _Copy sites from another profile_. It only adds — sites, categories and page rules — and never removes what's already there.                                     |

## 2. Blocking apps

| Cold Turkey                                     | Cloak            | Notes                                                                        |
| ----------------------------------------------- | ---------------- | ---------------------------------------------------------------------------- |
| Block an app by its program file (`.exe`)       | ✅ Done          | Applications screen.                                                         |
| Ready-made app lists                            | ✅ Done          | Quick-add groups: writing and notes, development, study, meetings and more.  |
| Refuse to block Windows' own vital programs     | ✅ Done          |                                                                              |
| Close a blocked app, or only minimise it        | ✅ Done          | Applications › Behaviour › _When a blocked app opens_: Force close or Minimise.|
| Block every app in a folder                     | ✅ Done          | A path ending in `\` in the Blocked list blocks everything in that folder.    |
| Block a Microsoft Store app                     | ◐ Partly         | One button blocks the Microsoft Store app itself, so it closes and no new apps install. Picking an arbitrary Store app by name isn't built. |
| Block windows by their title, such as `*YouTube*` | ✅ Done        | Applications › _Blocked windows_. Matches one window, closes or minimises it, and never touches a protected program. |
| Import or export a list of apps                 | ✅ Done          | Applications › Blocked applications › _Import .txt_ / _Export_.               |

## 3. Blocks, schedules and starting by themselves

| Cold Turkey                                                    | Cloak            | Notes                                                                                                  |
| -------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------ |
| Website-and-app blocks                                         | ✅ Done          | Called profiles in Cloak (Profiles screen).                                                            |
| Rename, copy and delete blocks                                 | ✅ Done          | Profiles screen. The built-in profiles can't be deleted, and nothing can be changed during a session.  |
| Export blocks and import them on another computer              | ✅ Done          | Profiles › Export / Import.                                                                            |
| Block now, or on a weekly schedule                             | ✅ Done          | _Start Focus_ starts one now; the Schedule screen repeats one every week.                              |
| Start once, at a chosen date and time                          | ✅ Done          | Schedule › New block › _One time_.                                                                     |
| Start when you sign in to Windows, or when the computer wakes  | ✅ Done          | Schedule › _When I sign in_. The Cloak service starts it, so it works with the window closed.          |
| Start when the next scheduled block begins                     | ✅ Done          | That is what a schedule does.                                                                          |
| Warn a few minutes before a scheduled start                    | ✅ Done          | Settings › Notifications.                                                                              |
| Lock a future start so it can't be cancelled before it begins  | ❓ Your decision | Today you can change or delete a schedule any time before it starts. Decision 4.                       |
| Several blocks running at the same time                        | ❓ Your decision | Cloak runs one session at a time. Decision 1.                                                          |
| Lock every block at once                                       | ❓ Your decision | Goes with running several blocks at the same time. Decision 1.                                         |
| A block that applies only to some Windows accounts             | ❓ Your decision | Cloak's blocks cover everyone who uses the computer. Decision 6.                                       |

## 4. Locks: how hard it is to stop a running block

| Cold Turkey                                                               | Cloak            | Notes                                                                                                                                  |
| ------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Password lock                                                             | ✅ Done          | Your stop code (Settings). Every session uses it today.                                                                                |
| Timer lock: no way to stop it until its time is up                        | ✅ Done          | Profiles › Lock › _Timer_. The 48-hour reset is still the way out if you lock yourself out.                                            |
| Delay lock: stopping only takes effect after a wait                       | ✅ Done          | Profiles › Lock › _Delay_, a wait of 1 minute to 12 hours.                                                                             |
| Time-range lock: it can be stopped only at certain hours                  | ✅ Done          | Profiles › Lock › _Time window_, by day and hour.                                                                                      |
| Schedule lock: it can't be stopped during, or shortly before, a scheduled block | ✅ Done     | Profiles › Lock › _Protected block_, with a lead time you choose from 15 minutes to a day — exactly Cold Turkey's range.               |
| Make a running block stricter, such as adding sites while it's locked     | ◐ Partly         | Cloak freezes a running session completely. Like Cold Turkey you can't loosen it; unlike Cold Turkey you can't tighten it either.       |
| Location lock: locked only when on certain Wi-Fi networks                 | ❌ Not built yet |                                                                                                                                        |
| Random-text lock: type a long random text to stop it                      | ❓ Your decision | You put this off on 20 September. Decision 5.                                                                                          |
| Restart lock: locked until the computer restarts                          | ❓ Your decision | You put this off on 20 September. Decision 5.                                                                                          |

## 5. Breaks

| Cold Turkey                                              | Cloak            | Notes                                                                                                                                           |
| -------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Pomodoro: work, then a break, and repeat                 | ✅ Done          | Profiles › Breaks.                                                                                                                              |
| Wait before a break starts                               | ✅ Done          | Profiles › Breaks.                                                                                                                              |
| Type a random text before a break starts                 | ✅ Done          | Profiles › Breaks.                                                                                                                              |
| Breaks that really unblock                               | ✅ Done          | One switch. Protections such as the Task Manager block stay on during a break.                                                                 |
| Allowance: a set amount of break time                    | ◐ Partly         | Per session, or refilling over a rolling window. Not yet per day, week or month.                                                               |
| Reward: earn break time by working                       | ◐ Partly         | Earned by working; unused reward runs out after a while. Cold Turkey can also reward time away from the computer and start fresh each day, week or month. |
| Sessions: a number of breaks                             | ◐ Partly         | A set number of breaks of a set length, per session. Cold Turkey's refill over a rolling window.                                                |
| A running block's breaks can only be made stricter       | ◐ Partly         | Frozen completely during a session, as in section 4.                                                                                            |
| An _Unblock_ button on the block page that starts a break | ❌ Not built yet | Breaks start from the Cloak window.                                                                                                            |
| Count background tabs and apps against your allowance    | ❌ Not built yet |                                                                                                                                                 |

## 6. Blocking the whole computer ("device blocks")

| Cold Turkey                                                                                                                                                                       | Cloak            | Notes                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------- |
| Block the computer until a set time by locking the screen, signing out or shutting down — including "use it for 10 minutes, then block", a hidden end time, and a tray menu entry | ❓ Your decision | Clashes with Cloak's promise never to lock you out of your own computer. Decision 2. |

## 7. Stopping a block being got around

| Cold Turkey                                                   | Cloak            | Notes                                                                                          |
| ------------------------------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| Refuse to uninstall during a locked block                     | ✅ Done          | At every lockdown level.                                                                       |
| Block Task Manager during a block                             | ✅ Done          | Strict and Maximum.                                                                            |
| Block the Windows clock settings                              | ✅ Done          | Strict and Maximum.                                                                            |
| Block the Windows account settings                            | ✅ Done          | Strict and Maximum.                                                                            |
| Block the app's own installer                                 | ✅ Done          | Strict and Maximum.                                                                            |
| Block browsers that can't be filtered                         | ✅ Done          | Strict and Maximum: Cloak blocks harder while one is open, and may close it.                   |
| Block harder if the browser extension is switched off         | ✅ Done          | Strict and Maximum: after 60 seconds without the extension, and Cloak may close the browser.   |
| Switch each of these protections on or off separately         | ◐ Partly         | In Cloak they all come on with the Strict level, not one by one.                               |
| Choose how many seconds you get to switch the extension back on | ◐ Partly       | Fixed at 60 seconds.                                                                           |
| Block pages in background tabs, and embedded content          | ◐ Partly         | The extension blocks pages as they open; Cold Turkey's separate switches for these aren't there. |
| Force the extension's browser permissions; allow it on file links | ❌ Not built yet |                                                                                            |
| Block the browser's split view; hide the _Unblock_ button     | ❌ Not built yet |                                                                                                |

## 8. Statistics

| Cold Turkey                                                                            | Cloak    | Notes                                                                       |
| -------------------------------------------------------------------------------------- | -------- | --------------------------------------------------------------------------- |
| Time spent with blocks running, day by day                                             | ✅ Done  | Statistics screen.                                                          |
| Number of blocked attempts                                                             | ✅ Done  | Statistics screen.                                                          |
| Time per website: top 5, top 10, all, and a search box                                 | ✅ Done  | Statistics › Websites.                                                      |
| Date ranges: this or last week, this or last month, last 7 or 30 days, chosen dates    | ✅ Done  | Buttons at the top of the Statistics screen. Every number follows them.     |
| Export to a spreadsheet (CSV)                                                          | ✅ Done  | Sessions, and website and app time, for the chosen dates.                   |
| Delete statistics                                                                      | ✅ Done  | Deletes website and app time. Your session history is kept.                 |
| Kept only on this computer                                                             | ✅ Done  |                                                                             |
| Time per app: search by file name or window title                                      | ◐ Partly | Statistics › Apps, by file name. Cloak doesn't record window titles.        |
| Turn statistics on or off; include incognito windows                                   | ◐ Partly | Always on, but recorded only during sessions. No on/off switch yet.         |

## 9. Notifications

All are in Settings › Notifications, each with its own on/off switch. They come from the Cloak
window, so none appear while Cloak is fully closed — keeping it in the tray is enough.

| Cold Turkey                                                        | Cloak   | Notes                                         |
| ------------------------------------------------------------------ | ------- | --------------------------------------------- |
| An app was blocked                                                 | ✅ Done | At most once a minute for the same app.       |
| A block started by itself (a schedule, signing in, waking)         | ✅ Done |                                               |
| A block ended, including when a timer or delay runs out            | ✅ Done |                                               |
| A warning before a scheduled block starts, minutes of your choice  | ✅ Done |                                               |
| A break started, ended, became available, or is about to end       | ✅ Done |                                               |
| Your break time ran out                                            | ✅ Done |                                               |
| A time-range lock opened or closed                                 | ✅ Done |                                               |
| A pop-up window for breaks and warnings                            | ✅ Done | _Bring the Cloak window forward_.             |
| Help when notifications don't appear                               | ✅ Done | Tips under the switches.                      |

## 10. App settings and the dashboard

| Cold Turkey                                                 | Cloak          | Notes                                                                             |
| ----------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------- |
| Theme: follow Windows, light or dark                        | ✅ Done        | Settings › Display.                                                               |
| 24-hour time                                                | ✅ Done        | Settings › Display. Notifications follow it too.                                  |
| First day of the week: Saturday, Sunday or Monday           | ✅ Done        | Settings › Display.                                                               |
| Keep the app in the tray when the window is closed          | ✅ Done        | Settings › Startup and window.                                                    |
| Open the app when you sign in; start it in the tray         | ✅ Done        | Settings › Startup and window. Only in the installed app, not in a test copy.     |
| Hints: extension missing, no lock set, empty schedule       | ✅ Done        | On the Dashboard. Each can be switched off in Settings › Dashboard hints.         |
| "Checking extensions" / "Fix extensions"                    | ✅ Done        | The extension badge at the top of every screen.                                   |
| Dashboard: what's running, today's blocks, a summary        | ✅ Done        |                                                                                   |
| Settings locked while a block is locked                     | ✅ Done        |                                                                                   |
| Check for updates inside the app                            | ➖ Not planned | Cloak doesn't go online. You install new versions yourself.                       |

## 11. Settings password

| Cold Turkey                                                                                     | Cloak            | Notes                                                    |
| ----------------------------------------------------------------------------------------------- | ---------------- | -------------------------------------------------------- |
| A password to open the app or some of its screens, which can also end or lock every block       | ❓ Your decision | Your stop code already ends a session. Decision 3.       |

## 12. Browsers

| Cold Turkey                                         | Cloak            | Notes                                                                                                                                                       |
| --------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Works in Chrome, Edge and Brave                     | ✅ Done          | Cloak's browser extension.                                                                                                                                  |
| Covers incognito windows                            | ✅ Done          | Allow the extension in incognito. At Strict, Cloak blocks harder if it isn't allowed.                                                                       |
| Works in Firefox, Opera, Vivaldi, Arc and others    | ❌ Not built yet | Cloak's extension is made for Chrome, Edge and Brave. Cloak treats other browsers as unfiltered and, at Strict, blocks harder while they're open.           |

## 13. Cold Turkey's paid parts

| Cold Turkey                                   | Cloak          | Notes                              |
| --------------------------------------------- | -------------- | ---------------------------------- |
| Pro licence, free trial, product keys         | ➖ Not planned | Cloak has no paid version.         |
| "Pause for a Cause": donate to take a break   | ➖ Not planned | Needs payments. Cloak takes none.  |

## What Cloak has that Cold Turkey doesn't

- **The 48-hour reset.** A way out that always works, even if you forget your stop code. It needs
  no code and finishes by itself.
- **Safe Mode is never blocked.** Cloak doesn't run in Windows Safe Mode, so you can always use it
  to remove Cloak's changes by hand (steps in `docs/RECOVERY.md`).
- **YouTube Fortress.** Allow only the channels, videos and playlists you choose, and hide Shorts,
  the home feed, recommendations and comments.
- **A repair tool** (`cloak-recover.exe`) that undoes anything Cloak changed if something goes
  wrong.

---

## Decisions you need to make

There are six. Each says what it is, why it needs you, and what I suggest. A one-line answer for
each is enough, such as "1: keep one at a time".

**1. Several blocks running at the same time** (and _lock every block at once_). Cloak runs one
session at a time today.

- (a) Keep one at a time.
- (b) Build it. This is the biggest change on the list: it touches the Cloak service and nearly
  every screen.
- _Suggestion:_ (a) for now. Profiles and schedules cover most needs. Come back to it once
  everything else is done.

**2. Blocking the whole computer** (device blocks: lock the screen, sign out or shut down). This
clashes with Cloak's promise that it will never lock you out of your own computer: while it was
on, you couldn't open Cloak to use your stop code or the 48-hour reset.

- (a) Leave it out.
- (b) Build a limited version with rules you set — for example a maximum length, and a way to
  reach the 48-hour reset.
- _Suggestion:_ (a).

**3. A settings password** — needed to open Cloak or some of its screens. In Cold Turkey it can
also end or lock every block; Cloak's stop code already ends a session.

- (a) Leave it out.
- (b) Add a password that guards Settings, Profiles and Schedule only. The stop code and the
  48-hour reset would still work without it.
- _Suggestion:_ (b) if someone else uses this computer and might change your rules; otherwise (a).

**4. Locking a future start**, so a schedule or a sign-in start can't be cancelled before it
begins.

- (a) Keep it as now: you can change it any time before it starts.
- (b) Add a "lock until it starts" option. The 48-hour reset would still release it.
- _Suggestion:_ (b). It's small.

**5. The random-text lock and the restart lock**, which you put off on 20 September.

- (a) Build both.
- (b) Build only the random-text lock.
- (c) Keep waiting.
- _Suggestion:_ (b). It's the more useful of the two; the restart lock can follow later.

**6. Blocks for only some Windows accounts.** Cloak's blocks cover everyone who uses this
computer.

- (a) Keep whole-computer blocks.
- (b) Build blocks per account. It's a big change to how blocking works underneath.
- _Suggestion:_ (a), unless other people share this computer.

## How far we've reached

Of the 96 Cold Turkey features in the tables above:

| Mark             | Features | Share                                     |
| ---------------- | -------- | ----------------------------------------- |
| ✅ Done          | 67       | about 7 in 10                             |
| ◐ Partly         | 12       | about 1 in 10                             |
| ❌ Not built yet | 6        | under 1 in 10                             |
| ❓ Your decision | 8        | all covered by the 6 decisions above      |
| ➖ Not planned   | 3        | Cold Turkey's paid parts and its updater  |

In plain terms: the everyday parts of Cold Turkey are in Cloak — blocking websites and apps,
exceptions, schedules, breaks, locks, the protections against getting round a block, statistics,
notifications and settings. What's missing is mainly browsers other than Chrome, Edge and Brave,
a handful of smaller break and protection options, and the six decisions above.

**What was added, on 17–18 October 2026**, on top of what Cloak already had (profiles, sessions, the
stop code, the 48-hour reset, schedules, the browser extension and YouTube Fortress, the
protections in section 7, recording statistics, and the installer):

| Batch | Added                                                                                                                                                   |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | Theme; 24-hour time; exporting session history.                                                                                                        |
| 2     | Page, search and exception rules; the adult-sites and whole-internet buttons; importing sites from a text file; the full break editor.                  |
| 3     | Notifications; opening at sign-in and the tray options; dashboard hints; the extension badge.                                                           |
| 4     | Statistics date ranges; website and app time; spreadsheet export; deleting statistics; first day of the week; one-time blocks; starting at sign-in or on waking. |
| 5     | Minimise-or-close for blocked apps; blocking a window by its title; folder and Microsoft-Store blocks; app-list import/export; the lock-type screen (timer, delay, time window, protected block); dating, proxies and search-engine site lists; copying sites between profiles. |
| 5f    | A chosen lead time (15 min–1 day) for the protected-block lock; blocking the Microsoft Store now closes the whole Store app so no new apps install. |

**What has been checked:**

- All 2,124 automated tests pass, and every screen was checked at ten window widths.
- **Not yet tried on a real installed copy of Cloak:** opening at sign-in, Windows notifications,
  a session starting at sign-in or on waking, the uninstaller's clean-up, and exceptions in a real
  browser. The steps are Checks 1–7 in `tests/phase14/WINDOWS.md`. Use a spare computer or a
  virtual machine if you can.
- To use the new features on this computer, build and install a new copy. The steps are at the
  top of that same file.

## What's left

Done since this list was last written: the lock-type screen and its chosen lead time; the app
rules (window title, folder, Microsoft Store — which now closes the whole Store app);
minimise-or-close; app-list import/export; the dating, proxies and search-engine lists; and
copying sites between profiles.

You have now decided the rest. You said **no** to: the Wi-Fi location lock; a reward for time away
from the computer; an _Unblock_ button on the block page (Cold Turkey does have one — noted, so you
can change your mind); and extra tightening of a running session.

What you asked for, still to build, in the order I suggest:

1. **Custom lock-screen quotes.** Instead of the fixed "Not part of this session" on a blocked
   tab, your own messages, with several shuffled at random. _(Spans the app and the browser
   extension.)_
2. **An on/off switch for collecting statistics.**
3. **Extension grace time**, set to one minute.
4. **A manual reset for break allowances** — no automatic daily or weekly reset; a button you press
   when you choose.
5. **Switch each protection on or off separately**, as Cold Turkey's toggles do.
6. **Count background tabs and apps** against a break allowance.
7. **Pick an arbitrary Microsoft Store app** by name (today one button blocks the whole Store).
8. **Firefox and other browsers.** The biggest item — Firefox needs a separate extension.
9. **The real-computer checks** for everything already built (see _How far we've reached_).
