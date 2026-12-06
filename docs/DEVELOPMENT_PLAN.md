# Cloak — Phased Development Plan

Derived from *Cloak — Final Product Blueprint*. This document is the build contract:
every phase has a **goal**, a **deliverable**, an **exit test**, and a **gate** that must
pass before the next phase starts.

**Stack:** Electron + React + TypeScript, npm workspaces monorepo
**Enforcement level (V1):** Administrator — hosts file, Windows Firewall, process control
**Repo:** `C:\Users\ASUS\Downloads\Cloak_v1`

---

## 0. Non-negotiable design rules

These constrain every phase. If a phase would violate one, the phase is wrong.

| # | Rule | Why |
|---|------|-----|
| R1 | **There is always a way out, and it takes at most 48 hours of credited time — of which at most 24 may be credited while the machine is off.** The master reset is available at every lockdown level, in every state including `failed`. It is never blocked, never delayed, never conditional. The offline cap is cumulative across the whole countdown, never per shutdown: leaving is guaranteed, but it cannot be bought with reboots. | Blueprint §16, §19; PARITY_PLAN §2 |
| R2 | **Uninstall fully restores the machine whenever it is allowed to run.** While a session is locked the uninstaller is refused outright; when it does run it still reverts hosts, firewall and DNS, verified, and still refuses to finish quietly. | Blueprint §19; PARITY_PLAN §2 |
| R3 | **Every system mutation is journaled before it is applied.** A crash mid-write must be recoverable to a known state. | Fail-closed without bricking |
| R4 | **Fail-closed for distraction, fail-open for the OS.** If website blocking is uncertain → stay blocked. If Cloak itself is broken → the user still owns their computer. | Blueprint §14 |
| R5 | **The session snapshot is immutable once LOCKED.** Settings changes apply to *future* sessions only. | Blueprint §5, §12 |
| R6 | **Documented Windows mechanisms only.** No kernel driver, no rootkit, no process hiding, no anti-debugging, no AV evasion. Task Manager, the installer, the uninstaller and the time and account settings pages *are* blocked while a session is locked, each through a journaled, reversible mechanism. **The registry editor stays unblocked** — the Task Manager policy value is re-asserted on every health tick instead, so editing it back by hand is friction rather than an escape. | Blueprint §11 — "tamper resistance, not absolute computer security"; decision 5 |
| R7 | **Local-first. Nothing leaves the machine.** No telemetry, no accounts, no cloud. | Blueprint §20, §21 |
| R8 | **Enforcement does not live in the UI.** Closing the window changes nothing. | Blueprint §10, §13 |
| R9 | **Safe Mode and the master reset are untouchable.** No code path may block Safe Mode, delay the reset, shorten its availability, or make either conditional on any state. A change that could is a defect at the severity R1 failures used to carry. | PARITY_PLAN §2 |

### What R1 and R6 changed in, and what it cost

R1 and R6 above are the Phase 8 rewrite. Before it, the way out was the **emergency unlock** —
a staged hold of a few minutes, available at every level — and Task Manager, the registry
editor, Safe Mode and the uninstaller were all guaranteed untouched. Phase 8 retired the
unlock and replaced it with the fixed 48-hour reset; Phase 9 takes the four blocks.

After both, the safety story is exactly three things, and it is worth being able to say them
without reading any code:

1. **Windows Safe Mode**, where Cloak's services do not run.
2. **The 48-hour master reset** — 48 hours of credited time, at most 24 of it offline.
3. **The registry editor**, which stays unblocked. It is not a *way out*, because the Task
   Manager value is re-asserted on every health tick, but it is not taken away either.

That is a deliberate trade, and it is why Phase 8 precedes Phase 9: the exit is built and
proved before anything is allowed to lean on it. `docs/RECOVERY.md` was rewritten in the same
phase, for the same reason — a recovery document that promises an exit the build no longer has
is worse than no document.

---

## 1. Target architecture

```
┌─────────────────────────────────────────────────────────┐
│  cloak-ui            Electron. Closable. Zero authority.│
│  (renderer + main)   Renders state, requests changes.   │
└───────────────────────────┬─────────────────────────────┘
                            │  named pipe, HMAC-authenticated
                            │  \\.\pipe\cloak-core
┌───────────────────────────▼─────────────────────────────┐
│  cloak-core          Windows Service, LocalSystem.      │
│                      Owns all authority.                │
│                                                         │
│   SessionEngine ── state machine, frozen snapshot       │
│   PolicyEngine  ── domain / app / youtube matchers      │
│   MonotonicClock── elapsed time immune to clock changes │
│   SessionStore  ── HMAC-sealed, journaled, atomic       │
│   Enforcers     ── hosts │ firewall │ process │ dns     │
└───────────────────────────┬─────────────────────────────┘
                            │  mutual heartbeat, 2s
┌───────────────────────────▼─────────────────────────────┐
│  cloak-watchdog      Second service. Restarts core.     │
│                      Core also restarts watchdog.       │
└─────────────────────────────────────────────────────────┘
```

**Trust boundary:** the UI is untrusted. It can *ask* to start a session, and it can *ask*
to start the 48-hour reset. It cannot shorten, weaken, or cancel a locked session — the
core refuses those RPCs while `state === LOCKED`, regardless of who is asking.

The four `reset.*` methods are the documented exception, and R9 is why: they are deliberately
absent from `FROZEN_WHILE_LOCKED`, so the one request that leads out of a locked session is
the one request a locked session cannot refuse. What the UI still cannot do is make the
countdown shorter — the duration lives in the service, is not configurable, and is reachable
from no policy, setting or RPC.

---

## 2. Phase table

| Phase | Name | Runs on Linux? | Needs Windows test? |
|-------|------|:--------------:|:-------------------:|
| 0 | Foundation & toolchain | ✅ | ❌ |
| 1 | Domain model & policy engine | ✅ | ❌ |
| 2 | Store, clock, emergency unlock | ✅ | ❌ |
| 3 | Core service, IPC, watchdog | ✅ (sockets) | ✅ (named pipes, service) |
| 4 | Windows enforcement adapters | ✅ (fakes) | ✅ (real blocking) |
| 5 | Dashboard UI | ✅ (headless) | ✅ (visual) |
| 6 | Scheduler, profiles, YouTube Fortress | ✅ | ✅ |
| 7a | Statistics, failed-state screen, recovery | ✅ | ✅ |
| 7c | The application talks to the service | ✅ | ✅ |
| 7b | Packaging & install | ❌ | ✅ |

Phases 0–2 are pure logic and can be fully verified in the sandbox. From Phase 3 the
verification splits: a Linux half I run, and a Windows half you run with one command.

---

# PHASE 0 — Foundation & toolchain

**Goal.** A repo that typechecks, lints, tests, and boots an empty Electron window.

**Deliverable**
```
Cloak_v1/
├── package.json                 npm workspaces root
├── tsconfig.base.json
├── packages/
│   ├── shared/                  types + pure utils, zero deps
│   ├── core/                    the service (Node only, no Electron)
│   ├── watchdog/                the keepalive process
│   └── ui/                      Electron main + preload + React renderer
├── scripts/verify-phase.mjs     the gate runner
└── docs/
```

- TypeScript strict, `noUncheckedIndexedAccess`, project references
- Vitest for unit tests, coverage thresholds enforced
- ESLint flat config + Prettier
- electron-vite for the UI dev loop, electron-builder for packaging
- `.gitignore`, MIT-ish license placeholder, README

**Exit test — `npm run verify:phase0`**
1. `tsc --build` clean across all workspaces
2. `eslint .` zero errors
3. `vitest run` — smoke test passes
4. Workspace graph is acyclic and `shared` has no runtime dependencies

**Gate:** all four green on Linux. Windows only needs `npm install` to succeed.

---

# PHASE 1 — Domain model & policy engine

**Goal.** Every rule in the blueprint expressed as pure, testable functions. No I/O, no OS.

**Deliverable — `packages/shared` + `packages/core/policy`**

*Types*
```ts
LockdownLevel = 'light' | 'strict' | 'maximum'
SessionState  = 'idle' | 'configuring' | 'committed' | 'locked'
              | 'unlocking' | 'completing' | 'failed'

Policy        { websites, apps, youtube, lockdown, emergency }
Profile       { id, name, icon, policy, createdAt }
SessionSnapshot { id, startedAt, endsAt, policy, policyHash, frozen: true }
```

*The state machine*

