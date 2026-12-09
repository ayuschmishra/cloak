# Cloak — developer guide

Everything needed to work on Cloak: how the code is laid out, how to run it, test it and ship
it, and the rules the code holds itself to. For *using* Cloak, see the
[main README](../README.md).

## Contents

- [Architecture in one page](#architecture-in-one-page)
- [Repository layout](#repository-layout)
- [Setting up](#setting-up)
- [Running the app](#running-the-app)
- [Tests and checks](#tests-and-checks)
- [The UI without Windows: the preview build](#the-ui-without-windows-the-preview-build)
- [Building the installer](#building-the-installer)
- [Rules the code follows](#rules-the-code-follows)
- [The UI: theme, screens, Focus session](#the-ui-theme-screens-focus-session)
- [Contributing](#contributing)
- [Further reading](#further-reading)

---

## Architecture in one page

```
 ┌───────────────────────┐   named pipe (IPC, keyed)       ┌────────────────────────┐
 │ Cloak.exe  (Electron) │ ───────────────────────────────▶ │ Cloak service          │
 │  main  ─ preload ─ UI │ ◀─────────────────────────────── │  (elevated, detached)  │
 └───────────────────────┘        state events              │  sessions · policy     │
                                                             │  enforce: hosts,       │
 ┌───────────────────────┐   localhost bridge (token)       │  firewall, DNS,        │
 │ Browser extension     │ ───────────────────────────────▶ │  processes, hardening  │
 │ (Chrome / Edge)       │                                   │  journal · reset       │
 └───────────────────────┘                                   └──────────┬─────────────┘
                                                                         │ kept alive by
                                                             ┌──────────▼─────────────┐
                                                             │ Watchdog (Sched. Task) │
                                                             └────────────────────────┘
```

- **The service owns every session.** The window is only a view; closing it changes nothing.
- **Every machine change is journaled before it is made** and undone from the journal — by the
  service at session end, at boot after a crash, or by `cloak-recover.exe` by hand.
- **The UI never decides policy.** It sends requests over IPC (`packages/shared/src/ipc`) and
  renders the `CoreState` the service broadcasts.

## Repository layout

| Path | What lives there |
| --- | --- |
| `packages/core` | The service: sessions, policy, enforcement (`enforce/`), the journal, the 48-hour reset, install helpers, the recovery tool |
| `packages/ui` | The Electron app: `src/main` (window, tray, keep-on-top window), `src/preload` (the `cloak` bridge), `src/renderer` (React UI) |
| `packages/shared` | Types, IPC contract and pure logic used by every package (stats aggregation, policy rules) |
| `packages/extension` | The browser extension (Manifest V3) and its store listing |
| `packages/watchdog` | Restarts the service if it dies mid-session |
| `scripts/` | Build, verification and diagnostic scripts (`npm run doctor`, `check:*`, `build:*`) |
| `tests/` | Per-phase acceptance suites; `tests/phaseN/WINDOWS.md` lists checks that need real Windows |
| `vm-test/` | The VM test harness |
| `docs/` | Design and operations documents (see [Further reading](#further-reading)) |

Inside `packages/ui/src/renderer`:

| Path | What |
| --- | --- |
| `App.tsx` | Shell: sidebar, tabs, dialogs, all requests to the core |
| `screens/` | `Overview` (Dashboard), `Blocks`, `FocusSession`, `Stats`, `Settings`, `MasterReset`, … |
| `components/` | Shared pieces — `Mascot`, `FocusDial` (glyphs and dial reading), editors, cards |
| `core/` | `CoreClient` (`BridgeCore` in the app, `FakeCore` for tests/preview), `focus.ts` (Focus session store), `timer-window.ts`, formatting |
| `styles/` | `tokens.css` → `global.css` → `ct.css` (layout) → `mine.css` (the black/green/beige theme, loaded last) |
| `__tests__/` | Testing Library suites; `App.test.tsx` drives the whole app against `FakeCore` |

## Setting up

Windows 10/11 for anything that touches enforcement; any OS for UI work.

```powershell
git clone https://github.com/ayuschmishra/cloak.git
cd cloak
npm install          # Node.js 20.11 or later
npm run build        # TypeScript project references (shared → core → …)
```

## Running the app

```powershell
npm run app          # builds, then runs the app with data in .cloak-dev/
npm run app:built    # runs the last build without rebuilding
npm -w @cloak/ui run dev   # electron-vite dev server with hot reload (UI work)
```

- **Without administrator rights everything runs except the blocking**: sessions, the
  countdown, breaks, the stop code and stats all work, but the protection check fails honestly.
  Run the terminal as administrator to exercise real enforcement.
- The development run is kept apart from an installed Cloak: its own data directory
  (`.cloak-dev/`) and its own pipe.
- `npm run doctor` reports what Cloak has actually changed on this machine, right now. It
  changes nothing.

## Tests and checks

```powershell
npm test                 # the full Vitest suite (all packages)
npm run test:cov         # with coverage
npx vitest run packages/ui            # just the UI
npm run typecheck        # tsc for every project + the UI
npm run lint             # ESLint (strict type-aware rules)
npm run format:check     # Prettier
npm run verify:phase14   # a phase's acceptance gate (see scripts/verify-phase.mjs)
```

- Some core tests (`enforce/hardening`, `reset/master-reset` path tests) assume Windows paths and
  fail on Linux/macOS; they pass on Windows.
- Checks that need a real, elevated Windows desktop are `npm run check:*` scripts and are listed
  in each `tests/phaseN/WINDOWS.md`.
- UI tests run the real `App` against `FakeCore`, so they exercise every screen without a service.

## The UI without Windows: the preview build

```bash
npm run preview
# open packages/ui/preview/cloak-ui-preview.html
```

A single-file build of the renderer wired to `FakeCore`. Query strings set the scene:
`?locked=1` (a session running), `?failed=1` (the failed/recovery state), and `#mini` renders the
keep-on-top window. This is how the screenshots in the README are made (Playwright against the
preview).

## Building the installer

On Windows:

```powershell
npm run dist:win   # runs all of the steps below, in order
```

Step by step, if you need one part on its own:

```powershell
npm run build                   # TypeScript
npm run build:sea               # standalone service, watchdog and recovery executables
npm run build:install-helpers   # main-install.js / main-uninstall.js, run by the installer
npm run build:extension         # the browser extension
npm -w @cloak/ui run build      # electron-vite production build
npm -w @cloak/ui run dist:win   # electron-builder → NSIS installer (refuses if a step above was skipped)
```

Output: `packages\ui\release\Cloak Setup <version>.exe` (plus `win-unpacked\`).
`npm -w @cloak/ui run dist:win:dir` builds only the unpacked folder, which is quicker for testing.
The version comes from `packages/ui/package.json`. Icons are in `packages/ui/resources`
(`icon.svg` is the source for `icon.png` and `icon.ico`).

## Rules the code follows

These are enforced by review, tests and lint rules — please keep them.

1. **There is always a way out.** The stop code and the 48-hour reset are never frozen, at any
   lockdown level, in any state. No change may make the reset longer or conditional.
2. **Documented Windows mechanisms only.** No drivers, no process hiding, no anti-debugging, no
   antivirus evasion. Safe Mode is never blocked. `regedit.exe` is never blocked.
3. **Journal first, then change.** Every machine change is recorded before it is applied and
   must be fully reversible from the journal alone.
4. **Clocks.** `Date.now()` is banned by lint — use the `MonotonicClock` for elapsed time and
   `WallClock` only where a real timestamp is needed. (The one exception is the UI-only Focus
   session timer in `renderer/core/focus.ts`, which enforces nothing; it carries a commented
   lint exemption.)
5. **The window holds no power.** The UI — including the keep-on-top window — can only send the
   same requests a user could make; it never ends a session on its own.
6. **Honest UI copy.** The app never claims protection it isn't providing; failures are shown as
   failures.

## The UI: theme, screens, Focus session

- **Theme.** `styles/mine.css` defines the palette (`--mine-*`), block colours (`--block-*`,
  mapped onto the identity palette `--cat-*`), fonts (EB Garamond headings, Geist body — bundled
  in `assets/fonts` with their OFL licences) and component styles. It loads last and overrides
  tokens with `html:root` so it wins in both light and dark modes.
- **Dashboard** (`screens/Overview.tsx`) — the mascot (`components/Mascot.tsx`: CSS float and
  blink, eyes follow the pointer with one direct style write, no re-render), the status line, then
  active blocks, today's blocks and the summary.
- **Statistics** — `aggregateRange` in `packages/shared/src/types/stats.ts` splits each day by
  profile (`DayTotal.byProfile`); `Stats.tsx` stacks the bars in block colours.
- **Focus session** (`screens/FocusSession.tsx`, store in `core/focus.ts`) — the Windows Clock
  style timer, daily goal and streak, tasks and the music card. State lives in `localStorage`
  under `cloak.focus`; the main window and the keep-on-top window share it through the `storage`
  event. A run is credited to today's total once, when it is paused, reset or finished.
- **Keep-on-top window** — `main/index.ts` (`openMiniTimer`, IPC `cloak:timer:*`) opens a
  220×196 frameless, always-on-top window in the top-right corner of the current display, loading
  the renderer with `#mini`. In the preview it falls back to a popup (`core/timer-window.ts`).

## Contributing

1. Branch from `main`.
2. Keep `npm run typecheck`, `npm run lint`, `npm run format:check` and `npm test` green.
3. UI changes: add or update tests in `packages/ui/src/renderer/__tests__`, and check the
   screen in the preview build.
4. Enforcement changes: update [ENFORCEMENT.md](ENFORCEMENT.md) and, where it applies,
   [RECOVERY.md](RECOVERY.md) — `npm run check:enforcement-doc` and `check:recovery-doc` keep
   them honest.
5. Open a pull request describing what changed and how it was verified.

## Further reading

- [ENFORCEMENT.md](ENFORCEMENT.md) — the seven enforcement layers and their limits
- [RECOVERY.md](RECOVERY.md) — getting a machine back by hand
- [HANDOFF.md](HANDOFF.md) — history, decisions and current status by phase
- [DEVELOPMENT_PLAN.md](DEVELOPMENT_PLAN.md) — the phased plan
- [`tests/README.md`](../tests/README.md) — how the phase suites are organised
