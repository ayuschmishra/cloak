# Cloak — Cold Turkey Parity Plan

The build contract for taking Cloak from where it is now to the Cold Turkey feature set,
with one thing Cold Turkey does not have: a guaranteed way out.

Companion documents: `docs/DEVELOPMENT_PLAN.md` (phases 0–7, the bug ledger),
`docs/ENFORCEMENT.md` (what each layer really does), `docs/RECOVERY.md` (the manual escape).
This document continues the same contract: every phase has a **goal**, a **deliverable**,
an **exit test**, and a **gate** that must pass before the next phase starts.

Written 16 Sep 2026, against the repository as it actually stands, not as the docs describe it.

**Revised 17 Sep 2026** after a validation pass against the source. Nine changes, listed at §11.
The load-bearing one: the 48-hour reset's offline credit is now capped **cumulatively**, because
the draft's per-shutdown cap was no cap at all.

---

## 1. The decisions this plan implements

| Question | Decision |
|---|---|
| Block model | **One session at a time, for now.** Multiple concurrent named blocks are deferred to V3 |
| Hard lockdown | **Yes.** Block the uninstaller while locked, and block Task Manager, the installer, and the time and account settings |
| Breaks | **Real relief.** A break genuinely unblocks, Cold Turkey style |
| Browsers | **Chromium first** — Chrome, Edge, Brave — installed by enterprise policy |
| Way out | **A fixed 48-hour master reset, always available.** Not configurable |

The stop code stays the everyday exit. The 48-hour reset is the forgotten-password floor.

---

## 2. The rules change before the code does

Five of Cloak's eight design rules survive untouched: R3 (journal before mutate), R4 (fail
closed for distraction, open for the OS), R5 (a locked session is immutable), R7 (local-first),
R8 (enforcement does not live in the UI).

Three change, and one is added. Every one of these is referenced by number in source comments
across the codebase, so this is a rewrite with a real blast radius, not a documentation edit.

| | Was | Becomes |
|---|---|---|
| **R1** | There is always a way out. Hold time is friction, never a wall | **There is always a way out, and it takes at most 48 hours of credited time — of which at most 24 may be credited while the machine is off.** The master reset is available at every lockdown level, under every lock type, in every state including `failed`. It is never blocked, never delayed, never conditional. The offline cap is cumulative across the whole countdown, never per shutdown: leaving is guaranteed, but it cannot be bought with reboots |
| **R2** | Uninstall fully restores the machine | **Uninstall fully restores the machine whenever it is allowed to run.** While a session is locked the uninstaller is refused outright; when it does run, it still restores completely and still refuses to finish quietly |
| **R6** | No hiding, no rootkits, no AV evasion, no disabling Task Manager | **Documented Windows mechanisms only.** No kernel driver, no rootkit, no process hiding, no anti-debugging, no AV evasion. Task Manager, the installer, the uninstaller and the time and account settings pages *are* blocked while a session is locked, each through a journaled, reversible mechanism. **The registry editor stays unblocked** — the Task Manager policy value is re-asserted on every health tick instead, so editing it back by hand is friction rather than an escape (decision 5) |
| **R9** | — *(new)* | **Safe Mode and the master reset are untouchable.** No code path may block Safe Mode, delay the reset, shorten its availability, or make either conditional on any state. A change that could is a defect at the severity R1 failures used to carry |

### What this costs, stated plainly

Before this plan, Cloak's safety story was broad: Task Manager, the registry editor, Safe Mode
and the uninstaller were all guaranteed untouched, and the emergency unlock was minutes away.
After it, the safety story is exactly three things:

1. **Windows Safe Mode**, where Cloak's services do not run.
2. **The 48-hour reset** — 48 hours of credited time, at most 24 of it offline.
3. **The registry editor**, which stays unblocked (decision 5). It is not a *way out*, because
   the Task Manager value is re-asserted on every health tick, but it is not taken away either.

That is a deliberate trade and it is the reason Phase 8 comes before Phase 9. `docs/RECOVERY.md`
currently promises things that will stop being true; it is rewritten in Phase 8, not later.

---

## 3. Where the code actually is

Read out of `C:\Users\ASUS\Downloads\Cloak_v1`, not from the progress table.

**Done:** phases 0, 1, 2, 3, 4, 4.5, 5, 6a, 6b, 7a, 7c, 7d. Around 1,200 tests across five
workspaces — `shared`, `core`, `extension`, `watchdog`, `ui`.

**Working:** the session engine and state machine, the sealed journaled store, the monotonic
clock, the emergency unlock, the stop code, HMAC'd IPC over a named pipe, the watchdog, the
scheduler, the profile editors, the four enforcement adapters (hosts, firewall, DNS, process),
the enforcement journal, `cloak-recover`, and the interface wired to the real service.

**Outstanding before this plan starts:**

- Phase 7b — packaging and install — never built. It is absorbed into Phase 14 below.
- Three Windows gate steps still unrun: the Phase 5 visual pass, the Phase 4.5 step, the Phase 7a step.
- `npx playwright install chromium` on the Windows machine, so the layout check stops skipping.

**Relevant facts that shape the work:**

- `packages/shared/src/policy/protected-processes.ts:46-49` lists `taskmgr.exe`, `mmc.exe`,
  `control.exe`, `systemsettings.exe` and `regedit.exe` as **protected**. Cloak currently keeps all
  five alive on purpose. Phase 9 inverts that for the first four and keeps it for `regedit.exe`.
- `packages/shared/src/types/breaks.ts:51` declares `export type BreakRelief = 'none';` — a
  one-member union written so that adding relief would break every `switch` until someone had
  thought about it. Phase 12 is that someone — but there is **no `switch` on `BreakRelief`
  anywhere**, so the union will not do the work its comment promises. See the audit table in
  Phase 12.
- `packages/extension` exists and filters YouTube only. `CLOAK_EXTENSION_IDS` is empty, so it
  is installed nowhere and doing nothing. There is no bundling step; `tsc --build` emits bare
  `@cloak/shared` imports that no browser can resolve.
- `FROZEN_WHILE_LOCKED` (`packages/shared/src/ipc/contract.ts:235`) is the server-side refusal
  list that makes R5 real. Phase 8 adds a test asserting the reset methods are *absent* from it.
- Nothing anywhere in the codebase blocks Task Manager, the uninstaller, the installer, or the
  time or account settings. All five are new.

---

## 4. The one sequencing rule

> **The way out is built and proven before anything that makes leaving harder.**

From Phase 9 onward Cloak blocks its own uninstaller. If the reset has a bug after that point,
the machine's only remaining escape is Safe Mode and a hand-typed PowerShell command. So Phase 8
ships first, its gate is green on real Windows first, and every later phase re-runs it.

---

## 5. Two spikes, before their phases are written

Both settle an unknown that changes the shape of a phase. Neither is a feature.

**S1 — can a packed extension be force-installed on an unmanaged machine?**
**This is an architecture gate, not a scheduling question.** Its answer decides the shape of
Phase 11, so Phase 11 does not start until it is written down.

Build a `.crx` with a stable key — the manifest has no `key` field today, so generating one and
pinning the extension ID is part of the spike — then try `ExtensionInstallForcelist` against
Chrome, Edge and Brave on a Windows machine that is *not* domain-joined and *not* MDM-enrolled.

Test the failure mode; do not assume the cause. The common belief is that Chrome restricts
off-store extensions on unmanaged Windows, but on Windows the act of writing the HKLM policy key
is itself usually what makes Chrome consider the browser managed, and domain join may not be the
discriminator at all. Record *what* happens — silently ignored, installed then disabled, installed
and kept — for each of the three browsers separately, because Brave and Edge do not have to agree
with Chrome.

If force-install does not hold, the options are to publish to the Chrome Web Store and Edge
Add-ons (developer accounts, review latency, an update cadence Cloak does not control) or to accept
a user-loaded unpacked extension that can be removed at will. The second inverts the weight of
Phase 11: 11b's escalation ladder becomes the primary defence rather than a backstop, and it should
be planned as the larger half.

**Answered, 20 Sep 2026: force-install does not hold, and the cause is neither of the two
guessed above.** Tested for real: a stable-keyed `.crx`, a self-hosted update manifest served over
real HTTP with the `hash_sha256`/`size` proof current Chromium requires and the correct
`Content-Type: application/x-chrome-extension`, and `ExtensionInstallForcelist` set for both Edge
and Brave (Chrome is not installed on the test machine, so untested — a real gap, not assumed
clean) on an unmanaged, non-domain-joined machine. Both browsers accepted the policy value as
well-formed (`edge://policy` / `brave://policy` read `OK`) and neither installed anything —
confirmed directly against the registry, the local server's own access log, and the packed CRX's
embedded key, all correct, ruling out a configuration mistake on Cloak's side.

