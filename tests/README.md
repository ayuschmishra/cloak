# tests/ — the phase acceptance tests

These are the tests that correspond **one to one** with the numbered exit tests in
`PARITY_PLAN.md`. They are separate from the unit tests, which live next to the code
they cover (`packages/core/src/**/*.test.ts`) and will always be the larger suite.

The split exists because the two answer different questions:

| | Question | Where |
|---|---|---|
| **Unit tests** | Does this function behave? | `packages/*/src/**/*.test.ts` |
| **Acceptance tests** | Is the exit test in the plan satisfied? | `tests/phase<N>/` |

Every file here names, in its header, the exit test numbers it covers. If an exit test
has no test here, it is not done — whatever the unit tests say.

## Running them

```
npm run test:phase8              # just phase 8's acceptance tests
npm run test:phase9              # just phase 9's acceptance tests
npm run test:phase10             # just phase 10's acceptance tests
npm run test:phase11             # just phase 11's acceptance tests
npm run test:phase12             # just phase 12's acceptance tests
npm run test:phase13             # just phase 13's acceptance tests
npm run test:phase14             # just phase 14's acceptance tests
npm run build:extension          # bundles the browser extension into packages/extension/dist-ext/
npm test                         # everything: unit + acceptance, all 5 workspaces
npm run typecheck                # includes this folder
npm run boot-id                  # manual check W0 — boot identity on real hardware
npm run check:reset-windows      # manual check W1 — a real reset on a real machine (admin)
npm run reset-drill start        # manual check W2 — a real reboot mid-reset
npm run check:hardening-windows  # manual check H1 — the five hard blocks on a real account (admin)
```

`boot-id`, `check:reset-windows` and `reset-drill` are the instruments for phase 8's manual
checks, because the things those checks prove — a real reboot, a real system clock, a real
hosts file — cannot be faked by an injected clock or a fake file store. All three are
step-by-step in `phase8/WINDOWS.md`. **W2 needs no administrator rights**; W0's clock-change
step and the whole of W1 do, and the document says so at the step that needs it rather than
at the top. `check:hardening-windows` is phase 9's equivalent — same reasoning, a real
account's Task Manager and Settings policy instead of the hosts file — and is step-by-step
in `phase9/WINDOWS.md`.

`check:reset-windows` and `check:hardening-windows` are both deliberately **not** part of
their phase's `verify:` gate. The gate has to be safe to re-run at any moment, and both of
these restrict the machine (or the real account) for as long as it takes to prove the
restriction reverses. A gate with a side effect like that is a gate people stop running.

`npm run test:phase8` / `test:phase9` / `test:phase10` are the ones to use while a phase is being built. Run
`npm test` before you decide a phase is finished — an acceptance test passing while the unit
suite is red means something was broken to make the gate green.

## What is here now

### `phase8/` — the 48-hour master reset

Phase 8 has **17 exit tests**. Tests 1–15 run anywhere; 16 and 17 need real Windows and
are described in `phase8/WINDOWS.md` rather than automated, because the thing they
prove — a real reboot, a real hosts file — cannot be faked by an injected clock.

| File | Plan exit tests | Status |
|---|---|---|
| `boot-identity.test.ts` | foundation for 3, 4, 5, 6, 17 | ✅ built |
| `file-store-delete.test.ts` | 15 | ✅ built |
| `reset-countdown.test.ts` | 2, 3, 4, 7 | ✅ built |
| `offline-cap.test.ts` | 5, 6 | ✅ built |
| `reset-durability.test.ts` | 8, 9, 11 | ✅ built |
| `migration.test.ts` | 13, 14 | ✅ built |
| `emergency-retired.test.ts` | 1, 12 | ✅ built |
| `reset-completes.test.ts` | 10 | ✅ built |

`reset-machine.ts` is not a test — it is the shared fake machine the three reset files
drive. It is worth reading first: it is where "the machine rebooted" and "the service was
killed" are defined, and every assertion in those files rests on that distinction.

`migration.test.ts` writes real files sealed the way the previous version sealed them and
loads them with the real stores. Its important half is not "an old file still loads" but
the pair under *the rehash is the load-bearing half*: a session whose policy was stripped
without recomputing `policyHash` is read as **tampered**, which mid-session means every
restriction stays applied and the only way out is the 48-hour wait. Those two tests are
what make step 8.4 safe to switch on.

The table is the honest progress record for the phase. `npm run verify:phase8` was
deliberately **not** wired up until every row above said built, because a gate that
passes on a third of a phase is worse than no gate at all. Every row says built, so it
is wired up now:

