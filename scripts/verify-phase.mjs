#!/usr/bin/env node
/**
 * Cloak phase gate runner.
 *
 *   npm run verify:phase1        run phase 1's gate
 *   node scripts/verify-phase.mjs 4 --only=windows
 *
 * Every phase declares its steps here. A step marked `platform: 'win32'` is skipped
 * (loudly) on other platforms rather than silently passing, so a Linux run can never
 * be mistaken for a full verification.
 */
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};
const paint = (c, s) => (process.stdout.isTTY ? `${c}${s}${C.reset}` : s);

/** @typedef {{name:string, run:string, args:string[], platform?:'win32', why:string}} Step */

/**
 * The exit code a check uses to say "I could not run".
 *
 * There are three outcomes, not two, and collapsing the third into "pass" is how
 * a gate ends up green over a check that never happened. `check-layout.mjs`
 * skips when Playwright has no browser installed, which is a reasonable thing
 * for it to do and a terrible thing for the gate to call success.
 */
const DID_NOT_RUN = 2;

/**
 * Is this process allowed to edit the hosts file?
 *
 * Asked here, before anything runs, purely so the answer arrives in the first
 * second rather than the ninetieth. The enforcement check asks the same question
 * for itself and refuses on its own terms; what this adds is not a second gate
 * but the chance to restart elevated *before* sitting through nine steps that
 * were always going to pass.
 *
 * Opening the file is the probe rather than any privilege API, for the reason
 * documented at length in `check-enforcement.mjs`: it tests the exact capability
 * needed and has no other way to fail.
 */
function canEditHosts() {
  if (!IS_WIN) return true;
  try {
    closeSync(
      openSync(
        `${process.env.SystemRoot ?? 'C:\\Windows'}\\System32\\drivers\\etc\\hosts`,
        'r+',
      ),
    );
    return true;
  } catch {
    return false;
  }
}

const npx = IS_WIN ? 'npx.cmd' : 'npx';
const npm = IS_WIN ? 'npm.cmd' : 'npm';