The actual cause, from [Chromium's own policy
definition](https://chromium.googlesource.com/chromium/src/+/HEAD/components/policy/resources/templates/policy_definitions/Extensions/ExtensionInstallForcelist.yaml):
*"On Microsoft Windows instances, apps and extensions from outside the Chrome Web Store can only be
forced installed if the instance is joined to a Microsoft Active Directory domain, joined to
Microsoft Azure Active Directory, or enrolled in Chrome Enterprise Core."* Not "writing the HKLM
key makes Chrome consider itself managed" (the plan's own guess above) and not silent rejection for
some unrelated reason — a categorical eligibility check, hardcoded, that never reaches the
manifest, the hash or the CRX at all on a machine in none of those three states. [Microsoft's own
troubleshooting doc](https://learn.microsoft.com/en-us/troubleshoot/microsoft-edge/development/self-host-extension-deploy)
for the identical mechanism in Edge lists three *other* causes and never needs this one, because
its audience is IT admins who are domain-joined by assumption — which is exactly why the plan's
own guess, made without testing, landed on the wrong mechanism.

**The restriction is specific to off-store extensions, which reopens the first fork rather than
settling on the second.** The same policy text says the eligibility check applies to "apps and
extensions from outside the Chrome Web Store" — meaning a Cloak extension actually *published* to
the Chrome Web Store (and Edge Add-ons) would force-install via this exact same
`ExtensionInstallForcelist` mechanism even on an unmanaged, non-domain-joined personal machine,
confirmed independently against [Google's own Chrome Enterprise
documentation](https://chromeenterprise.google/policies/extension-install-forcelist/) and a
real-world report of the identical behavior. So the choice the plan named — publish to the stores,
or accept a user-removable extension with 11b's escalation ladder as the primary defence — is not
decided by this spike after all; both remain genuinely open, and which one Cloak takes is a product
decision (a developer account, a public listing, review latency and an update cadence Cloak does
not control, versus a materially weaker extension layer) rather than one this spike can make.

**Decided by the owner, 20 Sep 2026: the second fork.** Phase 11 is built for a user-loaded
extension the user can remove at will, with **11b's escalation ladder as the primary defence, not
a backstop** — no developer account, no store review, no external update cadence. This is a choice
about tradeoffs, not a consolation: force-installing via the Chrome Web Store was a genuine, tested
option, not merely a distribution nicety, and it was declined anyway.

**S2 — can a small native helper read UWP window titles?**
Blocking the Settings *date and time page* rather than the whole Settings app needs the foreground
window's title, and Windows Settings is a UWP app (`SystemSettings.exe`). Build a minimal Win32
helper around `EnumWindows` / `GetWindowTextW`, confirm it reports that title, and measure its cost
at a 2-second poll. This is the chosen route (decision 3), so the spike exists to confirm it works
and to size it, not to choose between options. Fallbacks if it disappoints: `tasklist /v` if it
turns out to see UWP titles here, or blocking the whole Settings app, which is heavy-handed.
Blocks Phase 9.

---

## 6. Phases

Sizes are relative: **S** a sitting, **M** a few sessions, **L** a week of evenings, **XL** longer than that.

---

### PHASE 8 — The 48-hour reset, and the new rule set — **L**

*Sized **L**, not M. The countdown itself is a few sessions' work; retiring the emergency unlock
across 53 files, migrating the seal, and rewriting two documents is the rest of it.*

**Goal.** The guaranteed exit exists, is proven on real hardware, and is documented, before
anything is built that makes the machine harder to leave.

**Deliverable**

*`packages/core/src/reset/master-reset.ts`* — a countdown that does not depend on `SessionEngine`.

*Its own sealed file, `C:\ProgramData\Cloak\reset.json`* — deliberately **not** inside `state/`.
A corrupt session store is precisely the situation this feature exists for; it must not take the
reset down with it. If the seal fails, the reset reads as *not started* and a fresh one can begin.
That is fail-open, the opposite of the stop code's rule, and the direction is chosen on purpose:
for the exit, uncertainty must make leaving possible, not impossible.

*A real boot identifier, first.* Nothing in the codebase has one today. `ElapsedAnchor`
(`packages/core/src/clock/monotonic-clock.ts:71`) carries `uptimeSeconds` and *infers* a reboot
from uptime going backwards, which cannot tell one reboot from two and is not an identity. Phase 10's
restart lock needs the same primitive, so it is built here rather than twice: a `BootId` source
derived from the OS boot timestamp, behind a port with a fake, alongside the existing
`UptimeSource`. **`uptimeSeconds` stays in the anchor** — it is the second witness that makes
`min(wall, uptime)` mean anything, and dropping it would leave the wall clock unchallenged.

*Anchored timing* — `{ startedWall, startedMonotonic, uptimeSeconds, bootId, offlineCreditedMs }`,
re-anchored every 60 seconds.

- **Within a boot, service running:** credited elapsed comes from the **monotonic counter alone**,
  with the wall clock kept as a witness that logs anomalies and never contributes. Winding the
  clock forward credits nothing, and this part genuinely is what `ElapsedTracker` already does —
  `tick()` at `monotonic-clock.ts:160` adds `monoDelta` and its comment says the wall clock "is
  only ever a witness here, never a source". *(Corrected 17 Sep 2026: the draft said
  `min(wallGap, monotonicGap)`, which is `ElapsedTracker`'s rule for a gap it could not measure,
  not its rule for live ticking. Taking the minimum would let a script that winds the clock
  backwards once a second hold the countdown at zero for ever — an R9 violation, since no code
  path may delay the reset.)*
- **Across a reboot:** the gap *is* credited, which is a deliberate departure from
  `ElapsedTracker`. That code credits **zero** across a reboot and says why at
  `monotonic-clock.ts:188` — "rebooting must never shorten a session". For the exit the direction
  has to reverse, or a machine that is switched off nightly never finishes its reset.
- **The offline cap is cumulative, not per shutdown.** Total credit for time the service was not
  running is capped at **24 hours across the whole countdown**, tracked in `offlineCreditedMs` in
  the anchor. A per-shutdown cap would be no cap at all: wind the clock forward 24h, boot, shut
  down, wind it again, and the second boot finishes a 48-hour reset in ten minutes. Cumulative
  means at least 24 hours must be served with the service running, however many times the machine
  is rebooted, and the worst case a clock attack can buy is 24 hours.
- **Uptime decides whether a reboot happened; `bootId` is an identity signal only and may never
  grant offline credit on its own.** *(Ruling of 17 Sep 2026, correcting the draft, which had it
  the other way round — "only a genuine `bootId` change opens the offline path at all".)* A
  **decrease in uptime is always a reboot**, even when `bootId` is unchanged: two reboots inside
  one bucket derive the same identity, and uptime is the only witness that cannot be moved. A
  **changed `bootId` with no decrease in uptime is clock or identity drift** — the wall clock
  moved on a machine that never went down — and is credited as the same boot, bounded by
  `min(wallGap, uptimeGap)`, drawing **nothing** from the offline budget. Without that second
  condition, winding the clock would forge a reboot, because the identity is derived from the
  clock. A service restart within one boot is likewise bounded by `min(wallGap, uptimeGap)` and
  draws nothing from the offline budget: uptime proves the machine was up, so the time is
  verified rather than offline.
- Every offline credit is logged with the gap claimed, the gap granted, and the remaining offline
  budget, because this is the one arithmetic in the product a user has an incentive to attack.

*Consequence for the promise.* The reset takes at most 48 hours of credited time, of which at most
24 can be offline. A machine that is never switched on never finishes — which is the honest
statement, and the one `docs/RECOVERY.md` must make. "48 wall-clock hours regardless" is not
something Cloak can verify, so it is not something it should promise.

*`FileStore` grows a `delete`.* `packages/core/src/enforce/ports.ts:29` is read/write/exists today.
Tearing down `reset.json` by writing an empty string leaves an artifact that Phase 14's
byte-identical test will rightly notice, and Phase 9's `secedit` route needs to clean up an `.inf`
and an `.sdb`. Added here, with the fake, so Phase 9 and Phase 14 inherit it.

*RPC surface* — `reset.start`, `reset.status`, `reset.cancel`, `reset.complete`, all four
**excluded from `FROZEN_WHILE_LOCKED`**, with a test asserting their absence from that list rather
than inferring it from a call that happened to succeed.

*Interface* — a permanent entry point on the Active Session screen, on the failed-state screen,
and in the tray menu, showing a live countdown. Cancelling returns to zero; restarting begins at
zero. No partial credit, the same rule the emergency hold already uses.

*On completion* — end the session, `restoreAll()`, clear the stop code, return to `idle`. It is a
reset, not an uninstall. It also completes correctly when the service was down for the entire
countdown, because the anchor lives in its own file and is read at startup.

*The emergency unlock is retired.* You chose the fixed 48-hour reset **instead of** keeping the
quick exit, so `EmergencyUnlock` — reason, typed phrase, hold of up to two hours, password — comes
out. That leaves two doors, which is the shape you described:

| | Everyday exit | Forgotten-code exit |
|---|---|---|
| **Stop code** | PIN or passphrase, set before the session, ends it immediately | — |
| **48-hour reset** | — | Always available, no credentials needed, 48h credited / ≤24h offline |

This is a deletion with real blast radius — 53 files mention `unlock` or `emergency`:
`packages/core/src/emergency/emergency-unlock.ts`, the Emergency Unlock screen, the eight
`unlock.*` RPCs, the `unlock` field on `CoreState` (`contract.ts:45`), `EmergencyConfig` and its
`available` literal-`true` type, and every test that asserts R1 through the old path. All of it is
replaced by reset equivalents in the same phase, never left half-removed.

*Two migrations, or Phase 8 eats everyone's data.* Both were missing from the first draft of this
plan and neither is optional.

- **The seal — and a correction to what actually breaks.** This bullet originally said that
  removing `EmergencyConfig` changes the canonical hash of every stored profile, so "the first
  launch after Phase 8 reads every profile as tampered". Measured in step 8.3, that is **wrong**.
  The HMAC is computed over the payload *as stored*; a v1 file's payload still contains
  `emergency`, deleting a TypeScript field changes no bytes on disk, and a v1 file verifies
  against the same key exactly as it always did. A loaded policy also keeps the property at
  runtime after the type forgets it, so its `policyHash` still matches. `config.json` stores no
  `policyHash` at all, and `.cloak.json` exports are unsealed plain JSON, so neither is a
  re-sealing problem.

  The real hazard is `policyHash` (`policy/freeze.ts:30`), one step later and quieter. The moment
  anything rebuilds, normalises or re-freezes a loaded policy the field vanishes, the recomputed
  hash differs, `isPolicyUnmodified` reports a mismatch, and `decideRecovery` sends a live locked
  session to `failed` — which under R4 keeps every restriction applied, leaving the 48-hour reset
  as the user's only exit. A migration bug that costs somebody two days.

  So the remedy stands but gains its load-bearing half: bump `SEAL_VERSION` (`store/seal.ts`,
  whose comment already anticipated this — "so a future change can migrate rather than read
  garbage"), and add a v1→v2 reader that strips `emergency` **and recomputes any `policyHash`
  stored beside a stripped policy**. Stripping without rehashing *manufactures* the failure above
  rather than preventing it; `tests/phase8/migration.test.ts` asserts both directions. The strip
  is switched on in step 8.4, in the same change that deletes the last reader of
  `policy.emergency` — activating it earlier would make a migrated session throw on a property of
  `undefined`.
- **The history.** `'emergency-unlocked'` is not only a type. It is a member of `SessionOutcome`
  (`types/session.ts:80`), matched by the regex at `types/stats.ts:63`, and counted into weekly
  totals at `types/stats.ts:253`. History lines already on disk contain it. It is **retained as a
  read-only historical outcome**: no new record can be written with it, and every existing one
  still parses and still aggregates. Deleting the value would silently drop past sessions out of
  the statistics.

One existing behaviour survives and gets better: a `settings.json` that fails its seal already reads
as *no stop code*. Today that leaves the long hold as the only way out; after this phase it leaves
the 48-hour reset, which is the same rule pointing at the new floor. A session still cannot start
without a stop code (`SessionEngine.start` already refuses), so the everyday door always exists.

*Documentation* — R1, R2, R6 rewritten and R9 added in `docs/DEVELOPMENT_PLAN.md`;
`docs/RECOVERY.md` rewritten so it stops promising what Phase 9 will take away;
`scripts/check-recovery-doc.mjs` extended to assert the reset's timings and paths are read out of
the source rather than typed into the prose.

**Exit test — `npm run verify:phase8`**

1. `reset.start`, `reset.status`, `reset.cancel`, `reset.complete` are absent from `FROZEN_WHILE_LOCKED` — asserted against the list itself
2. Start a reset, wind the wall clock forward 48h → remaining unchanged, one `CLOCK_ANOMALY` logged
3. Start a reset, `SIGKILL` the service, restart it with the **same `bootId`** → remaining is correct, and nothing is drawn from the offline budget
4. Simulated reboot (new `bootId`) with an 8h gap → 8h credited; with a 72h gap → 24h credited and logged
5. **The two-reboot attack:** reboot with a 24h claimed gap, then reboot again with another 24h claimed gap → **24h credited in total, not 48h**, offline budget exhausted, both grants logged. This is the test the whole timing design exists for
6. Ten reboots each claiming 23h → still 24h total credited
7. A reset that runs entirely with the service up → completes at exactly 48h with the offline budget untouched
8. Destroy `state/` entirely → the reset is still startable and still completes
9. Corrupt `reset.json` → reads as not started; a fresh reset starts cleanly. A `reset.json` with a *valid shape and a forged `startedWall`* fails its seal and also reads as not started — fail-open against corruption, fail-closed against forgery
10. Complete a reset during a locked **maximum** session → session ends, `restoreAll()` runs, stop code cleared, machine byte-identical to before the session. This is the R2 check, run through the new exit
11. Cancel at 99% → a restart begins at 0
12. No `unlock.*` RPC remains in the contract, and no screen renders an emergency-unlock affordance — asserted by scanning the contract and the renderer, not by a call that happens to fail
13. **Migration:** a profile, a `.cloak.json` export and a sealed live snapshot all written by a pre-Phase-8 build load cleanly, re-seal at v2, and do **not** produce `TamperedStateError` or a `failed` state
14. **Migration:** a history file containing `session-emergency-unlocked` still parses and still aggregates into the weekly totals
15. `FileStore.delete` removes `reset.json` with no residue, and is safe to call on a path that is not there
16. **Windows:** on real hardware, a locked session plus a full reset driven by an injected clock source → hosts, firewall, DNS all clean afterwards
17. **Windows:** a real reboot mid-reset changes `bootId` and credits the real gap — the one step that cannot be faked with an injected clock

**Gate.** Linux 1–15, then Windows 16–17. **No later phase begins until this is green.**

---

### PHASE 9 — Hard lockdown — **L**

**Goal.** The five blocks, each through a documented mechanism, each journaled, each exactly reversible.

**Deliverable**

Five new flags on `LockdownCapabilities` in `packages/shared/src/types/lockdown.ts`:

```ts
blockTaskManager: boolean
blockUninstaller: boolean
blockInstaller: boolean
blockTimeSettings: boolean
blockAccountSettings: boolean
```

Off at Light, **on at Strict and Maximum** — matching how Cold Turkey ships them. *Assumption:
confirm if you want these Maximum-only.*

A new `HardeningEnforcer` behind the existing `Enforcer { apply, verify, restore }` seam
(`packages/core/src/service/enforcer.ts:55`), written against the same `CommandRunner` and
`FileStore` ports so its command lines are asserted on Linux and only their execution needs Windows.

| Block | Mechanism | Reversal |
|---|---|---|
| **Task Manager** | `DisableTaskMgr = 1` under `HKU\<sid>\Software\Microsoft\Windows\CurrentVersion\Policies\System` — **the interactive user's SID, resolved at apply time, never the literal `HKCU`** (see below). Plus `taskmgr.exe` comes off the protected list while the capability is on. Re-asserted on every health tick, so deleting the value by hand is friction rather than an escape | Registry value restored to its recorded prior state, **including "did not exist"** — the distinction the DNS adapter already learned the hard way |
| **Uninstaller** | The NSIS uninstaller asks the service whether a session is locked and refuses with a plain message naming the reset. Belt and braces: the uninstaller's own filename on the kill list | Nothing persistent |
| **Installer** | The installer filename and window title on the kill list, so reinstalling over a locked session is refused | Nothing persistent |
| **Time and date** | Remove `SeSystemtimePrivilege` from the user via `secedit`, recorded by export before the change. Plus `timedate.cpl` and the Settings date/time page closed by window title. Plus `mmc.exe`, so the policy cannot be edited back | Privilege restored from the recorded export |
| **Account settings** | The Settings Accounts page closed by window title; `netplwiz.exe` and `lusrmgr.msc` on the kill list (`mmc.exe` already covered above) | Nothing persistent |

Window titles come from the native helper (decision 3), with `tasklist /v /fo csv` as the fallback — **subject to S2**.

#### `HKCU` is a trap here

The service runs as LocalSystem. `HKCU` for a SYSTEM process is SYSTEM's own hive, not the logged-in
user's, so `reg add HKCU\...\DisableTaskMgr` writes somewhere nothing will ever read and the block
silently does nothing. The target must be `HKU\<sid>` with the interactive user's SID resolved at
apply time.

This is the exact failure the gate design cannot catch on its own: a golden snapshot of
`reg add HKCU\...` passes on Linux for ever and fails only on real Windows, quietly. So Phase 9
adds an assertion that the hive was **resolved from a SID** rather than hardcoded, and the
snapshot contains a fake SID rather than `HKCU`.

#### Which processes actually come off the protected list

The first draft said "Task Manager leaves the list; nothing else does." That was wrong by a factor
of four. `packages/shared/src/policy/protected-processes.ts:46-49` protects `taskmgr.exe`,
`mmc.exe`, `control.exe` and `systemsettings.exe` — and the mechanism table above needs all four:

| Process | Needed for | Decision |
|---|---|---|
| `taskmgr.exe` | the Task Manager block | **Comes off** while the capability is on |
| `control.exe` | `timedate.cpl` opens through it | **Comes off**, scoped to a `timedate.cpl` command line |
| `systemsettings.exe` | the Settings date/time and Accounts pages | **Comes off**, scoped by window title — never closed on title match alone |
| `mmc.exe` | `lusrmgr.msc`, and editing the time policy back | **Comes off**, scoped to the offending snap-in |
| `regedit.exe` | could delete `DisableTaskMgr` | **Stays protected** — decision 5 |

"Scoped" is doing real work in that table: three of the four are closed only when a title or
command line identifies the offending window, not whenever the process exists, because
`systemsettings.exe` is also the Bluetooth page and `control.exe` is also the printer queue.

`isProtectedProcess` is a frozen module-level list read through static imports at
`packages/core/src/enforce/process.ts:92` and `packages/shared/src/policy/app-matcher.ts:89,113`.
Making it capability-conditional is a signature change across those three call sites plus tests —
small, but it is real work the table used to hide. Note also that there is **nothing to journal or
restore** for the list itself: it is in-memory, rebuilt from source on every process start. The
first draft's "protected list restored" was a category error and has been removed.

The list keeps `explorer.exe`, `csrss`, `winlogon`, `lsass`, `services`, the accessibility tools,
the security software and Cloak's own processes, and that check still runs immediately before the
terminate call, not when the policy is compiled.

**Exit test — `npm run verify:phase9`**

1. Golden snapshots of every registry write and `secedit` invocation
2. **No registry write targets a literal `HKCU`** — asserted by scanning the adapter's emitted command lines; the hive must come from a resolved SID
3. `restore()` is an exact inverse, including a value that did not exist before
4. Protected-process invariant holds: `winlogon`, `csrss`, `lsass` are never in the terminate set, even when named in a policy
5. `regedit.exe` is never in the terminate set, at any lockdown level, with every capability on — decision 5, asserted like the safety floor it is
6. The four conditionally-unprotected processes are protected again the moment the capability is off, and `control.exe` / `systemsettings.exe` / `mmc.exe` are **not** closed when the window title or command line does not match
7. Deleting `DisableTaskMgr` by hand → re-asserted within one health tick
8. Crash between apply and journal commit → next boot detects and completes the restore, including registry and privileges
9. The 48-hour reset still starts and completes with all five blocks active — **R9 regression**
10. **Windows:** open Task Manager during a locked strict session → refused. Attempt to uninstall → refused with the message. Attempt to change the clock → refused. Attempt to open Accounts → refused
11. **Windows:** the Bluetooth Settings page and the printer queue stay open during a locked strict session — the scoping actually scopes
12. **Windows:** session ends → hosts byte-identical, zero Cloak firewall rules, DNS restored, `DisableTaskMgr` back to its prior state, `SeSystemtimePrivilege` restored

**Gate.** Linux 1–9, then Windows 10–12. Test 12 is the new most-important test in the project.

---

### PHASE 10 — Lock types — **M**

**Goal.** Five of Cold Turkey's seven locks, as the session's primary lock rather than an
emergency exit.

**Deferred, by owner decision 20 Sep 2026: `randomText` and `restart`.** Scope cut to reduce
what this phase has to get right in one pass, not a judgment that either is unneeded. Both stay
in the plan as future work rather than being deleted from it:

- **`randomText`** was entirely new — Cloak has no random-text challenge today — and carries its
  own generation, scoring and error-position UI. None of the other five locks need that.
- **`restart`** was the second consumer of the `bootId` primitive built in Phase 8 (the first and
  primary consumer is the master reset's own reboot detection, which does not depend on this lock
  existing at all). `bootId` is unaffected by this deferral — it already shipped in Phase 8 and
  keeps doing its Phase 8 job either way. What is deferred is only the lock type that would have
  read it a second time.

Reopening either later is additive: a new arm on the `LockSpec` union, its own exit test, no
change to the five below.

**Deliverable.** A `LockSpec` union chosen at commit and frozen into the snapshot:
`timer | timeRange | delay | schedule | password`.

- **delay** — 1 minute to 40 days, on the monotonic clock
- **timeRange** — changes permitted, or refused, between times of day on chosen days
- **schedule** — no changes during a scheduled block, or from a day before one starts
- **password** — the existing stop code, promoted to a first-class lock type
- **timer** — what sessions already do

**Exit test — `npm run verify:phase10`**

1. Property test: no sequence of ≤8 events satisfies any lock early
2. Every lock type survives a `SIGKILL` of the service with its state intact
3. The 48-hour reset completes under **every** lock type — R9 regression, parameterised over the union so a new lock type cannot be added without it
4. Windows: `check-enforcement.mjs` — R2 still holds

(The property test that a machine rebooting twice does not satisfy a lock twice over is
`restart`'s own exit test, deferred with it.)

---

### PHASE 11 — The website extension, Chromium — **XL**

The long pole. **Gated on S1** — not merely "blocked by", because S1 does not just schedule this
phase, it decides its architecture. If off-store force-install does not work on an unmanaged
machine, the choice is a store submission (developer accounts, review latency, an update cadence
Cloak does not control) or an extension the user can remove at will, and the second one makes 11b
the larger half of the phase rather than the smaller. Do not begin 11a until S1 has an answer
written down.

Split in two because 11a is testable in the sandbox and 11b needs a browser on real Windows.

**What the current manifest is missing.** `packages/extension/src/manifest.json` has no
`declarativeNetRequest`, no `tabs`, no `<all_urls>` host permission, and — relevant to S1 — no
`key`, so there is no stable extension ID to force-install yet. Generating that key and pinning
the ID is the first task of 11a and a precondition of S1's own test.

#### 11a — the extension becomes a real website filter

- `decideWebsite(url, policy)` in `@cloak/shared`, following exactly the `decideYouTube` pattern:
  one decision function shared by the extension, the history and the policy preview, so the filter
  cannot drift from what the interface promised
- Matching the current `domain-matcher` does not do: full-URL and path rules, `*` wildcards in any
  position, search-keyword rules, `*.*` as "everything", `*.xxx`, `file://` rules, and per-block
  exceptions
- An **esbuild bundling step** producing a loadable MV3 extension — manifest, single-file service
  worker, content script, block page. This is the gap the handoff already records
- The block page, with the message
- Blocking via `declarativeNetRequest` for the bulk, and `webNavigation`/`tabs` for what DNR cannot
  express: background tabs, embedded content, closing `chrome://` and extension-store tabs.
  **The split is wider than "bulk plus exceptions" suggests** — search-keyword rules and `*.*`
  do not map onto a DNR `urlFilter`, and static rulesets have a count limit, so several of the
  matchers listed above will run on the slower `webNavigation` path. Budget for that rather than
  discovering it when the rule count is exceeded

#### 11b — the service stops trusting the browser

- The extension's policy fetch **is** its heartbeat, extended from YouTube to the whole policy —
  `youtube-guard.ts` already works this way and generalises
- **Escalation order — hosts first, kill last.** The draft had a 60-second grace period whose
  expiry closed the browser. That inverts the layer that already works. Today's mechanism is
  `FILTER_TIMEOUT_MS = 30_000` in `youtube-guard.ts:34`, and the response is to sink the site at
  the hosts and firewall level, where the browser has no say. Killing a browser has failure modes
  the hosts layer does not: a Chrome update that restarts extensions, a corrupted extension
  profile, or a bug in Cloak's own heartbeat produces a kill loop against a browser the user keeps
  reopening, and it costs them every open tab. So:
  1. Filter unheard from for 60s → **sink the denylist at the hosts layer.** The session is
     protected from this moment; everything after it is about restoring the good experience.
  2. Still unheard from *and* the browser is observed reaching blocked hosts → close the browser,
     once, with a message naming the reason.
  3. Never a repeat kill inside one minute, and never more than three in a session — after that
     the hosts layer holds the line and `PROTECTION_DEGRADED` explains why.
- **Unsupported browsers:** a browser with no Cloak extension is unfiltered, so the denylist is
  sunk for it at the hosts layer at Strict and above. Closing it is the same escalation as above,
  not the first response. Detection is by process name, which is a maintenance list — enumerate it
  explicitly (Firefox, Opera, Vivaldi, and the Chromium forks) rather than treating "not Chrome,
  Edge or Brave" as a browser, or every Electron application on the machine becomes a target
- **Incognito:** the extension must hold incognito permission, and a browser without it is treated
  as unfiltered — which now means "hosts layer, then escalate", consistently with the above
- **Fail closed:** no filter means the hosts layer sinks the denylist, exactly as the Fortress does
  today. This is the primary mechanism, not the backstop

**Exit test — `npm run verify:phase11a` / `:11b`**

1. Path, wildcard, keyword and `*.*`-with-exceptions cases against `decideWebsite`, including the
   `notexample.com` subdomain trap that Phase 1 already caught once
2. The bundle loads in a real Chromium and blocks a real navigation
3. The bridge refuses a web page, a different extension, and a wrong token — and a refused request
   does not count as the filter being alive
4. The escalation ladder in order: filter goes quiet → hosts sink first, browser still running; only a browser observed reaching a blocked host is closed; the kill rate limit holds and the third failure degrades rather than looping
5. An Electron application is never mistaken for an unsupported browser
6. **Windows:** extension force-installed by policy; disabling it sinks the denylist within the grace period and closes the browser only on the second stage; incognito is covered
7. **Windows:** `check-enforcement.mjs` — the policy now changes which hosts are sunk, so R2 must still hold

---

### PHASE 12 — Breaks that unblock — **L**

You chose real relief. Phase 4.5 deliberately refused it, so this names what replaces that reasoning.

**Deliverable**

- `BreakRelief` grows from `'none'` to `'none' | 'full'`. **Do not rely on the compiler to find the
  call sites.** The one-member union was written so that "every `switch` stops compiling until it
  has been considered" — but there is no `switch` on `BreakRelief` anywhere in the codebase. Its
  only consumers are the `relief` field on `BreakPolicy` and a single `!==` comparison. Widening
  the union will break exactly one line and otherwise compile clean, which is the most dangerous
  possible outcome. So the audit is manual and enumerated:

  | Site | What it does today | What Phase 12 must do |
  |---|---|---|
  | `core/src/policy/validate.ts:100` | **Rejects** any relief but `'none'` outright | Rewrite: `'full'` becomes valid, and validate the relief plan itself |
  | `shared/src/types/breaks.ts:1-41` | A long doc comment arguing relief must never exist | Rewrite, keeping the part that survives — breaks are frozen before the lock |
  | `shared/src/types/breaks.ts:27` | Asserts breaks are not in `WEAKENING_OPERATIONS` | No longer true of a relieving break; correct it |
  | `shared/src/ipc/contract.ts:187-193` | Documents `break.start`/`break.end` as non-weakening | Reclassify: a relieving break weakens, so the *configuration* of one is frozen while locked even though starting one is not |
  | `core/src/session/session-machine.ts:53` | `WEAKENING_OPERATIONS`, six members | Decide whether a relieving break needs a member here, and say why either way |
  | `core/src/session/break-timer.ts` | Pauses the clock, touches nothing else | Gains the re-apply seam |
  | `core/src/policy/defaults.ts` | Seeds `relief: 'none'` | Unchanged default — relief is opt-in |
  | `shared/src/types/breaks.ts:83,93` | The field and its default | Widened type, same default |

  A test that fails if a ninth site appears — a source scan for `relief` with an allowlist of the
  above — is cheaper than rediscovering this in Phase 13
- Break types: **Pomodoro**, **allowance** (rolling window, or per block / day / week / month with a
  refill time), **reward** (earned at a ratio, expiring per period), **sessions** (a count of uses),
  plus random-text and delay gates on *starting* a break
- **Every break is configured before the lock and frozen with the snapshot.** A break cannot be
  created, lengthened, or changed to another type mid-session. Without that, this feature is a bypass
  with a friendly name — which is what the original refusal was about, and the part of it worth keeping
- The 45-minute hard cap (`BREAK_HARD_MAX_MS`) stays for a single break
- Enforcement: relief is a re-apply with a relief plan; break end is a re-apply with the real plan.
  The journal must survive apply → relief → re-apply leaving no residue
- **Fail closed at break end:** the health check verifies the real policy is back within one tick.
  A failed re-apply means `PROTECTION_DEGRADED` and the break does **not** extend itself

**Exit test — `npm run verify:phase12`**

1. Apply → relief → re-apply → session end leaves the machine byte-identical. R2, through a break
2. Service killed *during* relief comes back **blocked**, not relieved
3. Allowance, reward and session accounting under clock tampering in both directions
4. A break cannot outlive its session, and cannot be started after the session ends
5. The frozen-break rule: every mid-session mutation of a break is refused server-side
6. The source scan over `relief` finds no site outside the audited eight
7. `validate.ts` accepts `'full'` and still rejects an unknown relief value — the old test at `validate.test.ts:238` inverted, not deleted
8. Windows: real relief on real hardware — a blocked site opens during the break and is blocked again after it

---

### PHASE 13 — Statistics — **M**

Per-site and per-app time, top lists, keyword search across entries, incognito included, JSON export,
deletion. Tab attribution comes from the extension, application attribution from the sweeper. Nothing
leaves the machine (R7 unchanged). Framed neutrally, as §22 of the blueprint already requires.

---

### PHASE 14 — Packaging, signing, install — **L**

Absorbs the old Phase 7b, which is now larger than it was.

- electron-builder NSIS, `requireAdministrator`; registers both services; generates the IPC secret
  and DPAPI keys; restricts the pipe ACL
- Writes the extension force-install policy keys and ships the packed extension
- **The uninstaller checks the lock state and refuses while locked** (Phase 9), and still runs
  `restoreAll()` before removing files when it is permitted to
- `cloak-recover.exe` and the rewritten `RECOVERY.md` ship alongside
- **Code signing.** An unsigned application that blocks Task Manager, its own uninstaller and its own
  installer is the exact profile Defender and SmartScreen exist to flag. Budget for a certificate, or
  expect warnings on every install and possible quarantine. This is the one item on the plan that costs money

**Exit test — `npm run verify:phase14`**

1. Install → 2-minute session → uninstall attempt **refused** → session ends → uninstall **succeeds** → hosts, firewall, DNS, registry, privileges all clean
2. Install → lock → Safe Mode → machine unrestricted, manual commands work → normal boot → state consistent
3. A 48-hour reset completes on an installed build, not just a dev build
4. `cloak-recover.exe` restores a deliberately corrupted install
5. Full suite green, coverage thresholds met

---

## 7. The standing regression suite

From Phase 9 onward, every gate re-runs:

- **R1 + R9** — the 48-hour reset completes at every lockdown level, under every lock type, in every state including `failed`
- **R1 offline cap** — the two-reboot attack still credits 24 hours, not 48. Re-run every phase, because any code that touches the anchor can break it
- **R2** — apply → restore leaves the machine byte-identical, now including registry values and user privileges
- **R5** — the weakening RPCs are refused while locked
- **R8** — killing the interface never affects enforcement
- **New** — a source scan asserting nothing anywhere writes a key that could disable Safe Mode
- **New** — a source scan asserting no registry write targets a literal `HKCU`
- **New** — `regedit.exe` is in the protected set under every capability combination

A phase is not done if any of these regress.

---

## 8. What still stays out

Unchanged from the original plan, and not softened by anything above:

- No kernel driver, no rootkit, no process hiding, no anti-debugging, no AV evasion
- **Never blocking Safe Mode**
- No keylogging, screenshotting, or uploading anything
- No donate-for-a-break feature — it needs payments, and the core product takes no paid dependencies
- No macOS-only features, since Cloak is Windows-only

---

## 9. Order of work

```
  clear 3 outstanding Windows steps      housekeeping, one evening
            ↓
  S1 + S2 spikes                         S1 gates Phase 11's architecture,
            ↓                            S2 gates Phase 9's mechanism
  PHASE 8   the 48h reset + rule rewrite  ← the floor, first
            ↓                              includes bootId, FileStore.delete,
            ↓                              and the seal migration
  PHASE 9   hard lockdown                 ← the thing you asked for
            ↓
  PHASE 10  lock types (5 of 7 — randomText  consumes bootId from Phase 8, when
            and restart deferred)              restart is reopened
            ↓
  PHASE 11  the extension (a then b)      ← the long pole; shape set by S1
            ↓
  PHASE 12  breaks that unblock
            ↓
  PHASE 13  statistics
            ↓
  PHASE 14  packaging, signing, install
```

---

## 10. Decisions — confirmed 17 Sep 2026

1. **The five hard blocks switch on at Strict.** Maximum stays available as an upgrade, chosen
   *before* a session starts and never during one. Nothing new is needed to enforce that:
   the level is frozen into the snapshot at commit, and there is no RPC that can change it at all.
   *(Corrected: the draft said `setLockdownLevel` "is already refused while locked, alongside the
   other five weakening RPCs". It is a `WeakeningOperation` at `session-machine.ts:59` — an
   internal state-machine guard — not an RPC, and it is not in `FROZEN_WHILE_LOCKED`. The
   conclusion stands; the cited mechanism was the wrong list.)*
2. **The 48-hour reset credits at most 24 hours of offline time in total** — cumulative across the
   whole countdown, not per shutdown. *(Changed from the draft, which had it per shutdown and so
   had no cap at all: two reboots with a clock wind would have finished a 48-hour reset in ten
   minutes. This is the single most consequential correction in this revision.)* The promise
   becomes "48 hours of credited time, at most 24 of it offline", and `docs/RECOVERY.md` says so
   in those words.
3. **The native helper is the preferred route, not the fallback.** *(Changed from the draft, which
   had it the other way round.)* A small Win32 helper calling `EnumWindows` / `GetWindowTextW` reads
   UWP window titles properly, which `tasklist /v` may not; `tasklist /v` becomes the fallback only
   if the helper causes trouble. It pays for itself twice — window titles in Phase 9, and foreground
   time attribution for the statistics in Phase 13. **S2 is rewritten to match:** build the helper
   first and confirm it sees the Settings app's title, rather than testing `tasklist` and hoping.
4. **Multiple concurrent blocks wait for V3.** Cold Turkey's per-block exceptions and per-block
   schedules map onto Cloak **profiles** while the single-session model stands.
5. **`regedit.exe` stays on the protected list.** *(New in this revision — the draft did not
   address it.)* The Task Manager block is a registry value a user can delete in five seconds with
   a tool `docs/RECOVERY.md` promises never to block. Rather than take that promise away, the
   value is **re-asserted on every health tick**, so editing it back yields a Task Manager that
   closes again within seconds. That makes the block friction rather than a wall, which is the
   honest description of what a reversible registry policy can ever be — and it keeps one more
   documented, non-destructive tool in the user's hands. `mmc.exe`, `control.exe` and
   `systemsettings.exe` do come off the list, scoped by window title or command line.

   **Accepted 17 Sep 2026.** The Task Manager restriction is therefore specified as *enforceable
   friction, not an absolute barrier*: Cloak re-asserts it on every health tick if the registry
   policy is modified, and no phase may later describe it as unbreakable. Anyone reopening this
   should reopen it here rather than by quietly hardening Phase 9.

---

## 11. Revision log — 17 Sep 2026

What the validation pass changed, and why. Read this before trusting any memory of the draft.

| # | Draft said | Now says | Why |
|---|---|---|---|
| 1 | Offline credit capped at 24h **per shutdown** | Capped at 24h **cumulatively** across the countdown | Per-shutdown is not a cap. Wind the clock 24h, reboot, repeat — a 48-hour reset finishes in ten minutes. This defeated the plan's central promise |
| 2 | "Winding the clock forward credits nothing, exactly as `ElapsedTracker` already does" | The within-boot rule matches `ElapsedTracker`; the across-reboot rule **deliberately inverts** it | `ElapsedTracker.resume` credits **zero** across a reboot and says why at `monotonic-clock.ts:188`. The draft claimed continuity with code that does the opposite |
| 3 | Anchor is `{ startedWall, startedMonotonic, bootId }` | `bootId` is built in Phase 8 as a new primitive; `uptimeSeconds` stays in the anchor | No boot id exists anywhere. `ElapsedAnchor` infers a reboot from uptime going backwards, which cannot tell one reboot from two. Dropping `uptimeSeconds` would also remove the second witness `min(wall, uptime)` depends on |
| 4 | Retiring the emergency unlock is a deletion | Plus **two migrations**: a `SEAL_VERSION` bump, and `'emergency-unlocked'` retained as a read-only outcome | `canonicalize` hashes the whole policy, so removing `EmergencyConfig` invalidates every stored profile, snapshot and export. `'emergency-unlocked'` is in history files already on disk |
| 5 | "Task Manager leaves the list; nothing else does" | Four processes come off, scoped; `regedit.exe` stays (decision 5) | `mmc.exe`, `control.exe` and `systemsettings.exe` are all on the protected list and all needed by the mechanism table. "Protected list restored" was also dropped — the list is in-memory, there is nothing to journal |
| 6 | `DisableTaskMgr` under `HKCU` | Under `HKU\<sid>`, resolved at apply time, with a test forbidding literal `HKCU` | The service runs as LocalSystem, so `HKCU` is SYSTEM's hive. The block would have silently done nothing, and the Linux golden snapshot would have passed for ever |
| 7 | Widening `BreakRelief` makes "every `switch` stop compiling" | An enumerated eight-site manual audit, plus a source scan | There is no `switch` on `BreakRelief`. Widening it breaks one `!==` and otherwise compiles clean — the most dangerous outcome available |
| 8 | Grace-period expiry closes the browser | Hosts layer sinks first; the browser is closed only as a second stage, rate-limited | Killing first risks a kill loop on an unrelated extension failure and costs the user their tabs. The hosts layer already works and the browser has no say in it |
| 9 | `FileStore` read/write/exists | Gains `delete` in Phase 8 | `secedit` temp files and `reset.json` teardown need it, and Phase 14's byte-identical test would have caught the residue late |
| 10 | "Only a genuine `bootId` change opens the offline path at all" | **Uptime** decides whether a reboot happened; `bootId` is identity only and never grants credit alone | The identity is derived from `wallClock - uptime`, so a clock jump moves it. Trusting it would have let winding the clock forge a reboot — the one transition that opens the offline path. Found while building step 8.1; ruled on by the owner the same day |
| 11 | Live credit is `min(wallGap, monotonicGap)` | Live credit is the **monotonic delta alone**, wall clock as witness only | That was `ElapsedTracker`'s rule for a gap it could not measure, not for live ticking — `tick()` adds `monoDelta` and nothing else. Taking the minimum lets a loop that winds the clock back once a second hold the countdown at zero for ever, which R9 forbids |

Two things were also **re-sized**: Phase 8 from **M** to **L**, and S1 from "blocks Phase 11" to
"gates Phase 11's architecture". Decision 1's justification was corrected — the conclusion held,
the cited mechanism was the wrong list.

**Not verified in that pass:** the suite was read, not run. The "around 1,200 tests" figure at §3
is still inherited from the handoff rather than counted.

---

## 12. Decision — 20 Sep 2026

**Phase 10 ships five of its seven lock types.** `randomText` and `restart` are deferred, not
cancelled — see Phase 10's own entry in §6 for the reasoning and what reopening either later
costs (additive: one new `LockSpec` arm and its own exit test, no change to the other five).
Owner's call, made to reduce what a single pass of this phase has to get right at once.

Phase 8's `bootId` is unaffected: it already shipped, and its primary job — telling the master
reset's reboot detection one reboot from two — does not depend on `restart` existing. Only the
second, planned-but-not-yet-built consumer of it is deferred.

## 13. Decision — 20 Sep 2026

**Phase 11a is done; 11b is deferred, by the owner's own instruction** ("start building phase
11 now we'll deal with after extension got build"). Exit tests 1–3 pass; 4–7 are 11b's and
untouched. `verify:phase11a` is wired up and green on real hardware, including exit test 2 —
a real Chromium loading `dist-ext/` and blocking a navigation.

**One real scoping cut inside 11a, made while building it, not decided in advance:** the plan
called for `declarativeNetRequest` for bulk blocking with `webNavigation`/`tabs` as the
fallback for what DNR cannot express. This ships `webNavigation`/`tabs` alone — the same
mechanism the YouTube Fortress already used successfully — for every website rule, bulk and
exception alike. DNR was not attempted and abandoned; it was not started, because
`webNavigation` already answers the correctness question exit test 2 asks (does a real
navigation actually get blocked) with no ruleset-count budgeting, no `urlFilter` translation
of keyword/wildcard patterns, and no second code path to keep in step with `decideWebsite`.
What DNR would add on top — surviving a killed service worker without waiting for it to wake,
and lower per-request overhead at high tab counts — is a real gap against the plan's letter,
worth reopening, and not a correctness gap against what phase 11a promised to prove. Left in
`tests/README.md`'s phase 11 section and `verify:phase11a`'s own printed output rather than
only here, so it is not a decision someone has to already know to find.

**A real bug this phase's own exit test 2 exists to catch, and did:** the manifest shipped
with no `alarms` permission. `background.ts` calls `chrome.alarms.create()` at the top of the
service worker's first tick; without the permission that call throws, and the throw silently
aborted every registration written after it in source order — including
`webNavigation.onBeforeNavigate`, the line that makes the extension filter anything at all. No
unit test could have found this: nothing before this phase ever ran the bundle in a JS engine
with a real `chrome` global, because the bundling step exit test 2 also builds did not exist
yet either. Fixed by adding `alarms` to `manifest.json`'s permissions.

**Not built in this pass, independent of 11b's deferral:** a UI editor for
`websites.urlRules` — the field exists, is validated, and is enforced, but is set today only
by editing a profile's JSON directly. Reopening this is additive and does not touch anything
11a shipped.

## 14. Decision — 20 Sep 2026 (later the same day)

**Phase 11b is done**, on the same instruction that started it ("move to 11b phase and
complete that... with test"). Exit tests 1–5 now pass; 6–7 need a real Windows desktop and a
real browser and are written up step by step in `tests/phase11/WINDOWS.md`, in the same spirit
as phase 9's Check H1 and phase 8's Check W1. `verify:phase11b` is wired up and green
(typecheck, lint, format, the full suite at 94%+ coverage on every axis, and the
escalation-ladder acceptance test).

**A gap in 11a's own work, found while building 11b and fixed as part of it, not a new
decision:** the plan named "generate the key, pin the id" as 11a's first task, and it was
missed — `manifest.json` shipped with no `key`, and `CLOAK_EXTENSION_IDS` (`blocklist.ts`)
stayed the empty placeholder its own comment said it would until the extension was signed.
11b's whole mechanism depends on the bridge actually authorising the real extension, so this
had to be fixed before anything else in this phase could be tested meaningfully. Fixed with
`scripts/generate-extension-key.mjs`, and checked from both directions: `fortress.test.ts`
confirms the bridge accepts the pinned id, `website-extension.test.ts` confirms a real
Chromium loading `dist-ext/` derives that same id from the manifest's `key`. The private key
is kept outside the repository (`generate-extension-key.mjs` prints it once and says so) —
for a user-loaded, never-published extension it protects nothing a Web Store listing would,
since the manifest's public `key` field is all Chrome ever needs to keep the id stable, but
losing it would still mean regenerating and re-pinning everywhere the old id was written down.

**One real, deliberate change to a shipped default, found the same way:** `firefox.exe` came
out of `BASELINE_APPS` (`defaults.ts`). It had been on the Study, Deep Work and Coding
profiles' `apps.allow` since before this phase existed, seeded as one of the "almost everyone
needs this" browsers `catalogue.ts`'s own history explains. Building the unsupported-browser
half of the escalation ladder made the contradiction impossible to leave standing: those three
profiles are Strict or Maximum, promising an allowlist, and Firefox structurally cannot run a
Chrome MV3 extension at all — so every session built from that seed was quietly telling the
user their browser choice was fine while the escalation ladder would, correctly, eventually
treat it as an open door and start closing it. Removing it from the seed is the fix, not
exempting Firefox from the ladder — `catalogue.ts` still offers it in the profile editor for
anyone who wants it in a profile that is not making an allowlist promise.

**The scoping already recorded in §13 stands.** Phase 11b uses `webNavigation`/`tabs` for the
actual browser-closing mechanics (`taskkill`, ask-then-force, the same pattern
`ProcessEnforcer` already used for blocked applications) rather than anything DNR-shaped —
consistent with §13's decision, since DNR was never going to be part of the escalation ladder
either.

## 15. Decision — 21 Sep 2026

**Phase 12 splits into 12a (relief) and 12b (the four new break types), on the same reasoning
that split phase 11.** Relief is fully specified in the plan's own audit table and is the
phase's namesake feature; the four break types (Pomodoro, allowance, reward, sessions) plus
their start gates are a materially larger and much less specified redesign of `BreakPolicy`
itself, orthogonal to relief. Building both in one pass risked the same thing splitting 11
avoided: a long, hard-to-review change with two unrelated sources of risk. **12a is done.**

**The type-widening audit table's eight rows do not name every file relief touches, and could
not have** — the table describes the ripple from widening `BreakRelief`, written before relief
had a mechanism. The mechanism itself needed six more production files, none of them optional:

- `core/src/service/enforcer.ts` — `reliefPlanFor`, which builds the plan a relieving break
  actually enforces from the plan already in force, not from the policy alone.
- `core/src/service/session-engine.ts` — the re-apply seam the audit table assigned to
  `break-timer.ts`, which turned out to belong here instead: `BreakTimer` stays exactly as pure
  as it was (no reference to an `Enforcer`, on purpose, matching `SessionMachine`'s own
  discipline), and `SessionEngine` is the one place that already holds both the break clock and
  the enforcer.
- `core/src/service/daemon.ts` — the browser extension has no idea relief exists and needed
  none added: it only ever learns the website/YouTube policy through the bridge's `website`/
  `policy` callbacks, so relief is served to it as an ordinary open policy, the same shape
  `reliefPlanFor` builds for the machine-level enforcers.
- `core/src/enforce/firewall.ts` and `dns.ts` — **a real, pre-existing latent bug, exposed by
  relief rather than caused by it.** Both adapters' `apply()` had exactly one direction: turn
  the capability on if the plan asked for it, otherwise return and do nothing. That was never
  wrong before, because every lockdown level turns `firewallRules`/`dnsLock` on and off in
  lockstep with every other capability — nothing had ever asked one adapter to turn *off*
  something a previous `apply()` on the *same enforcer instance* had turned on. Relief is the
  first plan transition that does exactly that. Fixed by having the capability-off branch run
  the same undo `restore()` already ran, which `journal.outstandingFor`'s "a `begin` after a
  `complete` reopens" behaviour (already documented, already relied on by watchdog restarts)
  supports with no changes to the journal itself.
- `core/src/enforce/process.ts` — a second latent coupling of the same shape: `apply()` gated
  the *entire* sweeper, including VPN-client blocking and the Cloak installer/uninstaller/
  account-settings kill lists, on `appTermination` alone. Every lockdown level had always
  turned all five of those capabilities on or off together, so nothing had ever asked for
  application termination to be *off* while the anti-tampering blocks stayed *on* — which is
  exactly what relief needs, since it is a bypass of distraction-blocking and must not also be
  a bypass of the uninstaller kill list. Fixed by gating the sweeper's own activity on any of
  the five capabilities, and gating the app-policy-termination check specifically on
  `appTermination`, rather than conflating "the sweeper does anything at all" with "the app
  allowlist is what it is doing."

**What relief deliberately does and does not open**, settled while building `reliefPlanFor`:
the website allowlist, application termination, the firewall's deny-by-default, DNS pinning
and VPN resistance all lift — the content- and network-facing half of `LockdownCapabilities`.
Task Manager, the installer/uninstaller kill lists, time and account settings, the refusal to
pause and the frozen policy itself do not — the anti-tampering half. The plan's own text
("Cold Turkey style" relief, "the part of it worth keeping" being that a break cannot be
created, lengthened or changed mid-session) is about lifting distraction-blocking, not about
disabling the defences that keep the *session itself* honest; a relief window someone could
use to kill the uninstaller's kill list would undo far more than the feature was ever asked to.

`verify:phase12a` is wired up and green (typecheck, lint, format, the full suite at 94%+
coverage, the relief acceptance tests including the source-scan regression guard). The one
remaining step needs a real Windows desktop: `scripts/check-relief.mjs`, fully automated (no
browser, no human clicking through steps) — real hosts-file block lifted under relief and
restored after, byte-identical machine at the end, the same `try/finally` safety net every
real-machine check since phase 4 has used. **This script does not touch the browser extension
at all** — a deliberate scoping choice, given the incident recorded after 11b's own Windows
walkthrough (a throwaway daemon dying left the extension sealed in a real, everyday browser
profile). Relief's mechanism has nothing to do with the extension either: `daemon.ts` serves it
an ordinary open policy over the same bridge it always has, so there was nothing to gain from
touching a browser to test it and a real incident's worth of reason not to.

**Deferred to 12b, not started:** the four new break types and their start gates. Exit test 3
("allowance, reward and session accounting under clock tampering in both directions") cannot
exist until 12b builds something to tamper with; exit tests 1, 2, 4, 5, 6, 7 and 8 do not wait
for it and are all covered by 12a.

## 16. Decision — 22 Sep 2026

**Phase 12b is done** — the four new break types (Pomodoro, allowance, reward, sessions) and
both start gates (`delay`, `randomText`), on the owner's own instruction to continue directly
from 12a. `verify:phase12b` is wired up and green: typecheck, lint, format, the full suite at
94%+ coverage, and the break-types acceptance test for exit test 3.

**`BreakSpec` and `BreakGate`, as discriminated unions mirroring `LockSpec`'s own shape** —
`shared/src/types/breaks.ts`. `BreakPolicy` keeps `enabled`/`maxBreakMs`/`minBreakMs`/
`cooldownMs`/`relief` flat, since every type shares them, and nests everything type-specific
under `spec`. `'accrual'` is the shape Cloak has always had, kept rather than folded into
`'reward'` even though reward's own formula collapses to accrual's once past its expiry
window — the plan lists reward as one of *four new* types to add, not a replacement for the
one that already shipped, and every existing profile's `breaks` already means `'accrual'`.

**One clock-tamper insight the design turned out to already have, not one it had to add:**
`workedMs` — the number every one of `decideBreak`/`earnedBreakMs`/`availableBreakMs` is
built on — already comes from `ElapsedTracker`'s monotonic-only live accounting (`clock/
monotonic-clock.ts`), which has treated the wall clock as a witness rather than a source
since phase 2. Exit test 3 therefore did not need new dual-clock arithmetic the way relief's
`BreakTimer` segment tracking does; it needed a new piece of *state* — a usage ledger,
`BreakUsageEntry[]`, timestamped in worked time rather than wall-clock time — so that
`allowance`'s rolling window and `reward`'s decaying pool have something to sum over. Once
that ledger existed, immunity to clock tampering followed from the existing invariant rather
than requiring a second one. `tests/phase12/break-types.test.ts` is the proof that this
actually holds end-to-end through a real `SessionEngine`, not just in the pure functions.

**A real scoping cut, decided while designing `allowance`, not before:** the plan's own text
also names daily/weekly/monthly refills. Building those honestly needs a ledger that survives
*between* sessions — calendar boundaries, a timezone, state outliving one session's
`BreakState` — a different feature (a new persistent store) from anything breaks have ever
needed, since every break type before this was scoped to a single running session. Shipped
instead: `{ kind: 'block' }` (one flat allowance for the whole session) and `{ kind: 'rolling'
}` (a sliding window within it), both expressible with the same ledger `reward` already
needs. Additive to reopen — a new `period` member and its own persistence, nothing here
redesigned — the same shape phase 10's own `randomText`/`restart` deferral took.

**Start gates needed one real design decision beyond "add a field": which direction clock
tampering should fail in.** An active break's own progress already uses `max(monotonic,
wall)` so a tampered clock ends it *sooner* — fail-closed toward work. A pending `delay` gate
uses the opposite polarity, `min(monotonic, wall)`, deliberately: the threat worth resisting
there is winding the clock forward to *skip the friction*, not a gate that never clears, so a
tampered clock must not buy faster clearance. Both read as "fail closed" — they only diverge
because an active break and a pending gate fail toward different things.

**Two RPC-shaped additions, both kept out of `FROZEN_WHILE_LOCKED` for the reasoning
`ipc/contract.ts` already gives `break.start`/`break.end`:** `break.confirmGate` can only
exercise a gate the frozen policy already chose, never a different one, so it is not a
weakening — and `BreakTimer.start()` returning `null` (started immediately) or a
`BreakGateChallenge` (armed, waiting) rather than always starting is what let relief and the
journal both stay correct without either one needing to know gates exist: `SessionEngine`
applies relief and journals `'break-start'` only once a break actually activates, whichever
of `startBreak`/`confirmBreakGate`/the delay-elapsed tick path got it there.

**Schema migration:** `SEAL_VERSION` 4 → 5. A v4 policy's `breaks.earnRatio`/`totalBudgetMs`
sat directly on the object; a v5 policy nests them under `spec: { kind: 'accrual', … }` and
adds `gate: { kind: 'none' }`. Same chained, idempotent, rehash-on-migrate pattern as every
prior seal bump — see `migrateV4ToV5`/`restructureBreaksInPolicies` in `store/migrate.ts`.

**Not built in this pass:** a profile-editor UI for the four new types or either gate —
`Profiles.tsx` still edits `'accrual'` alone and shows a plain-text note for any other type,
the same precedent `websites.urlRules` set in phase 11a. Both are set today by editing a
profile's JSON directly.

## 17. Decision — 22 Sep 2026

**Phase 13 is done — both halves** — on the owner's own instruction to continue directly from
12b ("move and complete next phase with testing from your side"). It splits into **13a
(website time)** and **13b (application time)**, the same way 11 split into the extension and
the service and 12 split into relief and the four break types: along the line between
browser-extension-owned work and Windows-native work, which share almost no code but share one
storage/aggregation/IPC layer. Both `verify:phase13a` and `verify:phase13b` are wired up and
green: typecheck, lint, format, the full suite at 94%+ coverage, and both phases' acceptance
tests.

**App time is foreground-focus time, not "is the process running"** — the owner's own answer
(`AskUserQuestion`) to the one real design fork the plan's one paragraph left open. A process
merely running in the background is not where the time went; only `GetForegroundWindow`
answers the question this feature exists for, which is why 13b needed a new mechanism at all
rather than reusing `ProcessEnforcer`'s existing `tasklist` sweep.

**One shared data model and one shared dwell primitive, feeding two independent sources.**
`ActivityEntry` (`shared/src/types/activity.ts`) is session-scoped — nothing recorded outside a
locked session, matching every other piece of Cloak's architecture — and host-level rather than
per-URL, matching the granularity `BlockedAttempt.target` already uses. `advanceDwell`, the
start/end bookkeeping for "what has attention right now, and for how long," is pure and lives
in `packages/shared` specifically so both the extension's tab-focus tracking and the core's
foreground-app poller reuse the identical rule — do not close and reopen the same dwell for an
event that changed nothing — rather than each maintaining its own copy of it. A new sealed,
append-only store, `ActivityStore` (`activity.log`), sits beside `SessionStore` rather than
inside its journal: activity entries are far higher-volume than session-lifecycle events, and
mixing them would slow `history.list`/`stats.weekly`'s existing full-journal reads for no
benefit.

**13a — the extension reports visits; the bridge gains a second route.** `POST /visit` on
`ExtensionBridge` sits alongside the existing GET `/policy`, under the same `authorise()` check,
with its own size cap (4096 bytes) and its own parser (`VisitReport`, narrower than
`ActivityEntry` — no `kind`/`sessionId`, which only the core-side caller knows). It deliberately
never touches `#lastSeenMonotonic`, the liveness heartbeat `youtube-guard.ts`'s escalation
ladder depends on: reporting a visit proves the extension can observe tabs, not that it is still
fetching policy and therefore still filtering, and conflating the two would let an extension
that reports visits but has stopped enforcing look healthy. `background.ts`'s tab-tracking
persists its in-progress dwell to `chrome.storage.session`, the same survives-service-worker-
teardown pattern `policy-client.ts` already uses, and re-derives "what's active" from scratch on
every relevant event (`tabs.onActivated`/`onUpdated`/`onRemoved`, `windows.onFocusChanged`)
rather than reasoning about each event's own payload. `VisitReporter.report()` wraps its entire
body — including the token lookup, not just the fetch — in one try/catch, so a stalled or
rejecting token source can never make navigation wait on it.

**13b — a new adapter, not a mode of `ProcessEnforcer`.** `enforce/foreground.ts` shells a
PowerShell `Add-Type` snippet P/Invoking `GetForegroundWindow`/`GetWindowThreadProcessId`, the
same "shell out to PowerShell" pattern `firewall.ts`/`dns.ts`/`hardening.ts` already use — there
is no cmdlet or WMI class for this, and no compiled helper binary was worth adding for one pair
of Win32 calls. `ForegroundTracker` is a separate adapter, not a `ProcessEnforcer` mode, because
it has a different failure mode by design: a failed read is "no data this tick," the open dwell
left untouched, never "fail closed and block" — the same shape of failure that means something
very different in `firewall.ts`, where R4 requires the opposite response. Genuinely *no*
foreground window (a lock screen, a secure-desktop UAC prompt) is real information the script
reports by printing nothing, and does close the open dwell. Driven on its own timer from
`daemon.ts`, independently of `ProcessEnforcer.sweep`, gated on `engine.locked` the same way
`RpcServer`'s own `isLocked` seam already is — so a machine with Cloak installed but no session
running never spawns a PowerShell process for this.

**A real-machine check exists, but is manual, not wired into the automated gate.**
`scripts/check-foreground.mjs` first tried to automate the focus switch too, with `WScript.Shell`'s
`AppActivate` — and failed on the very first real run, not because `ForegroundTracker` was
wrong, but because Windows' own focus-stealing prevention correctly refused to let a
background-spawned script hand real foreground focus to another window. `GetForegroundWindow`
kept truthfully reporting whatever the calling terminal's own window actually was, which was the
right answer to a question the automation had rigged wrong. The script now asks a real person to
click two real windows on a timer instead, which is why it lives in `verify:phase13b`'s `manual`
list rather than its `steps` — unlike `check-relief.mjs` in 12a, which needs administrator
rights but no ongoing attention once started, this needs a person at the keyboard for the
twenty seconds it runs.

**Not built in this pass:** per-URL or per-path detail (host-level only, deliberately — a
materially larger privacy footprint for a "where did the time go" feature host-level already
answers); any cross-session retention policy beyond manual `activity.clear` (no auto-expiry,
matching how session history already has none); a profile-editor UI for anything here (there is
nothing to configure — this phase adds a read/export/delete surface, not a policy knob). And,
carried over from 13a specifically: a fully automated proof that a real `/visit` POST reaches
the bridge from a real, loaded extension — that needs `chrome.storage.managed` configured
through the real Windows registry, the exact mechanism behind the incident recorded in
`tests/phase11/WINDOWS.md`, so it stays a manual, disposable-profile walkthrough rather than
something this suite touches by itself.

## 18. Decision — 22 Sep 2026

**Phase 14 is done** — packaging, signing, install — on the owner's own instruction to continue
directly from 13b ("go build complete and test phase 14"). `verify:phase14` is wired up and
green: typecheck, lint, format, the full suite at 93%+ coverage, the packaging/install
acceptance tests, the workspace graph, `RECOVERY.md`'s own doc check, the three SEA binaries
built and proven to run standalone on a real machine, and a real `electron-builder --dir`
unpacked build. Recon (a background Explore pass, then a Plan pass, this session) found the
phase almost entirely greenfield — no electron-builder dependency existed, no Windows-service or
task registration code existed anywhere, no pipe ACL, no DPAPI wrapping, `cloak-recover` only
compiled to a `.js` — and surfaced two findings that reshaped the plan's own text.

**"Extension force-install policy keys" was stale wording, corrected rather than built as
written.** Phase 11's own S1 spike (§5) already found off-store force-install impossible on an
unmanaged, non-domain-joined machine, and Phase 11 shipped a user-loaded extension instead. What
this phase actually writes is the managed-storage bridge-credential key
(`HKLM\SOFTWARE\Policies\{Google\Chrome|Microsoft\Edge}\3rdparty\extensions\<id>\policy`,
`bridgeToken`/`bridgeUrl`) that `tests/phase11/WINDOWS.md` has had a person type by hand since
Phase 11 — this phase automates exactly that, for real, at install time, using the plaintext
`ipc.key` hex `KeyStore.loadOrCreate()` already produces rather than a second, independently
generated secret.

**A bare compiled `.exe` cannot be a real Windows Service, discovered before any code was
written around the assumption that it could.** The Service Control Manager requires a process to
call `StartServiceCtrlDispatcher` and answer its control protocol; plain Node has no way to do
that without a native addon, so `sc create` pointed at a SEA-compiled binary would pass on
Windows exactly once — SCM would give up waiting for the handshake (Error 1053) and kill it.
Put to the owner as a real fork (`AskUserQuestion`): a Scheduled Task (no third-party binary, no
native code, `schtasks.exe` shelled out to the same way every other Windows-native adapter in
this codebase already works) versus wrapping both processes with a third-party service host like
WinSW (the traditional `services.msc` look, at the cost of the first non-Node binary this
installer would ever ship, and another unsigned executable for Defender to flag on top of this
phase's own unsigned-build decision). **Decided: the Scheduled Task**, run at boot as SYSTEM with
`RunLevel HighestAvailable`. Only one task is registered in production — `Cloak-Watchdog` — not
two: `cloak-watchdog` spawns `cloak-core` itself, exactly as `watchdog/src/main.ts`'s existing
`Supervisor` already does in every other context, so the second process needs no task of its own.
`ExecutionTimeLimit` is pinned to `PT0S`; Task Scheduler's undeclared default is 72 hours, which
would have silently killed a background process meant to run indefinitely days after anyone
looked at it. The task's own `RestartOnFailure` is the OS-level half of `supervisor.ts`'s own
doc-commented claim that supervision runs "both ways round" — the in-process `Supervisor` already
covers one half dying; this covers the whole tree dying.

**Two more owner decisions, both already recorded in §16 and §17's spirit, reapplied here:**
ship unsigned (electron-builder's signing config is left an empty, documented slot; Windows
SmartScreen/Defender warnings on first run are expected, not a bug — `docs/RECOVERY.md` says so
plainly now); and document the named-pipe ACL as a known V1 gap rather than build this project's
first native addon — every RPC call already requires the random IPC secret, which is the access
control for V1.

**DPAPI wrapping turned out to need no native module either** (`keys/dpapi.ts`) — a PowerShell
one-liner shelling `[System.Security.Cryptography.ProtectedData]` at `LocalMachine` scope,
written for Windows PowerShell 5.1 specifically (`[Convert]::FromHexString`/`ToHexString` are
.NET 5+ APIs that do not exist in the runtime every other PowerShell invocation in this codebase
already targets — a mistake here would have passed against a fake runner and failed the first
time it ran for real). The on-disk envelope is versioned the way `SEAL_VERSION` versions the
sealed store (`CLOAKKEY1:plain:<hex>` / `CLOAKKEY1:dpapi:<base64>`; an untagged file is the
original pre-phase-14 shape, migrated in place on next read, Windows only). This rippled further
than "wrap two files": `KeyStore.loadOrCreate()` and `readIpcSecret()` both became async, which
meant updating `daemon.ts`, `packages/ui/src/main/service.ts`'s `ServiceLink`, `scripts/
doctor.mjs`, and five real-machine check scripts that had each hand-rolled the same raw
`readFileSync(...).trim()` + `Buffer.from(hex,'hex')` read instead of calling the shared reader —
a latent correctness gap independent of DPAPI, now fixed everywhere at once. The same hand-rolled
read, found in three phase 8/9/10 acceptance test files' own real-`Daemon` harnesses, was the
actual cause of a full regression (every daemon-backed test failing with "the connection to the
service closed") once the on-disk format gained its `CLOAKKEY1:` tag — `Buffer.from` silently
mis-decoding the tag prefix into garbage rather than the real secret, breaking RPC authentication
in a way that looked like a connection problem rather than a key-format one.

**Two engineering defaults, sized in the plan, not asked as a second question:** uninstalling
when the service is unreachable proceeds rather than refuses (an already-broken install must
still be removable through the ordinary Windows uninstall UI; `cloak-recover.exe` runs
immediately afterward regardless of this decision); and `allowToChangeInstallationDirectory` is
now `false`, because `firewall.ts`'s own-executable rules already hardcode
`%ProgramFiles%\Cloak\<exe>` and honoring a chosen directory would need that already-shipped,
tested code changed for a UX nicety this fixed-purpose tool does not need.

**Not built in this pass:** real code signing and the native pipe-ACL addon (both owner
decisions, above); any change to Phase 11's extension distribution model, which stays user-loaded
exactly as it shipped.

**Outstanding, and necessarily so — `tests/phase14/WINDOWS.md`:** the full install → session →
uninstall-refused → uninstall-succeeds round trip, Safe Mode behavior on an installed build, the
48-hour reset through the real Scheduled-Task-launched pair, and `cloak-recover.exe` against a
real corrupted install. Every one of these needs a real elevated Windows session and mutates real
machine state in a way nothing else in this project has — every earlier real-machine check
restores itself when the terminal closes; registering a real Scheduled Task and writing real
registry keys does not. The walkthrough opens with an explicit "use a VM or a disposable Windows
install if you have one" warning for exactly that reason.
