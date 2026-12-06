# Cloak — context handoff

Everything a fresh session needs to pick this up. Written after Phase 4 passed on Windows.

Companion document: `docs/DEVELOPMENT_PLAN.md` holds the full phase-by-phase spec, the
progress table and the complete bug ledger. This file is the orientation; that one is the
detail.

---

## 1. What Cloak is

A local-first Windows desktop app that locks the machine into a chosen work policy for a set
duration. Website allowlist, application control, YouTube restrictions, three lockdown levels,
and two ways out: a stop code the user sets in advance, and underneath it a fixed 48-hour
master reset that is always available and cannot be shortened.

The original specification is the project doc **"Cloak — Final Product Blueprint"**. Read it
before making product decisions; this document covers *state*, not intent.

**Code lives at** `C:\Users\ASUS\Downloads\Cloak_v1` on Ayush's Windows machine.

**Stack** (all chosen by Ayush): Electron + React + TypeScript, npm workspaces, admin-level
enforcement for V1 (hosts file + Windows Firewall + DNS + process control, accepting UAC).

---

## 2. How the work actually happens

This matters more than anything else in this document, because it is not obvious and it is
the thing a new session will get wrong.

**Builds and tests run in the Claude cloud container, not on the Windows machine.** `npm
install` stalls on the device bridge, so the whole edit/test loop happens in the container at
`/home/claude/cloak`, and source is synced to Windows with `device_commit_files`.

**The Windows machine is the only place enforcement can be verified.** Ayush runs one command
per phase and pastes the output back:

```
cd C:\Users\ASUS\Downloads\Cloak_v1
npm run verify:phase4        # elevated terminal — it edits hosts, firewall and DNS
```

**Sync method that works:** checksum both trees, commit only what differs.

```bash
# on the device (a Linux VM with the folder mounted, NOT Windows itself).
# Write the manifest to $HOME, OUTSIDE mnt/ — a scratch file inside the repo
# shows up in Ayush's folder and has to be cleaned up afterwards.
cd "$HOME/mnt/Cloak_v1" && find . -type f \
  -not -path './node_modules/*' -not -path './coverage/*' \
  -not -path './packages/*/dist/*' -not -path './packages/ui/preview/*' \
  -not -path './Claude outputs/*' -not -name 'phase?_result.txt' \
  -not -name 'package-lock.json' -not -name '*.tsbuildinfo' \
  | sed 's|^\./||' | sort | while read -r f; do
      printf '%s  %s\n' "$(md5sum "$f" | cut -c1-32)" "$f"
    done > "$HOME/manifest.txt"
```

Then compare aggregates, not lines. `md5sum < manifest.txt` on each side; if they differ,
re-aggregate per directory, then per subdirectory, until the differing files are named. A
whole-tree diff costs one round trip when it matches and three or four when it doesn't —
far cheaper than transcribing 180 hashes through the conversation.

**Files that will never match, and must be excluded from the diff:**

| Path | Why |
|---|---|
| `packages/ui/preview/**` | Build output of `build-preview.mjs`; regenerated on both sides |
| `Claude outputs/**` | The desktop app's delivery folder — Ayush's, not the repo's |
| `phase*_result.txt` | Ayush's own gate-output captures |
| `*.png` | **The bridge re-encodes PNGs.** See below |

**`device_commit_files` re-encodes PNG files.** Verified deliberately: a 256-byte random
`.bin` and a 106 KB `.ico` both arrived byte-identical; a 20,536-byte `.png` arrived as
26,306 bytes with a different hash — same dimensions, same colour type, still a valid PNG.
So the image is preserved and the bytes are not. Two consequences: never checksum a PNG
across the bridge (it will report a false difference forever), and if a future phase ever
ships an artefact whose bytes must be exact — a signed `.crx`, a hash in an update
manifest — verify it the way the `.ico` was verified before trusting the transfer.

`device_bash` runs in a Linux VM with the folder mounted — it cannot run `netsh`, `reg`,
PowerShell or anything Windows. There is no way to test Windows behaviour except by asking
Ayush to run the gate.

**Note:** Ayush's `package.json` has an `allowScripts` block their npm added. Never overwrite
their `package.json` without checking; take theirs when it differs.

---

## 3. The nine design rules

Every decision in this codebase traces to one of these. They are numbered R1–R9 and referenced
by number throughout the source comments. The canonical wording is
`docs/DEVELOPMENT_PLAN.md` §0; R1, R2 and R6 were rewritten and R9 added in parity plan
phase 8, so a comment that quotes the old R1 is a comment that predates it.