```
idle ──configure──▶ configuring ──commit──▶ committed ──arm──▶ locked
  ▲                      │                                       │
  │                      └──cancel──▶ idle                       │
  │                                                              │
  │                    ┌──────────── expire ─────────────────────┤
  │                    │                                         │
  │                    ▼                              emergency-unlock
  └──── completing ◀───┴─────────────────────────────────────────┘
```

Illegal transitions throw. `locked → configuring` does not exist — that is R5 enforced in
the type system, not by a UI check.

*Matchers*
- `DomainMatcher` — allowlist-first. Handles `example.com` matching `www.example.com` and
  `api.example.com` but **not** `notexample.com`. Supports dependency domains (a site's
  CDN and auth hosts) so allowing `github.com` doesn't produce a broken page.
- `AppMatcher` — matches by executable basename and by full path, case-insensitive,
  with an explicit deny list that beats the allow list.
- `YouTubeMatcher` — evaluates a URL against allowed channel IDs, video IDs and playlist
  IDs, plus surface toggles (shorts / home feed / recommendations / trending / comments / search).

*Policy freezing*
- `freezePolicy(p)` → deep-frozen object + SHA-256 `policyHash`
- `assertUnmodified(snapshot)` recomputes the hash; mismatch = tamper, fail-closed

**Exit test — `npm run verify:phase1`**
1. State machine: every legal transition tested; **every illegal transition asserted to throw**
2. Property test — no sequence of ≤8 random events from `locked` reaches a weaker policy
3. `DomainMatcher`: ~60 cases incl. the `notexample.com` subdomain-confusion trap, punycode, ports, IP literals, `localhost`
4. `YouTubeMatcher`: allowed channel + disallowed video on that channel, shorts URL forms, `youtu.be`, embeds, mobile domain
5. Mutating a frozen policy throws in strict mode and fails `assertUnmodified`
6. Coverage ≥ 95% on `packages/shared` and `core/policy`

**Gate:** green on Linux. Nothing Windows-specific exists yet.

---

# PHASE 2 — Store, clock, emergency unlock

**Goal.** State that survives crashes, time that survives clock tampering, and an exit door
that is hard to open by impulse but always openable.

**Deliverable**

*SessionStore*
- Append-only journal + sealed current-state file
- Every write: `write temp → fsync → atomic rename` (crash-safe)
- Each record HMAC-sealed with a machine-bound key stored in Windows DPAPI (on Linux dev,
  a keyfile with 0600). Editing the JSON by hand invalidates the seal.
- **Recovery on boot:** if the last sealed state was `locked` and `endsAt` is in the future,
  the session is restored and re-enforced. Rebooting is not an escape hatch.
- Broken seal → `failed` state → restrictions **maintained**, loud UI banner, emergency
  unlock available (R4 + R1 together)

*MonotonicClock*
- Elapsed time from `process.hrtime.bigint()`, never from `Date.now()`
- Persisted anchor `{ wallClock, monotonic, bootId }` written every 30s
- On resume, compares wall-clock delta to monotonic delta:
  - agree → normal
  - wall clock jumped **backward** or **forward** beyond tolerance → log a `CLOCK_ANOMALY`,
    **keep counting on the monotonic value**, session end time unchanged
- Sleep/hibernate handled explicitly: suspend and resume events adjust the anchor rather
  than tripping the anomaly detector
- Net effect: setting the clock forward does not end a session early; setting it backward
  does not extend it either

*Emergency unlock*
```
request → warning shown
        → reason typed        (min length, stored in history)
        → phrase typed        ("I UNDERSTAND", exact match)
        → hold timer          (10s … 2h, from the frozen snapshot)
             │
             ├── release early → timer resets to full, no partial credit
             └── completes     → password / Windows Hello
                               → unlock + restore + audit record
```
- Hold duration comes from the **frozen snapshot**, so it cannot be lowered mid-session
- Password hashed with scrypt (N=2^15), never stored plaintext
- Optional cooldown: after an emergency unlock, N minutes before a new session can be
  configured — configurable, default off

**Exit test — `npm run verify:phase2`**
1. Kill the process at 12 injected points during a write; store always reloads to a valid state
2. Hand-edit a sealed file → load returns `TAMPERED`, not a silent success
3. Clock jump +6h → remaining time unchanged, one `CLOCK_ANOMALY` logged
4. Clock jump −6h → remaining time unchanged, session still ends on schedule
5. Simulated 3-hour sleep → resumes correctly, no false anomaly
6. Restore-after-reboot: seed a locked session, restart the process, assert it re-locks
7. Hold timer released at 99% → resets to 100% remaining
8. Emergency unlock cannot be completed with a hold shorter than the snapshot's value
9. Coverage ≥ 90%

**Gate:** green on Linux. DPAPI path is stubbed behind an interface and tested on Windows in Phase 3.

---

# PHASE 3 — Core service, authenticated IPC, watchdog

**Goal.** Closing the UI, killing the UI, and killing the core all fail to end a session.

**Deliverable**

*cloak-core*
- Standalone Node process, no Electron dependency
- RPC server: named pipe `\\.\pipe\cloak-core` on Windows, unix socket on Linux for tests
- Pipe ACL restricts to Administrators + LocalSystem

*Authenticated IPC*
- Client connects → server sends nonce → client returns `HMAC(sharedSecret, nonce)`
- Shared secret generated at install, stored DPAPI-protected, readable only by admin
- Unauthenticated clients get zero information — not even session status
- **Authority check is server-side and unconditional:** while `locked`, the core rejects
  `endSession`, `modifyPolicy`, `extendSession`, `shortenSession`, `pause`, and
  `setLockdownLevel` with `E_SESSION_FROZEN`. There is no admin flag that bypasses this.

*Watchdog*
- Separate service, 2-second mutual heartbeat with core
- Core dies → watchdog restarts it within ~5s, core reloads sealed state and re-enforces
- Watchdog dies → core restarts it
- Both killed simultaneously → Windows SCM `failure/restart` policy brings the service back;
  worst case, next boot restores from the sealed store
- Exponential backoff and a crash-loop breaker so a genuine bug can't spin the CPU forever

*Fail-closed*
- Enforcement health-checked every 10s
- Health check fails → `PROTECTION_DEGRADED`, restrictions **retained**, re-apply attempted,
  UI banner. Never silently opens up.

**Exit test — `npm run verify:phase3` (Linux) + `npm run verify:phase3:win` (Windows)**

Linux:
1. Unauthenticated client is rejected and learns nothing
2. Replayed handshake nonce is rejected
3. While locked, each of the six weakening RPCs returns `E_SESSION_FROZEN`
4. `SIGKILL` the core → watchdog restarts it → session still locked, remaining time correct
5. `SIGKILL` the watchdog → core restarts it
6. Kill both in a loop 10× → system converges, no crash-loop

Windows (you run):
7. `sc query cloak-core` shows RUNNING after install
8. Kill `cloak-ui.exe` from Task Manager → session survives, timer keeps running
9. Kill `cloak-core.exe` from Task Manager → back within 5s, still locked
10. Reboot mid-session → session resumes locked with correct remaining time

**Gate:** Linux 1–6 green before Windows testing. All 10 green before Phase 4.

**Built.** `RpcServer`/`RpcClient` over NDJSON frames with a single-use nonce + HMAC
handshake; `SessionEngine` as the service's brain; `Daemon` wiring engine, server, a 1s tick
and a 10s health check; `KeyStore` for the two secrets; `Supervisor` with exponential backoff
and a crash-loop breaker; `HeartbeatMonitor` with miss tolerance.

Two decisions worth recording:

- **The authority check lives at the door.** `isFrozenWhileLocked` is tested in the server's
  request path, ahead of dispatch, rather than inside each handler — so a handler added later
  cannot forget it.
- **`scripts/check-service.mjs` proves R8 with real processes.** Vitest can assert that the
  engine keeps its state when functions are called in the wrong order; it cannot assert that a
  session survives its client being `SIGKILL`ed. The script starts the service detached, has a
  separate process start a session and then kills it outright, kills the service itself and
  restarts it, and checks the session is still locked with its elapsed time intact. Eight
  assertions, verified to fail when a "reboot forgets the session" regression is injected.

Process entry points (`service/main.ts`, `watchdog/main.ts`) are excluded from coverage and
covered by that script instead: a unit test could only re-assert what it proves, and would do
it without a real process, socket or signal.