```
npm run verify:phase8
```

It runs exit tests 1–15 along with the typecheck, lint, format and coverage suites, then
prints the two it cannot run — 16 and 17, which need administrator rights and a real power
cycle. A green `verify:phase8` is therefore **fifteen seventeenths** of the phase, and it
says so on the way out rather than leaving you to remember.

### `phase9/` — hard lockdown, the five blocks

Phase 9 has **12 exit tests**. Tests 1–9 run anywhere; 10–12 need real Windows and a
real logged-in account, and are described in `phase9/WINDOWS.md` rather than
automated — the thing they prove is that Windows actually refuses to open Task
Manager, which cannot be faked by a fake command runner.

| File | Plan exit tests | Status |
|---|---|---|
| `hardening.test.ts` | 1–9 | ✅ built |

One file, not several, because `packages/core/src/enforce/hardening.test.ts` (a unit
test, next to the code) already carries the fine detail behind tests 1, 2, 3, 6 and 7 —
the exact command lines, the "did not exist" restore case, every combination of which
of the four conditionally-unprotected names comes off the list under which capability.
This file restates each of those briefly at the level the plan states them, and does
the heavier lifting only tests 4, 5, 8 and 9 actually need: a real daemon, a real
journal replay after a simulated crash, and the 48-hour reset completing with all five
hard blocks active (the R9 regression this phase's whole gate exists to protect).

Exit test 10's uninstall-refusal half cannot be tested by anyone yet, on real Windows
or otherwise — there is no uninstaller until phase 14 builds one. `npm run
verify:phase9` says so on the way out, the same way it says so for 10, 11 and 12
needing a real desktop at all.

```
npm run verify:phase9
```

Runs exit tests 1–9 along with the typecheck, lint, format and coverage suites, then
prints the three it cannot run and the one sub-test inside them nobody can run yet.

### `phase10/` — lock types

Phase 10 has **4 exit tests**. Only test 4 needs real Windows, and it needs nothing new
of it — it is `check-enforcement.mjs`, the same real-machine R2 check phase 4 built,
re-run because nothing has proven it still passes since lock types landed. There is no
`phase10/WINDOWS.md`; the existing script and the note in `verify:phase10`'s own output
are the whole of it.

| File | Plan exit tests | Status |
|---|---|---|
| `lock-types.test.ts` | 1–3 | ✅ built |

Five of Cold Turkey's seven lock types ship here — `timer`, `timeRange`, `delay`,
`schedule`, `password` — by owner decision 20 Sep 2026. `randomText` and `restart` are
deferred, not cancelled; see `PARITY_PLAN.md` §6 and §12 for what reopening either
later costs (one new `LockSpec` arm, one new exit test, nothing below changes).

One file, not several, for the same reason phase 9's acceptance folder is one file:
`packages/shared/src/types/lock.test.ts` and
`packages/core/src/service/session-engine.test.ts` (both unit tests, next to the code)
already carry the fine detail — every boundary of every time window, and the `delay`
lock's cross-restart arithmetic in particular, which is the one genuinely new piece of
persisted state this phase adds. This file restates exit test 1 as a hand-rolled
property check (no property-testing library is a dependency of this project, and
adding one for a single test was not worth it — many random trials in its place) and
exit test 2 as a one-line recap, then does the heavier lifting exit test 3 needs: the
48-hour reset actually completing under a real daemon, once per lock type, proving R9
holds regardless of what each lock would otherwise refuse.

```
npm run verify:phase10
```

### `phase11/` — the website extension, and the service that stops trusting it (11a + 11b)

Phase 11 has **7 exit tests**, split across the two halves the plan itself splits it into.

| File | Plan exit tests | Status |
|---|---|---|
| `decide-website.test.ts` | 1 | ✅ built |
| `website-extension.test.ts` | 2 | ✅ built |
| `escalation-ladder.test.ts` | 4, 5 | ✅ built |

Exit test 3 (the bridge refuses a web page, a different extension, and a wrong token)
needed no new file — `packages/core/src/service/fortress.test.ts` already covered it before
this phase, and only gained the second policy field and the incognito header the bridge now
also serves. Exit tests 6 and 7 need a real Windows desktop and a real browser — see
`tests/phase11/WINDOWS.md`.

Same split as phases 9 and 10: `packages/shared/src/policy/website-matcher.test.ts` (a unit
test, next to the code) carries the exhaustive case list for `decideWebsite` — every wildcard
form, every tier of the specificity scale that makes a narrower allow carve an exception out of
a broader deny, the IP-literal suffix-match guard. `decide-website.test.ts` restates exit test 1
at the level the plan states it. `packages/core/src/service/browser-guard.test.ts` and
`daemon.test.ts`'s "the escalation ladder" suite carry the same fine detail for exit tests 4
and 5; `escalation-ladder.test.ts` restates the ladder start to finish, in order, the way the
plan states it.

`website-extension.test.ts` is the one test in this whole project that loads the actual
built extension in a real Chromium (Playwright, a persistent context, `--load-extension`) and
found a real bug by doing it: the manifest had no `alarms` permission, so
`chrome.alarms.create()` threw at the top of the service worker's first tick and silently
aborted every registration after it in source order — including
`webNavigation.onBeforeNavigate`, the one line that makes the extension do anything at all.
`tsc --build` could never have caught this; nothing before this test ever ran the bundle in a
JS engine with a real `chrome` global. It needs `npm run build:extension` and `npx playwright
install chromium` first, and declines with a visible skip rather than a false pass or a crash
when either is missing. The same rebuild also pinned the extension's id for the first time —
`manifest.json`'s `key` field and `CLOAK_EXTENSION_IDS` in `blocklist.ts` — which the plan had
named as 11a's own first task and this pass had missed; `fortress.test.ts` and
`website-extension.test.ts` now check the pinned id from two directions (Chrome deriving it,
and the bridge accepting it) so the two can never drift apart silently.

11b generalises `youtube-guard.ts`'s heartbeat (one extension, one bridge, one liveness
signal) to the whole website policy, adds two signals a policy fetch alone cannot carry — an
unsupported browser being open, and whether incognito was ever confirmed covered — and adds
the escalation ladder itself (`browser-guard.ts`): hosts-file sinking first
(`hostOnlySinkableDenyHosts` pulls in whatever `urlRules` denies reduce to a plain host), a
rate-limited close (never inside 60 seconds, never more than three a session) only for what
the hosts layer cannot express. Building it surfaced one real, deliberate change to shipped
defaults: `firefox.exe` came out of `BASELINE_APPS` (`defaults.ts`) — the Study, Deep Work and
Coding profiles are Strict or Maximum, an allowlist promise a browser Cloak's extension cannot
run in at all was quietly undermining every time someone used it instead of a supported one.