| | Rule | What it means in practice |
|---|---|---|
| **R1** | There is always a way out, and it takes at most 48 hours of credited time | The four `reset.*` RPCs are never frozen, at any lockdown level, in any state including `failed`. At most 24 of the 48 hours may be credited while the machine is off, cumulatively across the whole countdown — so it cannot be bought with reboots. Several of the worst bugs found were R1 failures |
| **R2** | Uninstall fully restores, whenever it is allowed to run | Apply→restore leaves the machine byte-identical. `scripts/check-enforcement.mjs` proves this on real hardware; `tests/phase8/reset-completes.test.ts` proves it through the reset. From phase 9 the uninstaller is refused outright while a session is locked |
| **R3** | Journal before mutate | Every undo record hits disk *before* the change it describes, so a crash leaves something that knows how to clean up |
| **R4** | Fail closed for distraction, fail open for the OS | Uncertainty keeps restrictions on. "I could not check" never renders as "everything is fine" |
| **R5** | A locked session is immutable | No admin flag, no override. Enforced at the IPC door, ahead of every handler |
| **R6** | Documented Windows mechanisms only | No driver, no rootkit, no process hiding, no anti-debugging, no AV evasion. A focus tool that disables antivirus is malware. From phase 9, Task Manager, the installer, the uninstaller and the time and account settings pages *are* blocked while locked — each journaled and reversible. **`regedit.exe` stays unblocked**; the Task Manager policy value is re-asserted on every health tick instead |
| **R7** | Local-first | Nothing leaves the machine |
| **R8** | Enforcement does not live in the UI | Killing the interface never affects a session |
| **R9** | Safe Mode and the master reset are untouchable | No code path may block Safe Mode, delay the reset, shorten its availability, or make either conditional. The only seam that can shorten the countdown is `DaemonOptions.reset.durationMs`, which exists for tests and is reachable from no policy, setting or RPC |

---

## 4. Architecture

```
packages/shared    zero runtime deps — types, policy matchers, IPC contract
packages/core      session engine, store, clock, master reset, IPC server, enforcement
packages/watchdog  process supervisor + heartbeat
packages/ui        Electron main + preload + React renderer
scripts/           phase gates and the real-machine checks
```

**Key boundary:** `packages/core/src/service/enforcer.ts` defines `Enforcer { apply, verify,
restore }`. Everything above it is pure and portable; everything below touches the OS.

**Key seam:** `packages/core/src/enforce/ports.ts` defines `CommandRunner` and `FileStore`.
Every adapter is written against these and never calls `spawn` or `fs` directly — which is
what makes Windows enforcement testable on Linux at all.

### Things worth knowing before you touch them

- **`ipc/transport.ts` owns the endpoint decision.** Windows has no filesystem sockets; an
  endpoint there is a named pipe. `endpointFor()` is the single place that knows. A test
  scans every source file and fails if anything builds an endpoint by hand.
- **`Date.now()` is banned by an ESLint rule.** Elapsed time uses `MonotonicClock`; real
  timestamps use `WallClock.now()`. The ban has caught real bugs four times.
- **The session machine has no edge from `locked` back to `configuring`.** R5 in the type
  system.
- **The four `reset.*` methods are deliberately absent from `FROZEN_WHILE_LOCKED`.** That
  array reads like an inventory of mutations and `reset.complete` mutates a great deal, so
  the temptation to "tidy up" by adding them is real. `tests/phase8/emergency-retired.test.ts`
  walks the array rather than making a call, because a passing call proves nothing about the
  list.
- **`SessionOutcome` still contains `'emergency-unlocked'`, and must.** History on disk
  contains it; deleting the value would drop past sessions out of the weekly totals.
  `RETIRED_SESSION_OUTCOMES` and `isRetiredOutcome()` are how that is expressed — readable
  for ever, writable never.
- **Vitest resolves cross-package imports to source, not `dist`** (aliases in
  `vitest.config.ts`). Without that, tests run against stale builds.

---

## 5. Where things stand