**What the fakes can and cannot prove.** Phase 4's adapters are asserted against a fake command
runner, which is what makes them testable on Linux at all. That fake knows what Cloak *intends*
to run; it does not know `netsh`'s grammar, so it accepted `add rule … group=Cloak` happily for
as long as it took to reach a real machine — where every rule was rejected. The seam is still
right, and the alternative (no Linux tests for any of this) would be worse. But a golden
snapshot proves the command line is the one intended, never that Windows will accept it. Only
the machine settles that, which is why the phase 4 gate has a Windows half at all.

**What the first Windows run taught.** The Linux gate was green and the Windows gate produced
66 failures, all from one cause: the tests built their own endpoint path. An endpoint is not a
path on Windows — it is a named pipe, a different kind of kernel object — and `endpointFor` in
`ipc/transport.ts` is now the only place that knows which. Two more Windows-only bugs were
sitting behind the first, unreachable until it was fixed: a readiness check that waited for a
socket *file* that a pipe never creates, and `import()` calls given bare `C:\…` paths, which
Node rejects because the drive letter parses as a URL scheme.

The second Windows run passed all five steps, including `✔ the endpoint is a named pipe` and
the full real-process check over `\\.\pipe`. A test asserts the rule directly — it scans every
source file for an endpoint built by hand and fails with the file and line — because the
mistake is invisible on the machine the code is written on. Anything that differs between the two platforms and is decided in more than one
place will diverge, and the gate that catches it is a plane ride away.

---

# PHASE 4 — Windows enforcement adapters

**Goal.** Blocking that actually blocks, and restoration that actually restores.

**Deliverable**

Every adapter implements `IEnforcer { apply(policy), verify(), restore() }` and takes an
injected `CommandRunner`, so the exact commands are asserted in Linux unit tests against a
fake, and only the real execution needs Windows.

*HostsEnforcer*
- Manages a delimited block in `C:\Windows\System32\drivers\etc\hosts`:
  ```
  # >>> CLOAK SESSION 1842 — DO NOT EDIT — auto-removed at 14:00 >>>
  0.0.0.0 reddit.com
  0.0.0.0 www.reddit.com
  # <<< CLOAK SESSION 1842 <<<
  ```
- Original file backed up with a checksum before the first write
- Blocklist for an allowlist model: seeded categorised distraction list + everything the
  user has ever visited that isn't allowed. Hosts alone cannot express "block everything",
  so it is the *fast* layer, backed by the firewall layer below.
- `restore()` removes exactly the delimited block, verifies the remainder matches the
  backup checksum, then `ipconfig /flushdns`

*FirewallEnforcer* — this is what makes the allowlist real
- `netsh advfirewall` rules in a dedicated `Cloak` group so cleanup is one command
- Strict/Maximum: default-deny outbound for non-allowed executables, explicit allow rules
  for allowed apps
- Blocks known DoH resolver IPs (Cloudflare, Google, Quad9, NextDNS…) so a browser can't
  route around the hosts file
- Maximum additionally blocks common VPN/proxy ports and known VPN client executables
- `restore()` = `netsh advfirewall firewall delete rule group="Cloak"`, then verifies zero
  rules remain in the group

*DnsEnforcer*
- Pins DNS to a fixed resolver for the session, records prior settings per-adapter
- Disables browser DoH via the documented enterprise policy registry keys — reversed on restore