Deliberately not built in this pass: a UI editor for `websites.urlRules` (set today by
editing a profile's JSON directly), and the plan's own `declarativeNetRequest` half for bulk
blocking — this build enforces every website rule through `webNavigation`/`tabs`, the
mechanism already proven correct for YouTube, rather than also compiling a DNR ruleset. DNR
would add resilience and raw throughput on top of a mechanism that is already functionally
complete; see `PARITY_PLAN.md`.

```
npm run verify:phase11a
npm run verify:phase11b
```

### `phase12/` — breaks that unblock: real relief (12a) and four new break types (12b)

Phase 12 splits the same way phase 11 did — owner decision, 21 Sep 2026, see
`PARITY_PLAN.md` §15. 12a is relief, fully specified in the plan's own audit table; 12b
is the four new break types (Pomodoro, allowance, reward, sessions) and their start
gates, a materially larger, much less specified redesign of `BreakPolicy` orthogonal to
relief. **Both are built.**

| File | Plan exit tests | Status |
|---|---|---|
| `relief-audit.test.ts` | 6, 7 | ✅ built |
| `break-types.test.ts` | 3 | ✅ built |

Exit tests 1, 2, 4 and 5 needed no acceptance-test file of their own — they are
properties of `SessionEngine`'s existing break lifecycle plus `reliefPlanFor`, and are
covered where that lifecycle already lives: `packages/core/src/service/session-engine.test.ts`'s
`describe('relief', ...)` block (apply → relief → re-apply → session end leaves nothing
outstanding; a service killed mid-break comes back on the real plan, not the relieved
one; a break cannot be started after the session ends or outlive it; the frozen-break
rule, extended in `describe('start gates', ...)` to cover `spec`/`gate` alongside
`relief` — all three are frozen into the snapshot the same way every other policy field
is). `packages/core/src/service/enforcer.test.ts` covers `reliefPlanFor` itself in
isolation; `firewall.test.ts` and `adapters.test.ts`'s "a relief transition mid-session"
suites cover the two adapters that needed a real fix to support it (see below).

Exit test 3 (allowance/reward/session accounting under clock tampering, in both
directions) is `break-types.test.ts`: a real `SessionEngine` and `BreakTimer`, wall
clock wound both forward and backward mid-session, checking that `availableMs`/
`earnedMs`/`breaksTaken` never move except through genuinely worked time. The pure
arithmetic behind it — the usage ledger, the rolling window, the reward pool's decay —
is `packages/shared/src/types/breaks.test.ts`; `break-timer.test.ts`'s "the usage
ledger" and "start gates" suites carry the same fine detail phase 11's split between a
unit test and its acceptance-test restatement always has.

Building relief surfaced two real, pre-existing latent bugs rather than needing new
mechanism to hide them: `firewall.ts` and `dns.ts`'s `apply()` only ever knew how to turn
a capability *on*, because every lockdown level had always turned every one of their
capabilities on or off together — nothing had ever asked one to turn back *off* after an
earlier `apply()` on the same instance had turned it on. `process.ts` had the same shape
of bug one level up: the whole sweeper (VPN clients, the Cloak installer/uninstaller kill
lists, not just app-policy termination) was gated on `appTermination` alone, since every
lockdown level had always moved all five of those capabilities together too. Relief is
the first plan that deliberately turns `appTermination` off while keeping the
installer/uninstaller kill lists on, and needed both fixed to do it safely. Full account
in `PARITY_PLAN.md` §15.

Exit tests 1 and 8's real-machine half is `scripts/check-relief.mjs` — fully automated,
no `WINDOWS.md` walkthrough needed, unlike phase 11's. **Deliberately does not touch the
browser extension or any browser at all**: relief's mechanism has nothing to do with the
extension (`daemon.ts` serves it an ordinary open policy over the same bridge it always
has), and after the incident recorded following 11b's own Windows walkthrough — a
throwaway daemon dying left the extension sealed in a real, everyday browser profile —
there is a real reason not to involve a browser in a check that does not need one.

```
npm run verify:phase12a
```

12b nests `earnRatio`/`totalBudgetMs` under a new `spec` field on `BreakPolicy` (a
discriminated union across the five types, mirroring `LockSpec`'s own shape) and adds
`gate` (`none`/`delay`/`randomText`) — a real schema change, migrated the same way every
prior one has been (`SEAL_VERSION` 4 → 5, `migrateV4ToV5`/`restructureBreaksInPolicies`
in `store/migrate.ts`). The clock-tamper immunity exit test 3 asks for turned out not to
need new arithmetic: `workedMs` was already monotonic-only via `ElapsedTracker`, so the
only new thing was a usage ledger (`BreakUsageEntry[]`, timestamped in worked time) for
`allowance`'s rolling window and `reward`'s decaying pool to sum over. Full account,
including the scoping cut on calendar-period allowances and the two start gates' opposite
clock-tamper polarities, in `PARITY_PLAN.md` §16.

```
npm run verify:phase12b
```

### `phase13/` — statistics: website time (13a) and application time (13b)

Phase 13's plan is a single unenumerated paragraph — no data model, no numbered exit tests,
unlike every phase before it. The two files here restate the specific claims that paragraph
makes, at the level `PARITY_PLAN.md` §17 records them, the same role `relief-audit.test.ts`
and `break-types.test.ts` play for phase 12's own exit tests.

| File | What it restates | Status |
|---|---|---|
| `website-time.test.ts` | per-site time, incognito included not excluded, keyword search, JSON export and deletion, tampering detected, nothing leaves the machine (R7) | ✅ built |
| `application-time.test.ts` | time only accrues while an app actually holds focus (not merely runs), app entries are never incognito, site and app totals stay separate in one shared store, a failed reading loses accuracy rather than fabricating a focus change | ✅ built |

Both halves share one data model (`ActivityEntry`, `packages/shared/src/types/activity.ts`)
and one pure dwell primitive (`advanceDwell`) reused, not duplicated, by the extension's
tab-tracking and the core's foreground-app poller — see that file's own doc comment. The fine
detail behind each claim lives next to the code it tests, the same split every earlier phase
uses: `packages/shared/src/types/activity.test.ts` (the pure arithmetic),
`packages/core/src/store/activity-store.test.ts` (the sealed log), `packages/core/src/service/
fortress.test.ts` (`POST /visit`'s auth), `packages/core/src/service/session-engine.test.ts`
(`recordActivity`'s session scoping), `packages/core/src/enforce/foreground.test.ts`
(`ForegroundTracker`'s PowerShell command and dwell bookkeeping), `packages/core/src/service/
daemon.test.ts` (all four `activity.*` RPC methods, and both pollers wired to real timers), and
`packages/extension/src/extension.test.ts` (`hostToReport`, `VisitReporter`).

13a's own real-Chromium proof is not a new file — it extends the existing
`tests/phase11/website-extension.test.ts` in place, reusing its already-proven
manifest/service-worker harness rather than inventing a second one: opening a second tab and
switching focus between the two confirms the new tab-tracking listeners
(`tabs.onActivated`/`onUpdated`/`onRemoved`, `windows.onFocusChanged`) register without
crashing the service worker, the same class of bug (a missing manifest permission silently
aborting every later registration) that test already exists to catch. It stops at "the worker
survives" rather than "a visit was reported": that needs `chrome.storage.managed` configured
through the real Windows registry, the exact mechanism behind the incident recorded in
`tests/phase11/WINDOWS.md`, so it is left as a manual, disposable-profile walkthrough instead
of something this suite touches by itself.

13b's real-machine proof, `scripts/check-foreground.mjs`, is deliberately **not** part of
`verify:phase13b`'s automated steps, unlike `check-relief.mjs` in 12a. It first tried to
automate the focus switch too, with `WScript.Shell`'s `AppActivate`, and failed the very first
time it ran — not because `ForegroundTracker` was wrong, but because Windows' own
focus-stealing prevention correctly refuses to let a background-spawned script hand real
foreground focus to another window. It now asks a real person to click between a real Notepad
and a real Paint window on a timer, which is exactly the kind of ongoing attention
`check-relief.mjs` never needed — so it lives in the gate's `manual` list, not its `steps`.

```
npm run verify:phase13a
npm run verify:phase13b
```

### `phase14/` — packaging, signing, install

Like phases 13a/13b, Phase 14's plan text is a single unenumerated paragraph. `install.test.ts`
restates the claims worth restating at the integration level — the ones no single module's own
unit tests can make alone.

| File | What it restates | Status |
|---|---|---|
| `install.test.ts` | the extension bridge token is exactly the one `KeyStore` produced, never a second one; the uninstaller refuses a real locked session and proceeds once it ends or once nothing answers; a legacy plain key migrates to DPAPI on first read; nothing in the install modules reaches the network (R7) | ✅ built |

The fine detail lives next to the code it tests, same as every other phase:
`packages/core/src/keys/dpapi.test.ts` and `key-store.test.ts` (the PowerShell 5.1-safe
DPAPI script, the envelope format, migration from a legacy plain key), `packages/core/src/
install/scheduled-task.test.ts` (the Task Scheduler XML and argv — no execution time limit,
restart on failure, SYSTEM/HighestAvailable), `extension-policy.test.ts` (the registry keys for
both browsers), `data-dir-acl.test.ts` (the `icacls` ACL), `uninstall-check.test.ts` (the
lock-state decision against a real `Daemon` over real RPC), and `scripts/
check-sea-binaries.mjs` (the three compiled executables actually running standalone, with no
real Node on `PATH`, and `cloak-core.exe`'s own process image name being exactly
`cloak-core.exe` — the name `firewall.ts`'s and `process.ts`'s already-shipped rules assume).

Two real findings shaped what got built, both recorded in full in `PARITY_PLAN.md` §18: a bare
compiled `.exe` cannot be a real Windows Service (no `StartServiceCtrlDispatcher`), so
`cloak-core`/`cloak-watchdog` run via a Scheduled Task instead — owner decision, no third-party
service-wrapper binary; and "extension force-install policy keys" was stale plan wording,
corrected to the real managed-storage bridge-credential key `tests/phase11/WINDOWS.md` has had a
person type by hand since Phase 11.

`verify:phase14`'s automated steps include building and running the three SEA binaries for
real, and a real (non-destructive, unpacked) `electron-builder --dir` build — the packaging
config itself is proven here, not just its inputs.

```
npm run verify:phase14
```

Four exit tests need a real, disposable Windows install and are **not** part of the automated
gate — registering a real Scheduled Task as SYSTEM and writing real registry keys is the first
real-machine action in this whole project that does not undo itself when the terminal closes.
`tests/phase14/WINDOWS.md` has the full walkthrough, opening with its own "use a VM if you have
one" warning.

## Reading a failure

Each test's name is written to be readable on its own in the runner output — the failure
line should tell you which promise broke without opening the file. Where a test guards
against a specific attack rather than a feature, the comment above it says what the
attack is.