/** @type {Record<string, {title:string, steps:Step[]}>} */
const PHASES = {
  0: {
    title: 'Foundation & toolchain',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'All service workspaces compile under strict TypeScript',
      },
      {
        name: 'typecheck ui',
        run: npx,
        args: ['tsc', '-p', 'packages/ui/tsconfig.json', '--noEmit'],
        why: 'The renderer compiles too — it is a separate program',
      },
      {
        name: 'lint',
        run: npx,
        args: ['eslint', '.'],
        why: 'Zero lint errors, including the Date.now() ban',
      },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit tests',
        run: npx,
        args: ['vitest', 'run'],
        why: 'The smoke test passes',
      },
      {
        name: 'workspace graph',
        run: 'node',
        args: ['scripts/check-workspace-graph.mjs'],
        why: 'No dependency cycles; @cloak/shared stays dependency-free',
      },
    ],
  },
  1: {
    title: 'Domain model & policy engine',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'unit tests + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'State machine, matchers and policy freezing are covered ≥90%',
      },
    ],
  },
  2: {
    title: 'Store, clock, emergency unlock',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'unit tests + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Crash recovery, seal tampering, clock anomalies, hold-timer reset',
      },
    ],
  },
  3: {
    title: 'Core service, IPC, watchdog',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'unit + integration',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'IPC auth and replay, frozen-RPC refusal, restart-on-kill, recovery across a restart',
      },
      {
        name: 'service survives a kill',
        run: 'node',
        args: ['scripts/check-service.mjs'],
        why: 'A real detached service keeps a session locked when its client is killed',
      },
      // Named pipes are the one part of this phase Linux genuinely cannot test:
      // an endpoint is a *file* there and a kernel object here, and the two fail
      // in completely different ways. The same real-process check, run where that
      // difference exists.
      {
        name: 'named-pipe transport',
        run: 'node',
        args: ['scripts/check-service.mjs'],
        platform: 'win32',
        why: 'The service is reachable over \\\\.\\pipe and survives a kill there too',
      },
    ],
  },
  4: {
    title: 'Windows enforcement adapters',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'adapter unit tests',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Golden command snapshots; restore is an exact inverse',
      },
      {
        name: 'service survives a kill',
        run: 'node',
        args: ['scripts/check-service.mjs'],
        why: 'R8 still holds now that enforcement is real',
      },
      {
        name: 'REAL blocking round-trip',
        run: 'node',
        args: ['scripts/check-enforcement.mjs'],
        platform: 'win32',
        needsAdmin: true,
        why: 'Blocks for real, then leaves the machine byte-identical (R2)',
      },
    ],
  },
  /**
   * Session controls — the stop code and the break timer.
   *
   * Between phases 4 and 6 rather than inside either, because these two touch
   * every layer at once: shared types, the session machine, the engine's clock
   * arithmetic, the RPC surface and three screens. Its gate is correspondingly
   * broad — there is no single Windows behaviour to prove here, only that the
   * whole stack still agrees with itself.
   */
  controls: {
    title: 'Session controls — stop code & break timer',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      {
        name: 'typecheck ui',
        run: npx,
        args: ['tsc', '-p', 'packages/ui/tsconfig.json', '--noEmit'],
        why: 'The renderer compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Clock tampering during a break, stop-code backoff, a break that survives a restart',
      },
      {
        name: 'service survives a kill',
        run: 'node',
        args: ['scripts/check-service.mjs'],
        why: 'R8 still holds with the new RPC surface',
      },
      {
        name: 'renderer builds',
        run: 'node',
        args: ['scripts/build-preview.mjs'],
        why: 'The break card and the two new screens bundle',
      },
      {
        name: 'responsive layout',
        run: 'node',
        args: ['scripts/check-layout.mjs'],
        why: 'Settings and the taller active screen survive 10 widths — jsdom cannot see layout',
      },
      {
        name: 'REAL blocking round-trip',
        run: 'node',
        args: ['scripts/check-enforcement.mjs'],
        platform: 'win32',
        needsAdmin: true,
        why: 'Enforcement is untouched by any of this, and R2 still holds',
      },
    ],
  },
  5: {
    title: 'Dashboard UI',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      {
        name: 'typecheck ui',
        run: npx,
        args: ['tsc', '-p', 'packages/ui/tsconfig.json', '--noEmit'],
        why: 'The renderer compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'component tests',
        run: npx,
        args: ['vitest', 'run'],
        why: 'Every screen renders; no control that could weaken a locked session',
      },
      {
        name: 'renderer builds',
        run: 'node',
        args: ['scripts/build-preview.mjs'],
        why: 'The interface bundles, and every asset resolves in the single-file build',
      },
      {
        name: 'responsive layout',
        run: 'node',
        args: ['scripts/check-layout.mjs'],
        why: 'No overflow and no stranded cards across 10 widths — jsdom cannot see layout',
      },
      {
        name: 'electron packages',
        run: npm,
        args: ['run', '-w', '@cloak/ui', 'build'],
        platform: 'win32',
        why: 'The desktop app builds on the target platform',
      },
    ],
  },
  /**
   * Phase 6 split in two.
   *
   * The scheduler and the profile editors are independently useful, fully
   * testable in the sandbox, and touch nothing the YouTube extension touches.
   * The extension needs a browser-extension harness that does not exist yet and a
   * Windows enterprise-policy install that belongs with phase 7's packaging, so
   * it gets its own half rather than holding up a working scheduler.
   */
  '6a': {
    title: 'Scheduler and profile editors',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      {
        name: 'typecheck ui',
        run: npx,
        args: ['tsc', '-p', 'packages/ui/tsconfig.json', '--noEmit'],
        why: 'The renderer compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'DST both ways, the missed-fire boundary, export/import round-trip, editors',
      },
      {
        name: 'scheduled start with nothing open',
        run: 'node',
        args: ['scripts/check-schedule.mjs'],
        why: 'A real detached service starts a block with no client connected (R8)',
      },
      {
        name: 'service survives a kill',
        run: 'node',
        args: ['scripts/check-service.mjs'],
        why: 'R8 still holds with the scheduler running',
      },
      {
        name: 'renderer builds',
        run: 'node',
        args: ['scripts/build-preview.mjs'],
        why: 'Five new screens bundle',
      },
      {
        name: 'responsive layout',
        run: 'node',
        args: ['scripts/check-layout.mjs'],
        why: 'Nine screens across 10 widths — jsdom cannot see layout',
      },
      {
        name: 'REAL blocking round-trip',
        run: 'node',
        args: ['scripts/check-enforcement.mjs'],
        platform: 'win32',
        needsAdmin: true,
        why: 'Enforcement is untouched by any of this, and R2 still holds',
      },
    ],
  },
  '6b': {
    title: 'YouTube Fortress',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles, including the extension package',
      },
      {
        name: 'typecheck ui',
        run: npx,
        args: ['tsc', '-p', 'packages/ui/tsconfig.json', '--noEmit'],
        why: 'The renderer compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Allowed video plays, shorts blocked, feed emptied, sealed when unreachable',
      },
      {
        name: 'workspace graph',
        run: 'node',
        args: ['scripts/check-workspace-graph.mjs'],
        why: 'The new extension package has not introduced a cycle',
      },
      {
        name: 'fail-closed round-trip',
        run: 'node',
        args: ['scripts/check-fortress.mjs'],
        why: 'A real service notices the filter going quiet and blocks YouTube itself',
      },
      {
        name: 'renderer builds',
        run: 'node',
        args: ['scripts/build-preview.mjs'],
        why: 'The interface bundles with the filter banner',
      },
      {
        name: 'REAL blocking round-trip',
        run: 'node',
        args: ['scripts/check-enforcement.mjs'],
        platform: 'win32',
        needsAdmin: true,
        why: 'The Fortress changed which hosts are sunk — R2 must still hold',
      },
    ],
  },
  '7a': {
    title: 'Statistics, the failed-state screen, and recovery',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles, including the recovery tool',
      },
      {
        name: 'typecheck ui',
        run: npx,
        args: ['tsc', '-p', 'packages/ui/tsconfig.json', '--noEmit'],
        why: 'The renderer compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Sessions crossing midnight and week boundaries, DST, every contract method answered',
      },
      {
        name: 'workspace graph',
        run: 'node',
        args: ['scripts/check-workspace-graph.mjs'],
        why: 'No cycles',
      },
      {
        name: 'recovery document',
        run: 'node',
        args: ['scripts/check-recovery-doc.mjs'],
        why: 'Every path and command in RECOVERY.md matches the source',
      },
      {
        name: 'recovery without Cloak',
        run: 'node',
        args: ['scripts/check-recovery.mjs'],
        why: 'The real binary repairs a corrupted install with no journal',
      },
      {
        name: 'renderer builds',
        run: 'node',
        args: ['scripts/build-preview.mjs'],
        why: 'Statistics and the recovery screen bundle',
      },
      {
        name: 'responsive layout',
        run: 'node',
        args: ['scripts/check-layout.mjs'],
        why: 'Ten screens across ten widths — jsdom cannot see layout',
      },
      {
        name: 'REAL blocking round-trip',
        run: 'node',
        args: ['scripts/check-enforcement.mjs'],
        platform: 'win32',
        needsAdmin: true,
        why: 'The service now wires real enforcement — R2 must still hold',
      },
    ],
  },
  '7c': {
    title: 'The application talks to the service',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      {
        name: 'typecheck ui',
        run: npx,
        args: ['tsc', '-p', 'packages/ui/tsconfig.json', '--noEmit'],
        why: 'The main process, the preload and the renderer all compile',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Error codes survive the IPC hop, and the core is found wherever it is built',
      },
      {
        name: 'R8 boundary',
        run: 'node',
        args: ['scripts/check-workspace-graph.mjs'],
        why: 'The interface can reach the client and not the daemon',
      },
      {
        name: 'REAL service round-trip',
        run: 'node',
        args: ['scripts/check-transport.mjs'],
        why: 'A real core on a real pipe: relay, events, reconnect, and a session that outlives the window',
      },
      {
        name: 'renderer builds',
        run: 'node',
        args: ['scripts/build-preview.mjs'],
        why: 'The preview still runs against the fake',
      },
      {
        name: 'renderer serves in development',
        run: 'node',
        args: ['scripts/check-renderer-dev.mjs'],
        why: 'A production build passing told us nothing about the dev server, which is what ran',
      },
      {
        name: 'responsive layout',
        run: 'node',
        args: ['scripts/check-layout.mjs'],
        why: 'Including the screen shown when there is no service',
      },
    ],
  },
  '7d': {
    title: 'Honest enforcement — the documentation matches the mechanism',
    steps: [
      {
        name: 'typecheck',
        run: npx,
        args: ['tsc', '--build', '--force'],
        why: 'Compiles',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Nothing regressed while the comments were being corrected',
      },
      {
        name: 'the enforcement document is true',
        run: 'node',
        args: ['scripts/check-enforcement-doc.mjs'],
        why: 'Counts, resolver, markers, layer order and extension status read out of the code — and no file claims more than the mechanism can do',
      },
      {
        name: 'the diagnostic runs',
        run: 'node',
        args: ['scripts/doctor.mjs'],
        why: 'The answer to "what is Cloak doing to this machine" has to come from the machine',
      },
    ],
  },
  8: {
    title: 'The 48-hour reset, and the rule set it changed',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer, which the bare tsc build does not reach',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'the reset acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase8'],
        why: 'Exit tests 1–15: the countdown, the offline cap, the seal, the retirement, and a restore byte-identical to an ordinary session end',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Nothing regressed while the second door was being replaced',
      },
      {
        name: 'the recovery document is true',
        run: 'node',
        args: ['scripts/check-recovery-doc.mjs'],
        why: "The reset's timings, its file and its buttons read out of the source — the one document nobody exercises until they are already in trouble",
      },
      {
        name: 'the enforcement document is still true',
        run: 'node',
        args: ['scripts/check-enforcement-doc.mjs'],
        why: 'The rule rewrite touched the file that says what R1 forbids',
      },
    ],
    // Exit tests 16 and 17 cannot be automated: one needs the system clock
    // changed with administrator rights, the other needs the machine actually
    // switched off. A gate that quietly omitted them would report a green phase
    // 8 on fifteen seventeenths of the evidence.
    manual: [
      'Two exit tests are left, and neither can be automated:',
      '  16  a clock change during a reset credits nothing   — tests/phase8/WINDOWS.md, checks W0 and W1 (W0 step 4 and W1 need administrator rights)',
      '  17  a real reboot credits the real gap, capped      — tests/phase8/WINDOWS.md, check W2 (no administrator rights needed)',
    ],
  },
  9: {
    title: 'Hard lockdown — the five blocks',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'the hard-lockdown acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase9'],
        why: 'Exit tests 1–9: HKU not HKCU, the four conditionally-unprotected names, regedit.exe never touched, crash recovery, and the reset still completing with every block active',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Nothing regressed while the protected-process floor became capability-conditional',
      },
    ],
    // Exit tests 10, 11 and 12 need a real, logged-in Windows desktop — Task
    // Manager actually failing to open, a Settings page actually refusing to
    // navigate, a human looking at the screen. The uninstall-refusal named in
    // exit test 10 cannot be tested at all yet: the uninstaller does not exist
    // until phase 14 builds it. A gate that omitted this note would report a
    // green phase 9 on nine twelfths of the evidence, one of the three
    // remaining twelfths untestable by anyone until a later phase.
    manual: [
      'Three exit tests are left, and none can be automated:',
      '  10  Task Manager / clock change / Accounts refused during a locked session',
      '      — tests/phase9/WINDOWS.md, check H1 (needs administrator rights)',
      '      NOTE: the uninstall-refusal half of this exit test cannot be checked at',
      '      all until phase 14 builds the uninstaller it is refusing to run',
      '  11  Bluetooth and the printer queue stay open — the scoping actually scopes',
      '      — tests/phase9/WINDOWS.md, check H1 (same run as test 10)',
      '  12  session ends → the machine and the account policy are both back to normal',
      '      — tests/phase9/WINDOWS.md, check H1 (same run as tests 10 and 11)',
    ],
  },
  10: {
    title: 'Lock types — five of Cold Turkey’s seven',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'the lock-type acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase10'],
        why: 'Exit tests 1–3: no sequence of ≤8 events satisfies a lock early, every lock type’s state survives a restart, and the 48-hour reset completes under every one of them regardless of what the lock itself would refuse',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'Nothing regressed while the stop code became one of five lock types',
      },
    ],
    // Exit test 4 needs real Windows, but it asks nothing new of it: R2 still
    // holds, which is exactly what `check-enforcement.mjs` already proves and
    // nothing in this phase touches. Re-run it rather than duplicate it.
    manual: [
      'One exit test is left, and it is a re-run rather than a new check:',
      '  4  Windows: check-enforcement.mjs — R2 still holds',
      '     — run `node scripts/check-enforcement.mjs` again (needs administrator',
      '       rights); lock types touch the session machine and the stop code,',
      '       neither of which that check exercises, so a pass here is confirming',
      '       nothing regressed, not testing something new',
    ],
  },
  '11a': {
    title: 'The website extension — a real filter',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'decideWebsite, the bridge carrying a second policy, the Fortress-off fix, the browser-chrome scheme guard',
      },
      {
        name: 'the website-filter acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase11'],
        why: 'Exit test 1: path, wildcard, keyword, *.* and its exceptions, the notexample.com trap. Exit test 2: a real Chromium loads the bundle and blocks a real navigation — needs npm run build:extension and npx playwright install chromium first, and declines visibly (not a false pass) if either is missing',
      },
      {
        name: 'extension bundle builds',
        run: npm,
        args: ['run', 'build:extension'],
        why: 'The esbuild step that makes the extension loadable at all, not just tsc-clean',
      },
    ],
    // Exit test 3 needs no new file: `packages/core/src/service/fortress.test.ts`
    // already covers it (a web page, a different extension and a wrong token are
    // all refused, and a refused request is never counted as the filter being
    // alive) and did not need to change for this phase beyond the second policy
    // field the bridge now also serves.
    //
    // Exit tests 4-7 are 11b's — the escalation ladder, unsupported-browser
    // detection, incognito, and the two Windows checks. Deferred with 11b by the
    // owner's own instruction: build the extension first, its trust model after.
    manual: [
      'Four exit tests belong to 11b, deferred with it (owner decision, 20 Sep 2026):',
      '  4  the escalation ladder — hosts sink first, browser closed only on the second',
      '     stage, rate-limited to three kills a session',
      '  5  an Electron application is never mistaken for an unsupported browser',
      '  6  Windows: force-installed by policy; disabling it sinks the denylist and',
      '     closes the browser only on the second stage; incognito is covered',
      '  7  Windows: check-enforcement.mjs — the policy now changes which hosts are',
      '     sunk, so R2 must still hold',
      '',
      'Not yet built, independent of 11b: a UI editor for `websites.urlRules` — the',
      "field is set today by editing a profile's JSON directly. And the plan's own",
      'declarativeNetRequest half — this build enforces every website rule through',
      '`webNavigation`/`tabs`, the mechanism already proven correct for YouTube,',
      'rather than also compiling a DNR ruleset for the bulk case. DNR would only',
      'add resilience (surviving a killed service worker) and raw throughput on top',
      'of a mechanism that is already functionally complete — see PARITY_PLAN.md.',
    ],
  },
  '11b': {
    title: 'The service stops trusting the browser',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'The rate limit, the process-closing mechanics, websiteFilterStatus’s three independent triggers, the hosts-layer fallback, and a real Daemon over real RPC closing an unfiltered browser',
      },
      {
        name: 'the escalation-ladder acceptance test',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase11'],
        why: 'Exit test 4: hosts sink first with the browser still running, closing begins only once that is confirmed insufficient, and the third failure degrades rather than looping. Exit test 5: an Electron application is never mistaken for an unsupported browser',
      },
    ],
    // Exit tests 6 and 7 need a real Windows desktop and a real browser —
    // disabling the extension, watching the grace period, watching the
    // second-stage close, and (7) re-running check-enforcement.mjs now that
    // the policy can change which hosts are sunk mid-session.
    //
    // Exit test 6's own wording ("force-installed by policy") assumes the
    // fork S1 ruled out for this machine: off-store force-install needs
    // domain-join, Azure-AD-join or Chrome-Enterprise-Core-enrollment, none
    // of which apply here (PARITY_PLAN.md §5). The owner's decision, 20 Sep
    // 2026, was the user-loaded, user-removable extension instead, with this
    // phase's escalation ladder as the primary defence rather than a
    // backstop. The rest of exit test 6 — disabling it sinks the denylist
    // within the grace period, closing happens only on the second stage,
    // incognito is covered — is unaffected by that fork and is exactly what
    // tests/phase11/WINDOWS.md walks through by hand.
    manual: [
      'Two exit tests need a real Windows desktop, in tests/phase11/WINDOWS.md:',
      '  6  disabling the loaded extension mid-session sinks the denylist within',
      '     the grace period and closes the browser only on the second stage;',
      '     incognito is covered — force-install itself does not apply on this',
      '     machine (S1, PARITY_PLAN.md §5); the user-loaded extension is the',
      '     shipped architecture, not a stand-in for a missing capability',
      '  7  check-enforcement.mjs — the policy now changes which hosts are',
      '     sunk mid-session (not just at apply time), so R2 must still hold',
    ],
  },
  '12a': {
    title: 'Breaks that unblock — real relief',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'reliefPlanFor’s capability split, firewall/DNS undoing a prior apply rather than only skipping, the process sweeper decoupled from appTermination, and a real SessionEngine relief lifecycle: apply → relief → re-apply, a failed relief or re-apply degrading rather than throwing, and a service killed mid-break coming back on the real plan',
      },
      {
        name: 'the relief acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase12'],
        why: 'Exit test 6: the source scan finds relief nowhere outside its audited and mechanism sites',
      },
      {
        name: 'REAL relief round-trip',
        run: 'node',
        args: ['scripts/check-relief.mjs'],
        platform: 'win32',
        needsAdmin: true,
        why: 'Exit tests 1 and 8: a real hosts-file block lifts under relief and returns when it ends, and the machine is left exactly as it was found (R2, through a break)',
      },
    ],
    // This is relief alone — the phase's namesake feature, fully audited
    // and fully specified in the plan — not the whole of phase 12. The
    // plan's four new break types (Pomodoro, allowance, reward, sessions) and
    // their start gates are a materially larger, much less specified
    // redesign of `BreakPolicy` itself, orthogonal to relief, and are their
    // own follow-on phase (12b) rather than a reason to hold this back —
    // exactly the reasoning phase 11 already used to split into 11a/11b.
    //
    // Exit test 3 ("allowance, reward and session accounting under clock
    // tampering in both directions") cannot exist until 12b builds those
    // types; there is nothing yet to tamper with the clock of. Exit tests 4
    // and 5 do not wait for 12b — they are properties of the *existing*
    // accrual break type plus relief, both covered above.
    manual: [
      'Deferred to phase 12b (now built — see verify:phase12b):',
      '  3  allowance, reward and session accounting under clock tampering in',
      '     both directions — needs the four new break types this phase does',
      '     not build (Pomodoro, allowance, reward, sessions) plus their',
      '     random-text/delay start gates',
    ],
  },
  '12b': {
    title: 'Breaks that unblock — four new break types',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'The five-type BreakSpec union’s pure arithmetic, the usage ledger, both start gates end to end through a real SessionEngine, the v4→v5 seal migration, and the frozen-break rule extended to spec/gate',
      },
      {
        name: 'the break-types acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase12'],
        why: 'Exit test 3: allowance, reward and session accounting is unmoved by winding the wall clock in either direction, proven through a real SessionEngine rather than the pure functions alone',
      },
    ],
    // Exit tests 1, 2, 4, 5, 6, 7 and 8 are 12a’s and unaffected by the four
    // new break types — 12a’s own gate (`verify:phase12a`) already covers
    // them, including the one real-machine step. Nothing here re-runs it,
    // for the same reason phase 10’s gate did not re-run phase 9’s: none of
    // this phase touches what that evidence was about.
    manual: [
      'Nothing outstanding for this phase specifically — see verify:phase12a',
      'for exit tests 1, 2, 4, 5, 6, 7 and 8, none of which this phase’s new',
      'break types change the truth of.',
    ],
  },
  '13a': {
    title: 'Statistics — website time',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'advanceDwell’s shared start/end bookkeeping, the sealed ActivityStore (append, tamper detection, clear), POST /visit’s auth and size cap, recordActivity’s session scoping, and the four activity.* RPC methods over a real Daemon',
      },
      {
        name: 'extension bundle builds',
        run: npm,
        args: ['run', 'build:extension'],
        why: 'The tab-tracking listeners (tabs.onActivated/onUpdated/onRemoved, windows.onFocusChanged) are new top-level registrations — the same place an earlier missing permission once silently aborted everything after it (see tests/phase11/website-extension.test.ts’s own history)',
      },
      {
        name: 'the website-time acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase11', 'tests/phase13'],
        why: 'Per-site time, incognito included not excluded, keyword search, JSON export and deletion, tampering detected — plus a real Chromium proving the new listeners register without crashing the service worker (declines visibly, not a false pass, if Playwright/the bundle is missing)',
      },
    ],
    // What a real `/visit` POST from a real, loaded extension actually looks
    // like end to end needs `chrome.storage.managed` configured through the
    // real Windows registry — the exact mechanism behind the network-blocking
    // incident recorded in tests/phase11/WINDOWS.md. Deliberately not
    // automated here; see that file and tests/phase13/website-time.test.ts’s
    // own header comment for why the Playwright test above stops at "the
    // worker survives" rather than "a visit was reported".
    manual: [
      'One verification needs a real, disposable browser profile, never your',
      'everyday one — see tests/phase11/WINDOWS.md for the incident this',
      'guards against, and follow the same disposable-profile discipline here:',
      '  - load the built extension, point it at a real (throwaway) Cloak',
      '    service via the registry-based managed policy, start a session,',
      '    switch tabs across a couple of real sites, then confirm',
      '    activity.topTargets shows them with sane durations',
    ],
  },
  '13b': {
    title: 'Statistics — application time',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'ForegroundTracker’s PowerShell/P-Invoke command, its dwell bookkeeping (unchanged vs. changed vs. a failed read vs. genuinely no foreground window), and the poller wired into a real Daemon timer landing in recordActivity',
      },
      {
        name: 'the application-time acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase13'],
        why: 'Time only accrues while an app actually holds focus (not merely runs), app entries are never incognito, site and app totals stay separate in the one shared store, and a failed reading loses accuracy rather than fabricating a focus change',
      },
    ],
    // Not a `steps` entry, unlike `check-relief.mjs` in 12a: that script needs
    // administrator rights but no ongoing attention once started, so it fits
    // an unattended gate run. `check-foreground.mjs` asks a real person to
    // click two real windows on a timer partway through — running that
    // unattended inside `npm run verify:phase13b` would just hang or fail the
    // gate waiting on a click nobody is there to make. GetForegroundWindow
    // needs no elevation and no extension, so this is the whole of this
    // phase's outstanding real-machine evidence, not a stand-in for a harder
    // walkthrough.
    manual: [
      'One verification needs a real, unlocked, interactive desktop session —',
      'not a Windows Service context, not CI:',
      '  node scripts/check-foreground.mjs',
      '  It opens Notepad and Paint and asks you to click between them a',
      '  couple of times on a timer, then confirms the recorded focus',
      '  switch has the right process name and a sane duration. No',
      '  administrator rights needed — about twenty seconds at the keyboard.',
    ],
  },
  14: {
    title: 'Packaging, signing, install',
    steps: [
      {
        name: 'typecheck',
        run: npm,
        args: ['run', 'typecheck'],
        why: 'Compiles — including the renderer',
      },
      { name: 'lint', run: npx, args: ['eslint', '.'], why: 'Clean' },
      {
        name: 'format',
        run: npx,
        args: ['prettier', '--check', '.'],
        why: 'Formatting is consistent',
      },
      {
        name: 'unit + integration + coverage',
        run: npx,
        args: ['vitest', 'run', '--coverage'],
        why: 'DPAPI wrapping and its migration from a legacy plain key, the Task Scheduler XML and argv, the data-directory ACL, the extension bridge policy keys, and the uninstall lock-check against a real Daemon over real RPC',
      },
      {
        name: 'the packaging/install acceptance tests',
        run: npx,
        args: ['vitest', 'run', '--project', 'phase', 'tests/phase14'],
        why: 'The extension bridge token is exactly the one KeyStore produced, never a second one; the uninstaller refuses a real locked session and proceeds once it ends or once nothing answers; a legacy plain key migrates to DPAPI on first read; nothing in the install modules reaches the network',
      },
      {
        name: 'workspace graph',
        run: 'node',
        args: ['scripts/check-workspace-graph.mjs'],
        why: 'The new install/ modules stay inside @cloak/core — no backdoor around the @cloak/core/client boundary R8 depends on',
      },
      {
        name: 'RECOVERY.md is still true',
        run: 'node',
        args: ['scripts/check-recovery-doc.mjs'],
        why: 'The background task name and the extension bridge policy keys this phase added are read out of source, the same discipline every other fact on that page already has',
      },
      {
        name: 'SEA binaries build',
        run: npm,
        args: ['run', 'build:sea'],
        platform: 'win32',
        why: 'cloak-core, cloak-watchdog and cloak-recover actually compile to real, separately-named executables — Node’s Single Executable Application feature, no native module, no pkg/nexe',
      },
      {
        name: 'SEA binaries run standalone',
        run: 'node',
        args: ['scripts/check-sea-binaries.mjs'],
        platform: 'win32',
        why: 'Each binary runs with no real Node on PATH, and cloak-core.exe’s own process image name is exactly cloak-core.exe — the name firewall.ts’s and process.ts’s already-shipped rules assume',
      },
      {
        name: 'install helpers bundle',
        run: npm,
        args: ['run', 'build:install-helpers'],
        why: 'main-install.ts/main-uninstall.ts bundle cleanly for the NSIS hooks to run under the packaged Electron binary',
      },
      {
        name: 'renderer + main process build',
        run: npm,
        args: ['run', '-w', '@cloak/ui', 'build'],
        why: 'electron-vite build produces the out/ directory electron-builder packages — without it there is nothing for the next step to package',
      },
      {
        name: 'electron-builder --dir (unpacked, non-destructive)',
        run: npm,
        args: ['run', '-w', '@cloak/ui', 'dist:win:dir'],
        platform: 'win32',
        why: 'The packaging config actually produces cloak-core.exe/cloak-watchdog.exe/cloak-recover.exe sitting at the install root — not one level too deep under resources\\ — without installing anything, writing the registry, or registering a task',
      },
    ],
    // Every one of these needs administrator rights and mutates real machine
    // state — a real Scheduled Task as SYSTEM, real HKLM registry keys, a
    // real NSIS install/uninstall — in a way nothing else in this project
    // has: every other real-machine check restores itself when the terminal
    // closes, and this is the first phase whose manual walkthrough does not.
    // See tests/phase14/WINDOWS.md for the full step-by-step, including its
    // own "use a VM or a disposable Windows install if you have one" warning.
    manual: [
      'tests/phase14/WINDOWS.md — needs a real, disposable Windows environment:',
      '  1  install → 2-minute session → uninstall refused → session ends →',
      '     uninstall succeeds → hosts, firewall, DNS, registry and the',
      '     Scheduled Task all clean (full round trip)',
      '  2  install → lock → Safe Mode → machine unrestricted, manual commands',
      '     work → normal boot → state consistent (Task Scheduler does not run',
      '     in Safe Mode, the same property RECOVERY.md already documents)',
      '  3  a 48-hour reset completes on an installed build, run through the',
      '     real Scheduled-Task-launched pair rather than a dev process',
      '  4  cloak-recover.exe restores a deliberately corrupted real install',
      '  5  full suite green, coverage held — already covered above',
    ],
  },
};