*ProcessEnforcer*
- Polls the process list every 2s
- Blocked process found → close request first, terminate if it ignores it, toast the user
- **Guardrails:** a hardcoded protection list (explorer.exe, csrss, winlogon, lsass, services,
  antivirus, and Cloak's own processes) can never be terminated even if the user adds them

*Restore guarantee*
Restoration runs on: session end, emergency unlock, service start finding an expired session,
and uninstall. Each path calls the same `restoreAll()` and each is tested.

**Exit test — `npm run verify:phase4` (Linux) + `:win` (Windows)**

Linux, against the fake runner:
1. Generated hosts block is byte-exact, correctly delimited, idempotent on re-apply
2. `restore()` on a hosts file the user edited *outside* the block preserves their edit
3. Firewall rule set for each of the three lockdown levels matches a golden snapshot
4. `restore()` is an exact inverse — apply→restore leaves recorded state identical to start
5. Protected system processes are never in the terminate set, even when explicitly listed
6. Crash between apply and journal-commit → next boot detects and completes the restore

Windows, real:
7. Start a 2-minute strict session allowing only `github.com`
8. `github.com` loads; `reddit.com` fails; `nslookup reddit.com` shows the block
9. Enable DoH in Chrome → `reddit.com` still blocked
10. Launch a blocked app → it closes, toast appears
11. Session expires → hosts file byte-identical to the pre-session backup, `netsh` shows zero Cloak rules, DNS settings restored
12. Force-kill core mid-session → watchdog restores enforcement, blocking still active

**Gate:** Linux 1–6, then Windows 7–12. Test 11 is the most important test in the project —
it is R2, and it runs on every subsequent CI pass.

**Built.** Four adapters behind one `CommandRunner`/`FileStore` seam, so every command line is
asserted on Linux against a fake and only its execution needs Windows. `EnforcementJournal`
writes each undo record before the mutation it describes (R3), which is what lets
`restoreFromJournal` put a machine back with nothing in memory — the reboot and uninstall
paths. `scripts/check-enforcement.mjs` is the R2 proof on real hardware: it records the hosts
bytes, firewall default, per-adapter DNS and every browser policy value, applies a real
session, then restores in a `finally` and compares all of it.

Three things this phase got wrong first, all found by reading output rather than by a test
failing:

- **`program=wireguard.exe` matches nothing.** Windows Firewall's `program=` takes a *path*,
  so every executable rule was inert — protection that looked right in a golden snapshot and
  did nothing on a machine. Paths are now resolved before a rule is written, unresolved
  allowed applications are reported (under default-deny they have no network at all), and
  blocking *by name* moved to the process sweeper, which is the layer that can actually do it.
- **A failing `netsh` was swallowed.** `apply` ignored exit codes, so a session could report
  itself locked with no rules in place — the worst state this product has, because the user
  believes they are protected. Mutations now fail the apply (R4, fail closed).
- **The journal never cleared its hosts entry.** Completion was keyed on adapter *and*
  session, and the restore paths that do not know a session id wrote a completion that closed
  nothing. Every subsequent start would have believed a restore was still pending.

---

# PHASE 5 — Dashboard UI

**Goal.** The app you actually want to open, in the light-dashboard style of the reference.

*Design system — two token layers*

`tokens.css` is deliberately split, so the look can be changed later without
hunting through components:

1. **Palette** — raw values (`--p-blue-500`). No component ever references these.
2. **Semantic** — what a colour *means* (`--tone-time`). Components use only these.

Retheming is editing the semantic block. Swapping `--tone-time` from blue to
violet recolours every countdown ring, time readout and elapsed bar in one edit,
and cannot accidentally recolour anything that means something else.

Three tones carry status — blue, green, amber — plus one exception.

| Role | Colour | Used for |
|------|--------|----------|
| `tone-time` | blue | countdown rings, elapsed bars, scheduled blocks — anything measuring *duration* |
| `tone-focus` | green | focused, protected, allowed, completed — the good state |
| `tone-attention` | amber | blocked attempts, ended early, degraded protection, maximum lockdown |
| `tone-danger` | red | **the emergency exit and nothing else** — it is the only control that ends a committed session, and it must not look like the ordinary amber "something happened" state |

**The blue is `#21a9ee`**, and it ships as two working values because that colour
is 2.63:1 on white — excellent as a filled graphic, unreadable as type:

| Token | Value | Contrast on white | Used for |
|-------|-------|-------------------|----------|
| `--tone-time-vivid` | `#21a9ee` | 2.63:1 | fills only — grid cells, rings, bars, gradients |
| `--tone-time` | `#0e7db6` | 4.53:1 | text, icons, borders — clears WCAG AA |

Both are the same hue (200°) at the same saturation, so they read as one colour.
The countdown *number* uses the darker one; the ring around it uses the vivid one.

**Categorical palette** — `--cat-blue / green / amber / orange / violet` — is
separate, and means identity rather than status. A profile's colour says *which*
profile, the way a session list gives each entry its own swatch; reading "orange"
there as a warning would be wrong. Swatches are squares, status dots are circles,
so the two never get confused. `core/accents.ts` maps a profile to its colour and
hashes unknown names to a stable one, so a user-created profile is never colourless.

Fonts are stock system faces (Segoe UI Variable on Windows). No webfont is
downloaded: a local-first tool that blocks the network has no business fetching
one to render its own timer, and the countdown gets fixed-width digits from
`font-variant-numeric: tabular-nums` rather than a separate monospace family.

*Responsiveness* is two mechanisms, used for different jobs. Viewport media
queries handle the page frame — the sidebar collapses to icons at 1080px and
becomes a top strip at 620px. **Container queries** handle everything inside a
card, because a half-width card at 1400px has the same layout problem as a
full-width one at 700px and a viewport breakpoint cannot tell those apart.

The countdown ring is blue rather than green on purpose: green would read as
"you are doing well", and a countdown does not mean that — it measures time.

The ring draws **what is left**, so it empties as the number counts down. It also
carries a dot at its leading edge: on a two-hour session the arc moves about half
a pixel a minute, which is mathematically correct and visually indistinguishable
from a ring that is filling. The dot gives the arc a definite position, so the
direction is readable at a glance. The test asserts ring % + elapsed % = 100
rather than a fixed threshold, so it survives a change of demo data.

- Light surface, white cards, 14px radius, 1px borders, soft shadow
- Sidebar: pill nav items, active item filled with a focus→time gradient
- Inter for UI, JetBrains Mono for the countdown and every numeric readout
- Charts hand-built in SVG and CSS — no charting runtime is shipped
- Both palettes defined from the start; dark mode is a palette swap, and every
  semantic role keeps its meaning across themes

*Screens*
| Screen | Contents |
|--------|----------|
| Dashboard | Today's focus ring, weekly timeline bars, session list, blocked-attempt count, quick start |
| Focus | Duration presets · Until… · Schedule…, profile picker, policy preview, the commit button |
| Active Session | Big monotype countdown, profile, protection status, what's allowed, emergency link |
| Profiles | Study / Deep Work / Coding / Custom — cards with edit + duplicate |
| Websites | Allowlist editor, categories, dependency-domain hints |
| Applications | Installed-app picker, allow/block, browser control |
| YouTube | Channel / video / playlist allowlist, surface toggles |
| Schedule | Calendar + recurring rules |
| Stats | Weekly totals, completion rate, streaks — framed neutrally, never shaming (§22) |
| Settings | Emergency hold, password, lockdown defaults, recovery info |
| Emergency Unlock | The full-screen 3-tier barrier from §18 |

*Tray*
Right-click → duration → profile → Start. Three clicks to locked (§23).

*State*
UI holds no authority. It subscribes to core state over IPC and renders it. Every mutation
is an RPC that the core may refuse.

*Brand*

The app mark lives in `packages/ui/resources/` — `icon.png` (1024px, shipped as an
extra resource so the window and tray can load it at runtime) and `icon.ico`
(every size Explorer asks for, for the NSIS installer). The renderer uses a 128px
copy for the 30px sidebar mark; the 512px original was five times the bytes once
inlined as a data URI, for no visible gain.

`scripts/build-preview.mjs` produces the single-file review copy. Vite emits CSS,
JS and binary assets separately and never inlines assets referenced from HTML, so
the script folds all of it back in and fails loudly if any `assets/` reference
survives.

*Responsive verification*

`scripts/check-layout.mjs` drives a real browser across ten widths and both main
screens, asserting nothing scrolls horizontally and no half-width card sits alone
on its row. jsdom has no layout engine, so component tests are blind to both —
each shipped once and was caught only by looking at a screenshot. The script
skips cleanly when Playwright's browser is not installed, so it never blocks a
fresh checkout.

**Exit test — `npm run verify:phase5`**
1. Component tests for every screen, Vitest + Testing Library
2. Playwright-Electron E2E: launch → configure a 25-min session → commit → assert the
   Active Session screen shows a running countdown
3. **While locked, the UI renders no control that could weaken the session** — asserted by
   querying for every disabled/absent affordance
4. Emergency unlock flow E2E incl. the release-resets-timer behaviour
5. Axe accessibility pass, zero critical violations; contrast ≥ 4.5:1 in both themes
6. Both themes screenshot-tested

**Gate:** Linux headless via xvfb, then a visual pass by you on Windows.

---

# PHASE 4.5 — Session controls: the stop code and the break timer

**Goal.** Two things a person needs from a lockdown tool that the first four phases
deliberately did not give them: a way out they chose themselves, and permission to
step away from the desk without paying for it.

Numbered 4.5 because it is not a layer — it reaches into shared types, the session
machine, the engine's clock arithmetic, the RPC surface and three screens at once —
and because it was asked for between phases 4 and 6 rather than planned in.

## The stop code — a second door

Before this, a locked session had exactly one exit: the emergency unlock, with its
reason, its typed phrase and its hold of up to two hours. That friction is correct
and it is unchanged. But it is friction **Cloak** chose, and there is a real
difference between "leaving should be hard" and "leaving should be hard in the one
way this application decided". So a session now has two doors, and both are always
open:

| | Stop code | Emergency unlock |
|---|---|---|
| Exists when | you set one | always, at every lockdown level |
| Asks for | a PIN or passphrase | a reason, a typed phrase, a hold |
| Set or changed | only between sessions (`settings.setStopCode` is frozen while locked) | in the profile, between sessions |
| Wrong attempt costs | 0s, 0s, 5s, 15s, 30s, 60s — monotonic, never more | nothing; the hold simply restarts |

The design turns on one property: **the code can only be set while no session is
running.** That is what makes it a commitment rather than an escape hatch. Deciding
in advance that leaving should be easy is a legitimate choice; deciding it twenty
minutes in, with the machine locked down around you, is the exact impulse the
product exists to interrupt.

The corollary is that Cloak does not have to pick your friction for you. Set no
code and the emergency unlock is the only way out. Set a long one, write it down,
and leave it in another room — the oldest trick in this category, and it works.

*Threat model.* The stop code defends against your own impulse and against a
flatmate at your keyboard. It does not defend against an Administrator, who can
stop the service outright — a documented recovery path, not a bypass (R6). The
hashing (scrypt, the same primitive the emergency password uses), the sealed
`settings.json` and the backoff are all sized for that threat and no larger. A
settings file that fails its seal is read as **no stop code**, which removes the
short way out and leaves the long one — fail closed, in the direction that makes
leaving harder rather than easier.

## Breaks — the clock pauses, nothing else does

A break **pauses the countdown**. It does not touch enforcement: same blocked
sites, same closed applications, same firewall rules. The invariant is worth
stating on its own, because everything else follows from it:

> **A break can only make a session end later. It can never make it end sooner.**

The alternative — a break that lifts blocking for fifteen minutes — would be the
most-used feature in the application within a week and a bypass with a friendly
name. R5 says a locked session cannot be weakened, and "weakened for a quarter of
an hour" is still weakened. So `BreakRelief` is a one-member union (`'none'`)
rather than a boolean: if relief is ever added it arrives as a new member and every
switch stops compiling until someone has thought about it.

What a paused clock is *for* is the other half. Without it a two-hour session
punishes you for eating lunch. A break buys back time, not freedom.

*Earning one.* Break time accrues at `earnRatio` — a minute per five worked, by
default. Two things fall out for free: you cannot start a session and immediately
take a break, and a long session earns more than a short one with no per-duration
rules. A single break is capped at 45 minutes, hard, at the last point the number
passes through as well as in the validator.

*Choosing one.* A slider, in whole minutes, running the full range up to that cap
— plus six quick picks, because dragging to exactly 15 is fiddlier than pressing
15. Presets alone were the wrong shape: they answer "which of these five" when the
question is "how long do I need", and the honest answer is often eleven minutes.
The slider deliberately runs the **whole** range even when most of it has not been
earned, with the earned share painted on the track; capping it at the budget would
have been tidier and would have hidden the thing worth knowing, which is that
longer breaks exist and are a few more minutes of work away.

*Two clocks, used in opposite directions.* A break reads both the monotonic clock
and the wall clock, and uses a different one for each job:

- **When it ends** — `max(monotonic, wall)`. Winding the system clock forward ends
  the break early, which returns you to a working session. Fail closed.
- **How much is credited** — `min(monotonic, wall)`, floored at zero. Winding
  forward buys no session time; winding backward buys none either.

So a fifteen-minute break plus twenty minutes of clock-winding ends immediately and
credits almost nothing. Compare `ElapsedTracker`, which credits `min(wall, uptime)`
across a gap for exactly the same reason.

*Across a restart.* A break survives the service being killed, and credits nothing
for the time the service was not running — the same answer the session's own
elapsed time gives across the same gap.

## Read-only is not unreachable

A correction made in the same pass, and the wider lesson of it.

Every policy screen — Profiles, Websites, Applications, YouTube, Schedule,
Settings — was *disabled* in the sidebar while a session ran. The reasoning had
been R5: a locked session cannot be weakened, so the screens that weaken it are
switched off. That conflated two different things. R5 forbids **changing** a
running session; it says nothing about **looking** at one. Someone twenty minutes
into a Deep Work block who wants to check which sites they allowed, or whether a
stop code is even set, was told the whole half of the application was shut.

The disabled nav item was never the guarantee anyway. The guarantee is
`FROZEN_WHILE_LOCKED`, enforced server-side, asserted against the core's own
refusal list in the tests. A greyed-out button in a renderer that R8 says has no
authority is a courtesy, not a control.

So all of those screens are now reachable mid-session and go read-only: inputs
disabled, submit buttons disabled, a banner saying why, and a lock glyph on the
nav item. One screen stays unavailable — Start Focus — because starting a session
during a session is refused by the core, so every control on it would be dead.

The test changed shape with it, and got stronger. It used to assert *"these nav
items are disabled"*, which proved nothing about the screens behind them. It now
asserts that the screens open **and** that nothing on them can be operated.

**Exit test — `npm run verify:controls`**

1. Typecheck (service and renderer), lint, format
2. Unit + integration + coverage: clock tampering during a break, the stop-code
   backoff on a monotonic clock, a break that survives a restart, and the
   never-decreasing-worked-time invariant
3. `check-service.mjs` — R8 still holds with the new RPC surface
4. Renderer builds; responsive layout across 10 widths × 3 screens
5. Windows: `check-enforcement.mjs` — enforcement is untouched by any of this and
   R2 still holds

---

# PHASE 6 — Scheduler, profiles, YouTube Fortress

**Split in two.** The scheduler and the profile editors are independently useful,
fully testable in the Linux sandbox, and touch nothing the YouTube extension
touches. The extension needs a browser-extension test harness that does not exist
yet and an enterprise-policy install that belongs beside phase 7's packaging, so
holding a working scheduler behind it would have been scope discipline in name
only. `6a` is done; `6b` is the extension.

**Goal.** Sessions that start themselves, and YouTube reduced to a study tool.

*Scheduler*
- Lives in core, so it fires with the UI closed
- One-shot (`start until 8pm`) and recurring (`Mon–Fri 09:00–12:00`)
- Missed-fire policy: machine asleep at start time → on wake, start with the remaining
  window if >5 min left, else skip and log
- DST and timezone changes handled explicitly

*Profiles*
Four seeded profiles matching §3, fully editable, duplicable, exportable as JSON.

*YouTube Fortress*
Two cooperating layers:
1. **Bundled MV3 extension** — installed via Windows enterprise policy at install time so
   it can't be casually removed. Reads the frozen policy from core over a localhost channel
   authenticated with a per-session token. Hides the home feed, shorts shelf, recommendations,
   trending and comments; blocks navigation to non-allowed video IDs.
2. **Firewall fallback** — if the extension is disabled or missing, Maximum lockdown blocks
   `youtube.com` outright rather than allowing an unfiltered YouTube. Fail-closed (R4).

## 6a — what the scheduler actually had to get right

*Local time, and the one place the clock is trusted.* Everywhere else in Cloak the
system clock is hostile input. A schedule cannot be: "every weekday at nine" is a
statement about the calendar and there is no monotonic answer to "is it nine yet".
So the boundary is stated rather than hidden — **moving the clock can make a block
start late, early or not at all; it cannot shorten a session already running.**

*Occurrence keys, not timers.* Each firing is `<ruleId>@<local start date>`, and
handled keys are persisted. That one decision does four jobs: a block cannot fire
twice inside its own window; a service restarted mid-window does not start it
again; the autumn hour that happens twice produces one key and therefore one
session; and a block skipped because you were already focusing does not come back
the moment that session ends.

*Spring forward needed no special case.* When 02:30 does not exist, the window is
simply already open by the time the clock reads 03:00, so the ordinary late-start
path handles it. Special-casing it would have been code that ran twice a year and
was therefore wrong.

*The five-minute floor is second-accurate.* `minuteOfDay` drops seconds, so the
first version could start a block believing five minutes remained when four
seconds did. The sub-minute part of the instant is added back, which works because
every timezone in use is a whole number of minutes from UTC.

*Windows that cross midnight.* `22:00–02:00` is four hours, not minus twenty. An
evening block that runs past midnight is an ordinary thing to want, and rejecting
it would push people into two rules that do not quite meet.

## 6a — the profile editors

Four screens, each editing one part of the selected profile, because a single page
holding all of it is a page nobody finishes. Every edit goes straight to the core
rather than into a draft with a Save button: the core validates, so a rule that
could not run is refused when it is made rather than when you try to focus, and a
draft someone forgets to save is a rule set they believe is in force and is not.

The applications screen is where the **Brave** bug from phase 4 gets its real fix.
Cloak cannot know which browser someone uses, and the shipped profiles guessing
Chrome/Edge/Firefox meant a Brave user's only browser had no internet for a whole
session while the protection panel reported everything healthy. The editor now
offers browsers and applications by name from a shared catalogue — the same list
enforcement resolves against App Paths — and warns, in words, when a profile at
Strict or above allows no browser at all.

Imports are parsed and validated **in the core**, never the renderer. An import is
arbitrary text that will be used to lock down a machine, and R8 says the interface
has no authority to decide it is safe. An import always lands as a copy under a
fresh name: there is no undo for silently overwriting the rules you have been
using.

**Exit test — `npm run verify:phase6a`**
1. Schedule arithmetic: one-shots, recurring, midnight-crossing, both DST changes
2. Missed-fire policy at both sides of the 5-minute boundary
3. Profile export → import round-trips identically
4. `check-schedule.mjs` — a **real detached service** starts a block with no client
   connected, uses the right profile, gets the remaining window as its length, and
   does not fire the same block twice
5. Nine screens across 10 widths with no overflow and no stranded cards
6. Windows: `check-enforcement.mjs` — enforcement untouched, R2 still holds

## 6b — the Fortress

*The extension decides nothing of its own.* Every verdict comes from
`decideYouTube` in `@cloak/shared` — the same function the history uses to explain
a block and the policy preview uses to show what a rule will do. A filter with its
own copy of the rules would drift from what the interface promised, and the drift
would only ever be found by being surprised mid-session.

*Asking for the policy is how it proves it is alive.* There is no separate
heartbeat to forge or to fall out of step: an extension that is not asking what to
block is not filtering anything, so the fetch itself is the signal.

*A filter that loses contact seals, rather than opening.* If the service is
unreachable, the token is missing, or the port is taken, the extension falls back
to a policy that permits **nothing** — not to "no policy, so allow". Otherwise the
filter would be disabled by blocking one localhost port.

*The service does not trust the filter to be there.* Thirty seconds of silence and
YouTube is sunk at the hosts file, where the browser has no say. An unfiltered
YouTube inside a session that reports itself protected is the worst failure this
product can have, because the interface would be lying — so the panel shows the
*real* state, not the profile's intention.

### The localhost bridge, and what it is actually defending

A browser extension cannot open a named pipe, so the Fortress needs an HTTP
listener — which inside a browser is reachable by **every page the user visits**.
Serving the policy to anyone is a small leak; accepting *liveness* from anyone is a
real bypass, since a page that can forge "still here" keeps YouTube unblocked with
the extension switched off.

So: bound to `127.0.0.1` only; the `Origin` must be the bundled extension, which
holds because browsers set that header themselves and forbid script from
overriding it; and a token from enterprise managed storage that a page cannot
read. What it does not defend against is a native program run by the machine's own
administrator — R6 territory, where stopping the service is a documented recovery
path rather than an attack.

**Exit test — `npm run verify:phase6b`**
1. Extension unit tests: allowed video plays, an unapproved id redirects, a shorts
   URL is blocked even when the video is approved, feed and sidebar emptied
2. The bridge refuses a web page, a different extension, and a wrong token — and a
   refused request does not count as the filter being alive
3. `check-fortress.mjs` — a **real service** on a real socket: starts blocked,
   unblocks when the filter checks in, re-blocks after thirty seconds of silence,
   and **re-applies enforcement** rather than only re-reporting
4. Windows: `check-enforcement.mjs` — the Fortress changed which hosts are sunk, so
   R2 must still hold

---

# PHASE 7 — Stats, packaging, recovery

Split, for the same reason phase 6 was: one half is logic and interface that can be
verified here, the other is Windows installer work that can only be verified there.

---

## 7a — Statistics, the failed-state screen, and recovery

**Goal.** Everything the interface asks for is actually answered, and there is a way back
from a machine Cloak has broken.

*Statistics* — local only, computed from the sealed history. Weekly totals, ran-to-the-end
versus ended-early, emergency unlocks, blocked attempts. Neutral language throughout (§22):
no streaks, no targets, no amber for an early exit.

*Failed-state screen* — the one UI surface phase 5 could not build, because the state it
shows did not exist yet. When the core comes back in `failed`, the interface says so
plainly — restrictions may still be applied, nothing is known about them — offers
`session.recover`, and prints the manual commands that do not need Cloak to work.

*Recovery* — `docs/RECOVERY.md`, printable, plus `cloak-recover`, a standalone tool that
repairs hosts and firewall **without the journal**, because the journal is exactly what a
corrupted install is missing. It refuses to guess at DNS.

**Exit test — `npm run verify:phase7a`** (10 steps, 11th is Windows)

1. Typecheck, typecheck UI, lint, format
2. Full suite and coverage — sessions crossing midnight and week boundaries, a week
   containing a daylight-saving change, and **every method the contract declares answered by
   the real service**
3. Workspace graph
4. `check-recovery-doc.mjs` — every path, marker, group name and registry key in RECOVERY.md
   read out of the source it describes
5. `check-recovery.mjs` — the real `cloak-recover` binary against a real corrupted install
6. Renderer builds; ten screens across ten widths including the recovery screen
7. Windows: `check-enforcement.mjs` — **the service now wires real enforcement**, so this is
   the first run where the gate and the product exercise the same code

---

## 7c — The application talks to the service

Unplanned, and it had to come before packaging: there was no point building an installer
for an application that could not reach its own service.

**What was missing.** `packages/ui/src/main/index.ts` answered every request by throwing
*"Service transport lands in Phase 3"*, and `renderer/main.tsx` constructed `FakeCore`
unconditionally — in packaged builds as much as in the preview. `FakeCore` was the only
implementation `CoreClient` had ever had. The core and the interface were two working
halves with no code path between them, in any build.

**What it added**

- `@cloak/core/client` — the RPC client, the endpoint and the key path, and nothing else.
  `check-workspace-graph.mjs` fails the build if any UI source imports the package root, so
  design rule R8 is enforced by the build rather than by agreement.
- `ServiceLink` — connects to a service that is already running; starts one **detached**
  when none is and it is allowed to; reconnects on its own when the service restarts.
- `BridgeCore` — `CoreClient` over the preload bridge. Electron's IPC carries only a
  message string, so the service's error code is prefixed into it and read back, which is
  what lets the interface tell a refusal from an outage.
- A screen for a service the window cannot reach, which says a running session is
  unaffected — because it is.
- A tray that reflects the session, and `npm run app`.
- **A session cannot start without a stop code.** Refused in `SessionEngine.start`, so
  the rule covers the scheduled path as well as the interface — a block firing with
  nobody at the keyboard is exactly where "only the emergency exit exists" would be
  discovered at the worst moment. The interface says so *before* the button rather
  than as an error after it, and offers Settings in one click. Set once and kept:
  it survives restarts, and nothing asks again.

**Exit test — `npm run verify:phase7c`** (9 steps, all platforms)

`check-transport.mjs` runs a real detached `cloak-core` on a real pipe and asserts the
relay, pushed events, reconnection after the service is killed, and — by killing the
process group of a process that started a core — that **the service does not die with the
thing that started it**. The first version of that assertion let the helper exit cleanly
and passed just as happily against `detached: false`, because a POSIX child is reparented
rather than killed; it proved nothing until it killed the group instead.

---

## 7b — Packaging and install

**Goal.** Shippable, and safely removable.

*Packaging*
- electron-builder NSIS, `requireAdministrator` manifest
- Installer registers both services, generates the IPC secret and DPAPI keys
- **Uninstaller runs `restoreAll()` before removing files**, and refuses to leave hosts or
  firewall dirty — if restore fails it reports exactly what to fix by hand
- `cloak-recover.exe` ships in the install folder alongside RECOVERY.md

**Exit test — `npm run verify:phase7b`**

1. Install → 2-min session → uninstall mid-session → hosts, firewall, DNS all clean
2. Install → lock → Safe Mode boot → machine unrestricted → normal boot → state consistent
3. `cloak-recover.exe` restores from a deliberately corrupted install, as an installed binary
4. Full suite green, coverage thresholds met
5. Installer signed-or-noted, SmartScreen behaviour documented

---

## 3. Standing regression suite

From Phase 4 onward, every phase gate re-runs:

- **R1** — emergency unlock reachable and completable at every lockdown level
- **R2** — apply → restore leaves the machine byte-identical
- **R5** — the six weakening RPCs are refused while locked
- **R8** — killing the UI never affects enforcement

A phase is not done if any of these four regress.

---

## 4. What Cloak deliberately will not do

Worth stating, because the temptation grows with each phase:

- No kernel driver, no rootkit, no process hiding
- No disabling Task Manager, regedit, or Safe Mode
- No blocking its own uninstaller
- No anti-debugging or AV evasion
- No keylogging, screenshotting, or browsing-history upload

Each of these would push Cloak from *self-control tool* into *malware*, would get it flagged
by Defender, and would break R1/R2/R6. The friction budget is spent on **hold timers and
honest immutability**, not on hiding.

---

## 5. Progress

| Phase | Status | Tests | Gate |
|-------|--------|-------|------|
| 0 — Foundation | ✅ done | — | passed |
| 1 — Domain model | ✅ done | 354 | passed |
| 2 — Store & clock | ✅ done | 436 cumulative | passed |
| 5 — UI | ✅ done (reordered) | 529 cumulative | Linux passed, 1 Windows step outstanding |
| 3 — Service & watchdog | ✅ done | 707 cumulative | **Linux + Windows both passed** — 5/5 steps |
| 4 — Enforcement | ✅ done | 816 cumulative | **Linux + Windows both passed** — 5/5 steps; six Windows-only bugs found on the way |
| 4.5 — Session controls | ✅ done | 920 cumulative | Linux passed 8/8, 1 Windows step outstanding |
| 6a — Scheduler & profile editors | ✅ done | 1024 cumulative | **Linux + Windows both passed** — 10/10 |
| 6b — YouTube Fortress | ✅ done | 1076 cumulative | **Linux + Windows both passed** — 9/9 |
| 7a — Statistics, failed-state screen, recovery | ✅ done | 1186 cumulative | Linux passed 10/10, 1 Windows step outstanding |
| 7c — The app talks to the service | ✅ done | 1207 cumulative | Linux passed 9/9 |
| 7b — Packaging & install | ⬜ next | | |

### Bugs the gates caught

Recorded because they are the argument for keeping the gates strict.

| Phase | Bug | Would have caused |
|-------|-----|-------------------|
| 1 | `example.com:8443` parsed as scheme `example.com:`, yielding no host | A legitimate allowlist entry silently **blocked** |
| 1 | Suffix matching walked IP labels, so rule `1.1` matched `192.168.1.1` | A narrow IP rule opening a huge range |
| 1 | Bare IPv6 (`::1`) rejected by the URL parser | Loopback rules unusable |
| 1 | A path (`/etc/passwd`) normalised to host `etc` | Nonsense input treated as a real host |
| 1 | `Light` lockdown required an allowlist | The shipped Light profile failed its own validator |
| 1 | Allowed YouTube surfaces reported a `blocked` reason | Misleading explanations in the UI and history |
| 2 | scrypt exceeded Node's default 32MB `maxmem` | **Password-protected emergency unlock threw on every attempt** — a direct R1 failure |
| 2 | `Date.now()` used for temp filenames in the store | The wall-clock ban silently eroded |
| 5 | Prose wrapper was a flex column, so inline `<strong>` stacked vertically | The emergency dialog's key sentence rendered as five broken lines |
| 5 | `.bar` is `flex:1`, collapsing to zero height inside a flex column | The emergency hold showed no progress at all |
| 5 | Duplicate SVG gradient ids across donut instances | SVG resolves the reference to whichever element came first |
| 5 | `buildDayBlocks` tested cell-start containment instead of window overlap | Every session starting mid-cell lost its first block; the "now" marker sat on an empty square |
| 5 | The countdown ring drew *elapsed* while the number counted *down* | Two opposite motions on one widget — read as broken, not as progress |
| 5 | Sidebar labels are bare text nodes, so `> *:not(svg)` could not hide them | The collapsed sidebar overflowed its own 62px width |
| 5 | `span-5` collapsed to 6 while `span-7` collapsed to 12 | Below 1320px the wider card was stranded on its own row with half the previous row left empty |
| 5 | The 1080px rule carried `:not(.span-12)`, out-specifying the stacking rule below it | Cards never stacked on narrow screens, they only got thinner |
| 5 | `font-size: 0` on the collapsed sidebar stripped the buttons' accessible names | Icon-only nav was unusable with a screen reader |
| 5 | Passed a minified bundle as a `String.replace` *replacement string* | `$&`, `` $` `` and `$'` in the bundle are substitution patterns, so the page spliced itself into itself — a 270KB build came out at 1.3MB with the logo embedded 24 times |
| 3 | `restore-and-idle` recovery restored the machine but never dispatched `EXPIRE` | A session that ended while the service was down came back reporting itself **locked for ever** |
| 3 | `beginUnlock` advanced the unlock's own stage but not the session machine | `sessionState` stayed `locked` through the whole exit, and `completeUnlock` would then have refused the unlock the user had just finished holding for |
| 3 | Elapsed time was persisted only at start and finish | A crash mid-session lost the entire session's credited time |
| 3 | The supervisor test helper spliced out *all* pending timers, then filtered | A backoff longer than the step being advanced vanished, so the restart under test never happened — the same bug class as the layout helper |
| 3 | `Date.now()` reached for by the nonce TTL and the restart backoff | The wall-clock ban eroded exactly where clock tampering matters most |
| 3 | **`unlock.completeHold` never completed the unlock when no password was configured** | On every shipped profile but one, a user who held for the full duration was told `granted` and **stayed locked**. The emergency exit dead-ended on its default configuration — a direct R1 failure |
| 3 | **`enter-failed` recovery left the machine in `idle`, not `failed`** | After an unreadable or tampered state file: the last run's restrictions were still applied, the interface showed no session, the emergency unlock refused with "no session to unlock", and nothing could undo it. **Restricted with no way out** — R1 and R4 both |
| 3 | The watchdog package was tested but excluded from coverage measurement | Its thresholds were never actually enforced; the process supervisor sat at 57% branch coverage unnoticed |
| 3 | **The tests built their own endpoint as `<tmpdir>/core.sock`** | Windows has no filesystem sockets — `net.listen(path)` reads a path as a *named pipe name*, so every socket test died with `EACCES`. **66 failures from one duplicated decision**, invisible on Linux, found only by the first Windows run |
| 3 | `check-service.mjs` waited for the endpoint with `existsSync` | A named pipe is not a file, so the wait would never have succeeded on Windows — it would have timed out after the EACCES was fixed |
| 3 | Dynamic `import()` given a bare absolute path | On Windows `import('C:\…')` throws `ERR_UNSUPPORTED_ESM_URL_SCHEME` — the drive letter reads as a URL scheme. Latent behind the EACCES failure |
| 3 | The phase 3 gate's Windows step called an npm script that did not exist | The step would have failed with "missing script" rather than testing anything. Service-host registration needs the installer, so it moved to phase 7 |
| 0 | `prettier --check .` had drifted red on files never touched since phase 0 | The phase 0 gate could no longer pass, so the format step had quietly stopped meaning anything |
| 4 | **Firewall rules written as `program=wireguard.exe`** | `program=` takes a path, not a name, so every executable rule matched nothing. A golden snapshot recorded them happily; on a real machine they would have blocked **nothing at all** while the interface reported the session protected |
| 4 | **`apply` ignored `netsh` exit codes** | A failed rule left the session reporting itself locked with no enforcement behind it — R4's fail-closed rule inverted |
| 4 | Journal completion keyed on adapter *and* session | The restore paths that do not know a session id (reboot, uninstall) closed nothing, so every later start believed a restore was outstanding — for ever |
| 4 | Hosts `apply` always appended a trailing newline | Apply→restore left the file one byte longer than it started. A small difference and a real R2 failure: a checksum does not care that the byte was a newline |
| 7a | **The shipped service enforced nothing at all** | `cloak-core`'s entry point built its `Daemon` without an enforcer, so the `NoopEnforcer` default was used. Sessions started, the countdown ran, the interface reported the machine locked, R5 refused every weakening request — and **not one host was ever sunk**. Invisible because every enforcement test, the real-machine gate included, constructed `createWindowsEnforcement` itself rather than asking the product what it uses. Six phases of enforcement work were verified against code the product never called. Fixed with `enforcementFor()`, a named decision with a test on it rather than an argument someone can forget |
| 7a | **Three declared methods the real service did not implement** | `stats.weekly`, `policy.preview` and `session.cancelBeforeArm` were in the contract, and only the in-memory fake answered them. `stats.weekly` is called by `App.tsx` on load, so **the dashboard could not open against the real core**. The interface had been built for six phases against a fake that implemented more than the product. Fixed by implementing two, deleting the third (`committed` is a state no client can observe), and adding `CORE_METHODS` — a `Record<RequestName, true>` the compiler forces to stay complete, walked by a test that calls every one against a real daemon |
| 7a | `history.list` returned `[]` and promised a shape the journal cannot hold | `SessionRecord` carries the whole frozen policy; the journal has only ever stored a summary. A contract the storage cannot honour is the same bug as an unimplemented method wearing a different hat. Replaced with `HistoryEntry` |
| 7a | **Every hand-started session was recorded as "Custom"** | The scheduler passed `profileName`; the RPC path did not, and `StartSessionRequest` has no such field. So scheduled sessions carried their real name and manual ones — nearly all of them — did not. Nothing noticed because nothing read the history back. The service now resolves the name from the id and ignores any the client sends |
| 7a | The journal recorded when a session **ended** and not when it started | Statistics bucket a session on the day it began, so a block running 22:30 to 01:30 counts on the evening it began. Without a start time every late session would have landed on the following day, and every Sunday-night session in the following week |
| 7a | Coverage swept `.json`, `.html` and `.snap` files as if they were source | `blocked.html` threw a rolldown parse error on `<!doctype html>` on every single run, and three non-code files sat at 0% dragging the thresholds. A `**` glob where `**/*.ts` was meant |
| 7a | **My own daylight-saving test could not fail** | It ran in Europe/London, where the clocks change at 01:00 on a Sunday — the last day of a Monday-first week — so walking back to the week's Monday never crosses the change and naive `n * 86_400_000` arithmetic comes out right by accident. Proved it by re-injecting the bug: 27/27 still passed. Rewritten against America/Santiago, which changes at midnight on a Saturday, where the broken version loses Sunday and repeats Saturday |
| 7a | My own timezone trap in that same test file | `beforeAll` sets `TZ`, but the `at(...)` constants in the describes are evaluated during collection, before any hook runs. So they were built in the container's UTC and compared under London — and 23:00 Sunday UTC is Monday in London, which is precisely the instant the week-boundary tests turn on. They would have passed while asserting the opposite of what they claimed |
| 7a | RECOVERY.md named the wrong data directory, in four places | `%LOCALAPPDATA%\Cloak` rather than `C:\ProgramData\Cloak` — sending someone hunting for a folder that does not exist while their machine is offline. Now checked by `check-recovery-doc.mjs`, which reads every path, marker, group name and registry key out of the source rather than trusting the prose |
| 7a | An unreadable journal was treated as one saying "nothing outstanding" | A file of torn lines is not a record that nothing is pending; it is no record at all. Conflating them made `cloak-recover` suppress its DNS warning on exactly the install most likely to need it. Caught by the end-to-end check, not by the unit tests |
| 7c | **The application had never been connected to its service** | The Electron main process threw *"Service transport lands in Phase 3"* for every request, and the renderer built `FakeCore` in every build including packaged ones. Seven phases of interface work were verified against a fake that implemented more than the product, and seven phases of core work against tests that spoke `RpcClient` directly. Nothing exercised the join, so nothing failed |
| 7c | The client could not say it had disconnected | `RpcClient` set `#connected = false` on socket close and told nobody, so the only way to notice was to poll — and the only thing to poll was a real request. The interface would have sent the service a heartbeat every two seconds for the lifetime of the app to learn something the socket already knew. Fixed with an `onClose` callback |
| 7c | **The R8 test that could not fail** | The first version of "a session outlives the window" let the helper process exit and then checked the core was still there. It passed identically with `detached: false`, because a POSIX child is reparented when its parent exits rather than killed. It only became a test when it killed the helper's whole process group — which is what makes the two cases differ, and what would really happen to a session when a window closed |
| 7c | Two new scripts built socket paths by hand | Caught by a guard written in phase 3: exactly one place in the repository may know what an endpoint looks like. Both now go through `endpointFor`, which also removed a duplicated platform branch |
| 7c | **Cloak could have left a machine with no internet at all** | At the allowlist levels the firewall sets `DefaultOutboundAction Block` and then allows the applications back through. `rulesFor` writes a browser rule for every browser it can find a path for — but on a machine where it finds none, it writes zero, and the block was set anyway. Nothing on that machine could then reach the network: not a browser, not Windows Update, not the thing you would use to look up how to undo it. Reachable, and the enforcement check had been quietly printing `no path found, so no allow rule was written` on Ayush's machine for two phases. Design rule R4 is explicit that Cloak fails closed for distraction and **open for the OS**, and blocking everything is failing closed for the OS. The block is now skipped when nothing but Cloak's own processes got through, the session reports itself degraded with that reason, and the hosts file still does the blocking that was doing the work anyway |
| 4 | The process sweeper existed but nothing called it | Blocked applications would never have been closed; `apply` only told the sweeper what the policy was |
| 4 | **`groupIsEmpty` treated any non-zero `netsh` exit as "empty"** | A firewall that could not be queried at all — no admin rights, service stopped — reported the Cloak group as clean. **A false all-clear on the one check that exists to prove R2**, found on the first real Windows run |
| 4 | The enforcement check ran its destructive sequence without checking for admin rights first | An unelevated run failed on the first write with an EPERM buried among passing assertions, reading as though enforcement were broken rather than never permitted to start |
| 4 | **The admin probe used `net session`** | That needs administrator rights *and* the Server service, which is off by default on many Windows 11 installs — so it failed identically whether elevated or not, and told an already-correct run to go and elevate. Replaced with opening the hosts file, which tests the exact capability needed and can fail no other way |
| 4 | **The executable resolver never asked the App Paths registry** | It went straight to a recursive `dir /s /b` across Program Files — which exceeded the command timeout and failed to find **Edge**, installed on every Windows machine there is. Seven unresolved applications would have spent minutes of every session start finding nothing, then written no allow rules, leaving those browsers with no network under default-deny |
| 4 | **The shipped profiles allow chrome/edge/firefox, and nothing else** | The first machine to run the gate uses **Brave**. Under default-deny outbound its only browser would have had no internet for the whole session, while the protection panel reported everything healthy — a focus tool that silently breaks the web. Cloak now allows every browser it finds installed, which costs nothing: hosts, DNS and firewall all apply machine-wide, so *which* browser someone uses changes nothing about what is blocked |
| 4 | `resolveAll` deduplicated resolved names but not unresolved ones | A name in two input lists — an allowlist entry that is also a known browser — was reported missing twice |
| 4 | `verify()` reported an uninstalled allowed application as unhealthy | The shipped Study profile allows Chrome, Edge and Firefox because Cloak cannot know which browser someone uses. Marking the two they lack as a fault would report **every machine on earth** as degraded, for ever |
| 4 | **A firewall rule allowing loopback** | `New-NetFirewallRule` rejects `::1` — *"an unspecified, multicast, broadcast, or loopback IPv6 address was specified"* — and is right to: Windows Filtering Platform exempts loopback from firewall rules entirely, so the rule could neither block nor allow anything. It was written to protect the emergency exit and protected nothing |
| 4 | DNS was pinned on every interface Windows listed | A real machine reports Bluetooth and a WiFi-Direct virtual adapter per radio, all disconnected. Since a failed pin fails the whole apply, an idle Bluetooth radio would have been enough to stop a session starting |
| 4 | **`netsh advfirewall firewall add rule` has no `group` parameter** | Every rule was rejected outright: *"'group' is not a valid argument for this command"*. `group=` is a selector for `show`/`delete`/`set` and no netsh syntax assigns one — so the entire cleanup design, one command that removes everything Cloak added, rested on something netsh cannot do. Rewritten onto PowerShell's `New-NetFirewallRule -Group`, which supports groups properly |

| 4.5 | **The responsive layout check had been silently skipping** | `PLAYWRIGHT_BROWSERS_PATH` held chromium-1194 while the installed Playwright wanted 1243, so `launch()` threw and the step exited 0 with a cheerful "SKIPPED" — the exact shape of a green gate hiding a check that never ran. It now finds a versioned chromium in the cache, and asserts it actually landed on each screen before measuring it |
| 4.5 | `PersistedState.schemaVersion` compared with `===` | Adding the `breaks` field would have made every state file written by an earlier build read as **corrupt** → `enter-failed` on the first launch after an update: restrictions still applied, a tampering banner and a recover button to press, all because a field was added |
| 4.5 | ESLint rejected `policy.breaks as BreakPolicy \| undefined` as a redundant assertion | Redundant to the compiler and load-bearing at runtime — a session snapshot frozen before breaks existed genuinely lacks the field. `--fix` would have deleted it, and the recovery path would then have crashed on the one file it exists to read |
| 4.5 | Settings rendered the same validation sentence twice under one field | The live hint and the submit error both showed; found by a UI test that could not tell the two apart |

| 4.5 | **The format step's scope was the union of two ignore files nobody compared** | Prettier 3 honours `.gitignore` as well as `.prettierignore`, so what `prettier --check .` actually walks was never written down in one place. `Claude outputs/` — the folder the Claude desktop app delivers files into inside the connected repo — was in neither, so the gate walked a 345KB generated bundle and failed on a file with nothing to do with the project. Now named in `.gitignore`, `.prettierignore` *and* ESLint's ignore list, so the three agree explicitly rather than by coincidence |

| 6a | **The gate printed PASSED over a check that never ran — twice** | `check-layout.mjs` exits cleanly when Playwright has no browser, and the runner counted exit 0 as success. The phase 4.5 pass "fixed" this by making the *container* find a browser, which left the actual hole open: on Windows, where no browser is installed, the phase 6a gate reported `PASSED (10 steps)` with the layout check never executed. The lesson the first fix should have drawn is that there are **three** outcomes, not two. A check that cannot run now exits **2**, the runner reports it as a skip, and the summary names it: `PASSED, INCOMPLETE (8 ran, 2 did not: …)`. The old summary only said INCOMPLETE off Windows, on the assumption a skip could only be a Windows-only step being held back. Sweeping for the same shape afterwards found a second instance — `check-enforcement.mjs` exits 0 on a non-Windows machine, which under `--only=windows` reported a PASS for a check that had printed the word "skipped" one line above |
| 6a | **The elevation refusal told the user to re-run the wrong gate** | `check-enforcement.mjs` hardcoded `npm run verify:phase4` in its "run as administrator" message, so anyone running a later gate was sent to a different one. The gate now passes its own name down in `CLOAK_GATE_COMMAND`. The bigger cost was upstream of the message: the refusal arrives *after* nine passing steps, so the news that admin was needed was ninety seconds late. The runner now probes the hosts file before starting and says so in the header |

| 6b | **The shipped Study profile made its own YouTube Fortress impossible** | `youtube.com` is a seeded distraction, and under an allowlist policy every seeded distraction is sunk in the hosts file. Study turns the Fortress on and approves four channels — while sinking youtube.com — so **3Blue1Brown was unreachable in the profile that explicitly allows it**. The feature could not have worked in the configuration it ships in, and nothing caught it because the two halves were written six phases apart and neither test suite knew about the other. The Fortress now governs YouTube when it is running, and the hosts file takes over only when it is not — two exhaustive branches, with a test asserting there is no third state where YouTube is both unreachable and expected to be filtered |

### Phase order change

Phase 5 (UI) was built ahead of phases 3 and 4, deliberately. The interface is the
part that can be reviewed and redirected early, it is fully testable in the Linux
sandbox where the enforcement phases are not, and designing the core↔UI contract
against a real interface beats guessing at it. The contract now exists in
`packages/shared/src/ipc/contract.ts`; phase 3 implements its server side.

Until then the renderer runs against `FakeCore`, an in-memory stand-in that
enforces the same `E_SESSION_FROZEN` refusals the real core will — so a UI test
passing against it is testing real behaviour, not a permissive mock.