| Phase | Status | Gate |
|-------|--------|------|
| 0 — Foundation & toolchain | ✅ done | passed |
| 1 — Domain model & policy engine | ✅ done | passed |
| 2 — Store, clock, emergency unlock | ✅ done | passed |
| 5 — Dashboard UI *(built early, deliberately)* | ✅ done | Linux passed; **1 Windows visual step outstanding** |
| 3 — Core service, IPC, watchdog | ✅ done | **Linux + Windows both passed** |
| 4 — Windows enforcement adapters | ✅ done | **Linux + Windows both passed** |
| 4.5 — Session controls: stop code & break timer | ✅ done | Linux passed 8/8; **1 Windows step outstanding** |
| 6a — Scheduler & profile editors | ✅ done | **Windows passed 9/10**; the layout check needs `npx playwright install chromium` there |
| 6b — YouTube Fortress | ✅ done | Linux passed 8/8; **1 Windows step outstanding** |
| 7a — Statistics, failed state, recovery doc | ✅ done | **Windows passed 11/11** |
| 7c — The application talks to its service | ✅ done | **Windows passed** |
| 7d — Honest enforcement (this doc, gated) | ✅ done | Linux passed 6/6; Windows outstanding |
| 8 — The 48-hour reset & the new rule set | ✅ done | **all 17 exit tests passed** — gate 7/7, checks W0/W1/W2 in `tests/phase8/WINDOWS.md` all green on real hardware |
| 9 — Hard lockdown (Task Manager, installer/uninstaller, time & account settings) | ✅ done | **all 12 exit tests passed** — gate 5/5, check H1 in `tests/phase9/WINDOWS.md` green on real hardware; the uninstall-refusal half of test 10 stays deferred to phase 14, which is the only piece of it that cannot be checked until that phase builds the uninstaller |
| 10 — Lock types (5 of 7 — `randomText` and `restart` deferred, owner decision 20 Sep 2026) | ✅ done | **all 4 exit tests passed** — gate 5/5, `check-enforcement.mjs` re-run green on real hardware, R2 unaffected by lock types |
| 11a — The website extension, a real filter | ✅ done | **exit tests 1-3 passed** (2 and 3 are 11a's; 3 needed no new file, `fortress.test.ts` already covered it) — gate 6/6 on real hardware, including a real Chromium loading the bundle and blocking a navigation |
| 11b — The service stops trusting the browser | ✅ done | **exit tests 4-5 passed** — gate 5/5; the escalation ladder (hosts sink first, a rate-limited close only for what hosts cannot express) and Electron-vs-browser detection are both sandbox-tested. **Exit tests 6-7 outstanding** — need a real Windows desktop and a real browser, `tests/phase11/WINDOWS.md` |
| 12a — Breaks that unblock: real relief (12 split the same way 11 did — owner decision, 21 Sep 2026) | ✅ done | **exit tests 1, 2, 4, 5, 6, 7 passed** — gate 5/5 sandbox; `scripts/check-relief.mjs` (exit tests 1 and 8, real hosts-file block lifted under relief and restored) is fully automated but **outstanding** — needs a real, elevated Windows desktop. Deliberately does not touch the browser extension — see PARITY_PLAN.md §15 |
| 12b — Breaks that unblock: four new break types (Pomodoro, allowance, reward, sessions) plus both start gates | ✅ done | **exit test 3 passed** — gate 5/5, nothing outstanding; exit tests 1, 2, 4, 5, 6, 7, 8 are 12a's and unaffected — see PARITY_PLAN.md §16 |
| 13a — Statistics: website time (13 split the same way 11 and 12 did — owner decision, 22 Sep 2026) | ✅ done | gate 6/6 sandbox (typecheck, lint, format, full suite + coverage, extension bundle build, acceptance tests including a real Chromium proving the new tab-tracking listeners register without crashing the service worker). **One verification outstanding** — a real `/visit` POST from a real, loaded extension needs a disposable browser profile and the real Windows registry; see PARITY_PLAN.md §17 |
| 13b — Statistics: application time (foreground-focus, per owner's own `AskUserQuestion` answer) | ✅ done | gate 5/5 sandbox (typecheck, lint, format, full suite + coverage, acceptance tests). **One verification outstanding** — `scripts/check-foreground.mjs` needs a real, unlocked, interactive desktop and about twenty seconds at the keyboard; see PARITY_PLAN.md §17 |
| 14 — Packaging, signing, install (absorbs the never-built phase 7b) | ✅ done | gate 12/12 sandbox (typecheck, lint, format, full suite + coverage, packaging/install acceptance tests, workspace graph, `RECOVERY.md`'s own doc check, the three SEA binaries built **and proven to run standalone on this real machine**, a real `electron-builder --dir` unpacked build). **Four exit tests outstanding** — the full install/uninstall round trip, Safe Mode on an installed build, the 48-hour reset through the real Scheduled-Task pair, and `cloak-recover.exe` against a real corrupted install all need a real, disposable Windows environment; see `tests/phase14/WINDOWS.md` and PARITY_PLAN.md §18 |

From here the numbering is `PARITY_PLAN.md`'s, not this document's — and there is no further
numbering: 14 was the plan's last phase. The old `8a`/`8b` rows (extension as the URL layer,
local DNS resolver) were retired by that plan; 11 is the extension, and nothing is planned for a
bundled resolver.

**1861 tests, 78 files.** Coverage thresholds: 90% lines/functions/statements, 85% branches —
enforced by the gate, currently 93%+ lines and 86%+ branches.

Phase 5 was built before 3 and 4 on purpose: the interface is the part that can be reviewed
and redirected early, it is fully testable in the Linux sandbox, and designing the core↔UI
contract against a real interface beats guessing at it.

---

## 6. What each phase actually built

**Phase 1 — domain model.** Host normalisation and matching (`normalizeHost`, `parseHostRule`,
`CompiledWebsitePolicy` with O(labels) suffix lookup), app matching, YouTube surface parsing,
lockdown capability sets, the hardcoded protected-process list.

**Phase 2 — durability.** HMAC-sealed, atomically-written, journaled session store with a
`decideRecovery()` that returns `start-idle` / `resume-locked` / `restore-and-idle` /
`enter-failed`. Monotonic clock crediting `min(wallGap, uptimeGap)` so a reboot credits zero.
Emergency unlock stage machine: reason → phrase → hold → password, with the hold resetting to
full on release — **retired in phase 8.4**, and the only part of phase 2 that is gone. The
seal bumped to v2 in the same change, with a v1 reader that strips `emergency` and recomputes
any `policyHash` stored beside a stripped policy.

**Phase 3 — the service.** `cloak-core` runs standalone with no Electron dependency.
NDJSON-framed RPC over a named pipe (Windows) or unix socket, with a single-use nonce + HMAC
handshake. `SessionEngine` orchestrates; `Daemon` wires it to a 1s tick, a 10s health check and
a 2s process sweep. Watchdog supervises with exponential backoff and a crash-loop breaker.
`scripts/check-service.mjs` proves R8 with real processes and real `SIGKILL`s.

**Phase 4 — enforcement.** Four adapters behind the `CommandRunner` seam:

- **Hosts** — one delimited block, surgical removal that preserves edits the user made outside
  it, checksummed backup used for *reporting* rather than overwriting.
- **Firewall** — PowerShell `New-NetFirewallRule -Group Cloak`; profile defaults flipped to
  block-outbound under an allowlist, recorded per profile before being changed.
- **DNS** — resolver pinned on connected adapters, browser DoH disabled via the documented
  enterprise policy keys, prior values recorded exactly (absent vs set is the difference
  between restoring a machine and leaving a policy key behind).
- **Process** — polls `tasklist`, asks a blocked app to close before forcing it, and checks
  the protected-process list immediately before the kill.

`EnforcementJournal` writes each undo record before its mutation, which is what lets
`restoreFromJournal()` put a machine back with nothing in memory — the reboot and uninstall
paths.

**Phase 4.5 — session controls.** Two features Ayush asked for between phases 4 and 6.

*The stop code* (`emergency/stop-code.ts`, `store/settings-store.ts`) is the **everyday door
out** — at the time, a second one alongside the emergency unlock; since phase 8, the first of
two with the 48-hour reset underneath it. A PIN or passphrase, scrypt-hashed
into a sealed `settings.json`, that ends a session outright. The property the whole design
turns on: `settings.setStopCode` is in `FROZEN_WHILE_LOCKED`, so a code can only be set or
changed **between** sessions. Deciding in advance that leaving should be easy is a legitimate
choice; deciding it twenty minutes in is the impulse the product exists to interrupt. Wrong
attempts cost 0/0/5/15/30/60 seconds on the **monotonic** clock and never more — a lockout
that could grow without bound would be the permanent trap R1 forbids. A settings file that
fails its seal is read as *no stop code*, which removes the short way out and leaves the long
one: fail closed in the direction that makes leaving harder.

*The break timer* (`session/break-timer.ts`) **pauses the countdown and touches nothing else**.
Same blocked sites, same closed applications, same firewall rules. The invariant:

> A break can only make a session end later. It can never make it end sooner.

That is why breaks are not in `WEAKENING_OPERATIONS` and are not frozen while locked
(`pauseSession` in that list means pausing *enforcement*, which is still refused). `BreakRelief`
is a one-member union rather than a boolean so that adding relief later would break every
switch until someone had thought about it. Break time is earned at `earnRatio` (a minute per
five worked) and a single break is hard-capped at 45 minutes. The timer reads **two clocks in
opposite directions**: it ends on `max(monotonic, wall)` — winding the clock forward gets you
back to work sooner — and credits `min(monotonic, wall)` floored at zero, so no arrangement of
the system clock turns a break into free session time. Elapsed-minus-break-credit is computed
in exactly one place (`SessionEngine.#workedMs`), because two copies would eventually disagree
and the disagreement would show up as a session ending at the wrong moment.

UI: `components/BreakCard.tsx`, `screens/StopSession.tsx` and a real `screens/Settings.tsx`.
The break ring shows the break, never the session — the session already has its own countdown
on the same screen, and two rings counting different things read as one broken thing. Length is
chosen on a slider in whole minutes (presets alone answer "which of these five" when the
question is "how long do I need"), and the slider runs the full range with the earned share
painted on the track rather than clamping to the budget and hiding what is a few minutes of
work away.

Every policy screen is **reachable while a session runs**, and read-only there — inputs and
submit buttons disabled, a banner saying why, a lock glyph on the nav item. They used to be
disabled outright, which confused "you may not change this" with "you may not look at this";
R5 forbids weakening a locked session, not reading one, and the refusal that matters is
`FROZEN_WHILE_LOCKED` server-side, not a greyed-out nav item. Start Focus is the one screen
still unavailable mid-session, because its only action is one the core refuses.

The renderer preview now starts **idle**, with `?locked=1` for the active screen. Idle is the
only state the whole product can be walked from: set a stop code, start a session, take a
break, end it with the code. Starting locked skipped to the prettiest screen and made half the
features unreachable, since Settings is frozen during a session.

**Phase 6a — the scheduler and the editors.**

*Scheduler* (`session/scheduler.ts`, `shared/types/schedule.ts`). Runs on the service
tick, so a block fires with nothing open. Schedules are the **one place the wall clock is
trusted** — there is no monotonic answer to "is it nine yet" — and the boundary is written
down: moving the clock can make a block start late or not at all, but cannot shorten a
session already running. Each firing is keyed `<ruleId>@<local start date>` and handled keys
are persisted, which is what makes double-firing structurally impossible: inside a window,
across a restart, and across the autumn hour that happens twice. Spring-forward needed no
special case — a start time that never existed is simply a window already open. Missed fires
start late with the remainder, or are skipped under five minutes. Windows may cross midnight.

*Profiles and schedules* now persist in a sealed `config.json` (`store/config-store.ts`),
separate from `settings.json` so a corrupt profile list cannot cost you the stop code. A
damaged file re-seeds rather than leaving an install with no profiles, which could not start
a session at all. `profiles.export`/`profiles.import` are RPCs, not renderer code: an import
is arbitrary text that will lock down a machine, and R8 says the interface has no authority
to judge it. Export normalises `builtIn` to false on the way *out*, which is what keeps the
round trip an exact equality.

*Editors* — Profiles, Websites, Applications, YouTube, Schedule. Every edit goes straight to
the core; there is no draft state. The applications screen carries the real fix for the Brave
bug: a shared `BROWSER_CATALOGUE`/`APP_CATALOGUE` in `@cloak/shared` (the same list the
firewall adapter resolves against App Paths), offered by human name, with a warning when a
Strict-or-above profile allows no browser at all.

`scripts/check-schedule.mjs` is the R8 proof for this phase: a real detached service starts a
block with every client disconnected.

**Phase 6b — the YouTube Fortress.** A fifth package, `@cloak/extension`, plus the service
side that does not trust it.

The extension decides nothing of its own: every verdict comes from `decideYouTube` in
`@cloak/shared`, the same function the history and the policy preview use. It learns the
policy by **asking** the service over a localhost bridge, and that fetch *is* its heartbeat —
an extension not asking what to block is not filtering. When it cannot reach the service it
**seals**: a policy permitting nothing, never "no policy, so allow", or the filter would be
disabled by blocking one port.

The service does not trust it either. `youtube-guard.ts` watches for the filter; thirty
seconds of silence and `EnforcementPlan.blockYouTubeOutright` flips, the health check
re-plans and re-applies, and YouTube is sunk at the hosts file where the browser has no say.
That flag is the one part of a plan that is not a function of the policy alone.

*The bridge* (`service/extension-bridge.ts`) is an HTTP listener inside a browser, which means
every page the user visits can reach it. Bound to 127.0.0.1; `Origin` must be the bundled
extension (browsers set that header and forbid script from overriding it, so a page cannot
claim it); plus a managed-storage token. `CLOAK_EXTENSION_IDS` is empty until the extension is
signed — deliberately the fail-closed state.

**The bug this phase found:** the shipped Study profile turned the Fortress on, approved four
channels, and sank `youtube.com` in the hosts file as a seeded distraction. 3Blue1Brown was
unreachable in the profile that allows it — the feature could not have worked as shipped.
Two halves written six phases apart, neither test suite aware of the other.

---

## 7. What the Windows gates taught

Phase 4's Windows step failed **five times** before passing, each on a different fact Linux
structurally cannot know. This is the most valuable accumulated knowledge in the project, and
the reason the Windows half of each gate exists.

**The general lesson:** a fake command runner proves Cloak issues the command it *intended*.
It does not know `netsh`'s grammar, or that Windows Firewall exempts loopback, or that Edge
lives under `WOW6432Node`. A golden snapshot proves intent; only the machine proves truth.

The six that mattered most:

1. **`netsh advfirewall firewall add rule` has no `group` parameter.** `group=` is a selector
   for `show`/`delete`/`set` and no netsh syntax assigns one — so the entire cleanup design
   rested on something netsh cannot do. Rewritten onto PowerShell's NetSecurity cmdlets.
2. **`program=wireguard.exe` matches nothing.** Firewall rules take a *path*, not a name.
   Every executable rule was inert — protection that looked right in a snapshot and did
   nothing on a machine. Blocking by name moved to the process sweeper, which can do it.
3. **The resolver never asked the App Paths registry.** It scanned Program Files recursively,
   blew the command timeout, and failed to find Edge — installed on every Windows machine
   there is. `HKLM\…\CurrentVersion\App Paths` is the key Windows itself uses; all three views
   matter (64-bit, WOW6432Node, HKCU).
4. **The shipped profiles allowed chrome/edge/firefox and nothing else.** The first machine to
   run the gate uses **Brave** — its only browser would have had no internet for the whole
   session while the panel reported everything healthy. Cloak now allows every browser it
   finds installed, which costs nothing: hosts, DNS and firewall all apply machine-wide.
5. **`groupIsEmpty` treated any failure as "empty".** A firewall that could not be queried
   reported the Cloak group as clean — a false all-clear on the one check that proves R2.
6. **Windows has no filesystem sockets** (Phase 3). The tests built `<tmpdir>/core.sock`
   themselves; 66 failures from one duplicated decision.

Two more worth remembering because they cost round trips:

- `net session` is a bad elevation probe — it needs admin *and* the Server service, which is
  off by default on many Windows 11 installs. Probe the capability you actually need.
- PowerShell redirection (`> file.txt`) writes UTF-16 and mangles output. Use
  `| Out-File -Encoding utf8`.

---

## 7b. What phase 7a changed, and why it matters more than it sounds

Phase 7a was meant to be statistics, a failed-state screen and a recovery document. It
found something else on the way, and a new session should read this before assuming any
earlier phase's verification means what it says.

**The shipped service was not enforcing anything.** `packages/core/src/service/main.ts`
built its `Daemon` without an `enforcer`, and `Daemon` falls back to `NoopEnforcer`. So
`cloak-core` — the process the installer will register as a Windows service — started
sessions, ran the countdown, reported the machine locked and refused every weakening
request, while sinking no hosts, writing no firewall rules and touching no DNS.

Every enforcement test passed throughout, including `check-enforcement.mjs` on a real
machine, because each of them builds `createWindowsEnforcement` itself. They proved the
adapters work. They never asked the product whether it used them.

The lesson generalises: **a test that constructs the thing under test proves the thing
works, not that the product uses it.** Where a phase's claim is "the product does X", the
test has to reach the product's own entry point. `enforcementFor()` now exists so that
wiring is a named decision with a test on it, and `CORE_METHODS` exists so the same class
of gap in the RPC surface — three declared methods nothing implemented — cannot reopen.

Worth checking for elsewhere before phase 7b: the watchdog's entry point, and whatever the
installer ends up invoking.

---

## 8. What is outstanding

Accurate as of the end of phase 7a. The list before this one had gone stale — it still
described phase 6 as unbuilt — so it is rewritten here from what the code actually does.

### Cloak must never take the network down

The worst outcome this product can produce, and it was reachable until phase 7c.

At the allowlist lockdown levels the firewall goes deny-by-default and allow rules put the
permitted applications back. `rulesFor` writes an outbound Allow for **every browser it can
find a path for**, regardless of what the profile named — that is what stops a strict level
from blocking the only browser installed. On a machine where it can find none, it writes
zero, and the deny-by-default was applied anyway.

`FirewallEnforcer.apply` now refuses to set `DefaultOutboundAction Block` unless at least
one outbound Allow rule names a program that is **not** one of Cloak's own executables.
Cloak's service, watchdog and local-subnet rules are written unconditionally and let the
user browse nothing, so "any allow rule" was the wrong condition and the first version of
the guard did not fire.

When it skips, the session is reported **degraded** with the reason, not healthy and not
"the firewall broke" — Cloak chose this. The hosts file still sinks the distraction domains,
which is the part doing the work; the outbound default exists to stop *other* applications
routing around it, and a machine with no allowed applications has nothing to route around it
with.

---

### The stop code is required before any session

Ayush's rule, and the reasoning is worth keeping — and it got sharper in parity plan
phase 8, not weaker. The stop code is the ordinary door out of a session; the other
one is the 48-hour master reset. Starting without a code makes the slow door the only
door, which is not "there is always a way out" so much as "there is always a punishing
way out". When the slow door was a five-minute hold that was already the right call;
now that it is two days, it is the difference between a session and a trap.

Enforced in `SessionEngine.start()`, not in the interface, because the interface is
not the only caller: a scheduled block starts through the same method with nobody
present. A scheduled block that comes due with no code set is **skipped for its whole
window** — the occurrence is marked handled before the start attempt, deliberately, and
un-consuming it on failure is the ordering that would let a session restart itself. It
can only happen on an install that has never had a code, and the log says so.

Set once and kept. `settings.setStopCode` is frozen while locked, so it cannot change
mid-session, and it persists across restarts in `settings.json`. Nothing asks twice.

---

### What the layers actually enforce — and what they do not

Ayush ran a session, picked an allowlist, and the blocked sites opened anyway. The
mechanism was working exactly as written; the writing was wrong.

**Three source comments claimed the firewall was "what makes the allowlist true".** It is
not. A Windows firewall rule keyed on a program says nothing about *where* that program may
connect, so a browser the firewall allows through reaches the entire internet. The hosts
file, meanwhile, has no wildcard — there is no line meaning "sink everything" — so it cannot
express an allowlist either. Between the two of them, an allowlist policy was being
approximated by sinking **40 seeded distraction domains**, and anything outside that list
stayed reachable.

Nobody lied. The sentence had simply never been checked against the mechanism, and once it
was in a comment it was repeated in two more files and then believed.

- `docs/ENFORCEMENT.md` is the honest account: what each layer works on, what it can do,
  what it cannot, and a table of what each policy setting really does today.
- `scripts/check-enforcement-doc.mjs` (phase 7d) keeps it true. Counts, the pinned resolver,
  hosts markers, the firewall group and the layer order are read out of the **built module**
  rather than retyped — and it greps every source file for over-claiming language, so the
  sentence that caused this cannot return in a different file under a different wording.
  Prose is allowed to quote a claim in order to retract it.
- **The extension-status assertion is the one that matters later.** The document says the
  extension is not distributed *because* `CLOAK_EXTENSION_IDS` is empty. The moment 8a
  populates it, the gate fails and forces the document to be rewritten. Without that, the
  doc would keep telling users the extension is not installed long after it is — the same
  class of stale claim it was written to fix.
- `npm run doctor` answers "what is Cloak doing to this machine" from the machine: which
  data directory is live and what is in it, whether a session was ever committed, what the
  running service says, what is in the hosts file right now, how many firewall rules exist.
  Where it cannot tell, it says so.

**No layer is described as bypass-proof, and none is.** An administrator can stop the
service or edit the hosts file, and R6 forbids the driver-level tricks that would change
that. What Cloak does is raise the cost of a detour from reflex to deliberate act.

---

### Running it

`npm run app` builds the workspace and starts the interface, which starts the service
itself — detached, so closing the window leaves a session running. Data goes to
`.cloak-dev/` in the repository and it listens on its own pipe, both kept apart from an
installed Cloak. Without administrator rights everything works except the actual blocking.

**Was outstanding, now done (phase 7c).** The application had never been connected to its
service: the Electron main process threw *"Service transport lands in Phase 3"* for every
request and the renderer built `FakeCore` in every build. See §7b above and the plan doc.

### The extension

- **Written, not packaged.** `tsc --build` emits ES modules with bare `@cloak/shared`
  imports, which no browser can resolve. It needs a bundling step that produces a loadable
  unpacked extension — `manifest.json`, a single-file service worker, the content script,
  `blocked.html`.
- **`CLOAK_EXTENSION_IDS` is `[]`**, the fail-closed state. No extension can authenticate to
  the bridge, so the Fortress always reports the filter missing and blocks YouTube outright.
  The real ID comes from loading the packaged extension above.

### Interface

- **Nobody has looked at the UI on Windows.** Every layout check is headless Chromium on
  Linux; fonts, DPI scaling and the tray are unverified there.
- **The design conversation Ayush deferred.** Stated preferences on record: blue/green/yellow
  only, no extra fonts (system stack), `#21a9ee` as the blue in graphs and the day grid,
  muted grey for the "now" marker, distinct identity colours per session type, the
  reference's SVG icon style, and his own logo.
- **The profile editor should let users pick their own applications and browsers.**
  Hardcoding executable names in shipped profiles is the wrong shape — this came out of the
  Brave finding, and Ayush raised it independently.
- `policy.preview` is implemented and tested but nothing calls it. It was built to close a
  contract gap; the "would this be blocked?" box in the Websites editor is not wired.
- **The renderer is not in the coverage measurement at all.** 35 files, ~1,700 lines,
  measured by nothing. `vitest.config.ts` includes shared, core, watchdog and extension.
  Turning it on will drop the global numbers; the honest move is to measure first and decide
  the thresholds from what comes back.
- Card titles render as `<span>`, not headings, so a screen reader gets a flat page.

### Then 7b

Packaging, installer, uninstaller, Safe Mode round-trip. Spec in the plan doc.

---

## 8b. A mistake I keep making

Twice now a gate has gone green on Linux and failed on Windows for the same reason: a test
asserting a **literal path** built with a separator.

- Phase 7a: `expect(journal.path).toBe('C:\\ProgramData\\Cloak\\enforcement.journal')`
- Phase 7c: `expect(coreEntryPoint(...)).toBe('/repo/packages/core/dist/service/main.js')`

`path.join` emits `\` on Windows and `/` everywhere else, so an assertion that writes the
separator is testing the platform rather than the behaviour. The fix both times: build the
expected value with `join` too, or assert the shape with a regex that accepts either.

Ayush running every gate on Windows is what catches this, which is the process working —
but it costs a round trip each time. Before writing a path assertion, ask whether the
separator is part of what is being tested. It never has been yet.

The Windows-only branches of a check script deserve the same suspicion. `check-transport`
originally used `taskkill /T` to kill a helper's process tree, which would have killed the
service too — in both the good and the bad case — and reported a failure that was not true
of the real situation. Simulating the platform (`node:path/win32`, or reasoning through what
the Windows API actually does) is cheap and beats finding out through a paste.

---

## 9. Working agreements with Ayush

- **He runs the Windows gates.** One command per phase, output pasted back. Do not ask him to
  run more than that without good reason — the round trip is the expensive part.
- **He wants the flexibility to change things later.** Stated explicitly about the UI.
- **He reads the output carefully and pushes back.** He proposed a fix for the Brave issue
  that was half right; saying which half and why was more useful than agreeing.
- **Honesty about what a check proves.** Several fixes in this project were about wording —
  "not installed" vs "no path found" — because a check that overstates its evidence is worse
  than one that says less.

---

## 10. Commands

```bash
# in the container, at /home/claude/cloak
npx tsc -b                    # typecheck
npx eslint .                  # lint (includes the Date.now() ban)
npx vitest run                # 1076 tests
npx vitest run --coverage     # with thresholds
npm run verify:phase4         # the full gate; Windows steps skip loudly on Linux
npm run verify:controls       # phase 4.5 — stop code and break timer
npm run verify:phase6a        # scheduler and profile editors
npm run verify:phase6b        # YouTube Fortress
node scripts/build-preview.mjs  # single-file HTML build of the renderer
```

```powershell
# on Windows, elevated
npm run verify:phase6b
```

The gate runner distinguishes three outcomes, not two. A step that **could not run** exits 2,
is reported as a skip, and is named in the summary: `PASSED, INCOMPLETE (8 ran, 2 did not: …)`.
That matters more than it sounds — `check-layout.mjs` declines when Playwright has no browser,
and while the runner treated exit 0 as success the phase 6a gate printed `PASSED (10 steps)`
on Windows over a layout check that never executed.

`npx playwright install chromium` on the Windows machine makes that step run there.