/** The npm script the current gate was invoked as, for messages children print. */
let gateCommand = 'verify';

function runStep(step) {
  return new Promise((res) => {
    const started = Date.now();
    const child = spawn(step.run, step.args, {
      cwd: ROOT,
      stdio: 'inherit',
      shell: IS_WIN,
      // So a check that has to tell the user to re-run something names the gate
      // they were actually running. It used to hardcode `verify:phase4`, which
      // sent anyone running a later gate to the wrong command.
      env: { ...process.env, CLOAK_GATE_COMMAND: gateCommand },
    });
    child.on('error', (err) =>
      res({ ok: false, ms: Date.now() - started, err: err.message }),
    );
    // Exit 2 means "this check could not run" — distinct from passing and from
    // failing. Without it a step that skips itself reports success, and the gate
    // prints PASSED for a check that never happened.
    child.on('close', (code) =>
      res({
        ok: code === 0,
        skipped: code === DID_NOT_RUN,
        ms: Date.now() - started,
        code,
      }),
    );
  });
}

async function main() {
  const phase = process.argv[2];
  const only = process.argv.find((a) => a.startsWith('--only='))?.split('=')[1];

  if (!phase || !PHASES[phase]) {
    console.error(`\nUsage: node scripts/verify-phase.mjs <phase>\n`);
    console.error(
      `Phases: ${Object.keys(PHASES)
        .map((k) => `${k} — ${PHASES[k].title}`)
        .join('\n        ')}\n`,
    );
    process.exit(2);
  }

  gateCommand = `verify:phase${phase}`;
  const { title, steps } = PHASES[phase];
  const bar = '─'.repeat(64);
  console.log(
    `\n${paint(C.bold + C.cyan, `CLOAK — PHASE ${phase} GATE`)}  ${paint(C.dim, title)}`,
  );
  console.log(paint(C.gray, bar));
  console.log(paint(C.gray, `platform: ${process.platform}  node: ${process.version}`));

  // Said now, not in ninety seconds' time. The enforcement step refuses without
  // administrator rights, and discovering that only after every other step has
  // run is a two-minute wait for news that was available immediately.
  const elevatedSteps = steps.filter((s) => s.needsAdmin === true);
  if (elevatedSteps.length > 0 && !canEditHosts()) {
    console.log(paint(C.gray, bar));
    console.log(
      paint(C.yellow + C.bold, '  NOT ELEVATED') +
        paint(
          C.dim,
          `  — ${elevatedSteps.map((s) => `"${s.name}"`).join(', ')} will fail.`,
        ),
    );
    console.log(
      paint(
        C.dim,
        `  Everything else still runs. To do the whole gate, close this window,\n` +
          `  right-click PowerShell → "Run as administrator", then:\n` +
          `      cd ${ROOT}\n` +
          `      npm run verify:phase${phase}`,
      ),
    );
  }
  console.log(paint(C.gray, bar) + '\n');

  const results = [];
  for (const step of steps) {
    const winOnly = step.platform === 'win32';
    if (winOnly && !IS_WIN && only !== 'windows') {
      console.log(
        `${paint(C.yellow, '  SKIP')}  ${step.name} ${paint(C.dim, '(Windows only)')}`,
      );
      results.push({ step, status: 'skipped' });
      continue;
    }
    if (only === 'windows' && !winOnly) {
      results.push({ step, status: 'skipped' });
      continue;
    }
    console.log(
      `${paint(C.blue, '  RUN ')}  ${paint(C.bold, step.name)} ${paint(C.dim, '— ' + step.why)}`,
    );
    const r = await runStep(step);
    const status = r.skipped ? 'skipped' : r.ok ? 'pass' : 'fail';
    results.push({ step, status, ...r });
    console.log(
      status === 'skipped'
        ? `${paint(C.yellow, '  SKIP')}  ${step.name} ${paint(C.dim, '(could not run — see above)')}\n`
        : status === 'pass'
          ? `${paint(C.green, '  PASS')}  ${step.name} ${paint(C.dim, `(${r.ms}ms)`)}\n`
          : `${paint(C.red, '  FAIL')}  ${step.name} ${paint(C.dim, r.err ?? `exit ${r.code}`)}\n`,
    );
    if (status === 'fail') break; // later steps assume the earlier ones passed
  }

  console.log(paint(C.gray, bar));
  for (const r of results) {
    const tag =
      r.status === 'pass'
        ? paint(C.green, ' ✔ ')
        : r.status === 'fail'
          ? paint(C.red, ' ✘ ')
          : paint(C.yellow, ' – ');
    console.log(
      `${tag} ${r.step.name}${r.status === 'skipped' ? paint(C.dim, '  (skipped)') : ''}`,
    );
  }

  const failed = results.filter((r) => r.status === 'fail').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const passed = results.filter((r) => r.status === 'pass').length;
  const notRun = steps.length - results.length;
  console.log(paint(C.gray, bar));

  if (failed > 0) {
    console.log(
      paint(C.red + C.bold, `\nPHASE ${phase} GATE: FAILED`) +
        paint(C.dim, `  (${passed} passed, ${failed} failed, ${notRun} not reached)\n`),
    );
    process.exit(1);
  }
  // A phase whose evidence is not all automatable says so on the way out, every
  // time, rather than in a document the person running the gate is not reading.
  const printManual = () => {
    const { manual } = PHASES[phase];
    if (manual === undefined) return;
    console.log(paint(C.cyan + C.bold, '\n  STILL TO DO BY HAND'));
    for (const line of manual) console.log(paint(C.dim, '  ' + line));
  };

  if (skipped > 0) {
    // Incomplete on *any* platform. The earlier version only said so off Windows,
    // on the assumption that a skip could only ever be a Windows-only step being
    // held back — so a check that skipped itself *on* Windows printed PASSED.
    const names = results
      .filter((r) => r.status === 'skipped')
      .map((r) => r.step.name)
      .join(', ');
    console.log(
      paint(C.yellow + C.bold, `\nPHASE ${phase} GATE: PASSED, INCOMPLETE`) +
        paint(C.dim, `  (${passed} ran, ${skipped} did not: ${names})`),
    );
    printManual();
    console.log('');
    process.exit(0);
  }
  console.log(
    paint(C.green + C.bold, `\nPHASE ${phase} GATE: PASSED`) +
      paint(C.dim, `  (${passed} steps)`),
  );
  printManual();
  console.log('');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
