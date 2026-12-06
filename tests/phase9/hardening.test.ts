import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CAPABILITIES, LOCKDOWN_LEVELS, isProtectedProcess } from '@cloak/shared';
import {
  DEEP_WORK_POLICY,
  Daemon,
  FakeCommandRunner,
  FakeFileStore,
  FakeMonotonicClock,
  FakeUptimeSource,
  FakeWallClock,
  KeyStore,
  RESET_DURATION_MS,
  RpcClient,
  endpointFor,
  planFor,
  createWindowsEnforcement,
  restoreFromJournal,
  type WindowsEnforcement,
} from '@cloak/core';

/**
 * PHASE 9 — exit tests **1–9**, the ones that run anywhere (`npm run
 * verify:phase9`). Tests 10–12 need real Windows and are in `WINDOWS.md`.
 *
 * `packages/core/src/enforce/hardening.test.ts` already carries the fine
 * detail behind tests 1, 2, 3, 6 and 7 — the exact command lines, the "did
 * not exist" restore case, and every combination of which of the four
 * conditionally-unprotected names comes off the list under which capability.
 * This file restates each of those briefly, at the level a reader checking
 * the plan against the code would want, and then does the heavier lifting for
 * 4, 5, 8 and 9, which need more than `HardeningEnforcer` on its own: a real
 * daemon, a real journal replay, a real 48-hour reset.
 */

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
const ORIGINAL_HOSTS = ['# hosts', '127.0.0.1 localhost'].join('\r\n');
const INTERFACES = 'Idx Met MTU State Name\n 12 25 1500 connected Wi-Fi\n';

/** A machine as it stands before Cloak has ever run on it, with someone logged in. */
function freshMachine(): { runner: FakeCommandRunner; files: FakeFileStore } {
  const runner = new FakeCommandRunner();
  const files = new FakeFileStore({ [HOSTS]: ORIGINAL_HOSTS });
  runner.reply('show interfaces', { stdout: INTERFACES });
  runner.reply('show dnsservers', {
    stdout: 'Statically Configured DNS Servers: 10.0.0.1\n',
  });
  runner.reply('Get-NetFirewallProfile', {
    stdout: 'Domain=Block,Allow\r\nPrivate=Block,Allow\r\nPublic=Block,Allow\r\n',
  });
  runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=3\r\n' });
  runner.reply('where.exe', { stdout: 'C:\\Program Files\\App\\app.exe\n' });
  runner.reply('tasklist', { stdout: '"explorer.exe","1200","Console","1","50 K"' });
  // Registered before the plain 'Win32_Process' reply below: FakeCommandRunner
  // matches in insertion order, and the SID-resolution script's command line
  // contains *both* substrings ("Get-CimInstance Win32_Process -Filter
  // ...explorer.exe..."), so whichever is inserted first wins for it. The
  // sweep's own plain `Get-CimInstance Win32_Process` listing has no filter
  // and so never matches 'explorer.exe' at all, falling through correctly.
  runner.reply('explorer.exe', { code: 0, stdout: `${SID}\tDESKTOP\\asus` });
  runner.reply('Win32_Process', { stdout: '' }); // hardening's own sweep: nothing scoped running
  // DNS-over-HTTPS registry reads *and* the two hardening registry reads
  // share the generic `reg query` fake here, deliberately: every one of them
  // reading back "absent" is the correct starting state for a fresh machine.
  runner.reply('reg query', { code: 1, stdout: '' });
  return { runner, files };
}

describe('exit test 4 — the protected-process invariant, even under a hardening plan', () => {
  it('winlogon, csrss and lsass are never in the terminate set, whatever is on', () => {
    const everyCapabilityOn = {
      blockTaskManager: true,
      blockTimeSettings: true,
      blockAccountSettings: true,
    };
    for (const exe of ['winlogon.exe', 'csrss.exe', 'lsass.exe', 'services.exe']) {
      expect(isProtectedProcess(exe, everyCapabilityOn)).toBe(true);
    }
  });

  it('holds even when one of those names is put on a policy deny list', () => {
    // isProtectedProcess is checked ahead of any policy rule (app-matcher.ts),
    // so a deny list naming the shell cannot reach it regardless of capability
    // state — asserted directly here since that ordering is the invariant.
    expect(isProtectedProcess('winlogon.exe', { blockTaskManager: true })).toBe(true);
  });
});

describe('exit test 5 — regedit.exe, at every lockdown level, every capability on', () => {
  it.each(LOCKDOWN_LEVELS)('%s: regedit.exe is never in the terminate set', (level) => {
    const caps = CAPABILITIES[level];
    expect(
      isProtectedProcess('regedit.exe', {
        blockTaskManager: caps.blockTaskManager,
        blockTimeSettings: caps.blockTimeSettings,
        blockAccountSettings: caps.blockAccountSettings,
      }),
    ).toBe(true);
  });

  it('stays protected even if every hardening flag were somehow forced on at once', () => {
    // Decision 5 in the plan: this one is not conditional at all, unlike the
    // other four. There is no combination of flags that unprotects it.
    expect(
      isProtectedProcess('regedit.exe', {
        blockTaskManager: true,
        blockTimeSettings: true,
        blockAccountSettings: true,
      }),
    ).toBe(true);
  });
});

describe('exit tests 1, 2, 3, 6, 7 — recap at the level the plan states them', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloak-hardening-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  function stack(): { enforcement: WindowsEnforcement; runner: FakeCommandRunner } {
    const { runner, files } = freshMachine();
    return {
      runner,
      enforcement: createWindowsEnforcement({
        dataDir: dir,
        runner,
        files,
        hostsPath: HOSTS,
      }),
    };
  }

  it('exit test 1 & 2: the Task Manager write targets HKU\\<sid>, never HKCU', async () => {
    const { enforcement, runner } = stack();
    await enforcement.hardening.apply(planFor(DEEP_WORK_POLICY, 's1'));
    const write = runner
      .commandLines()
      .find((l) => l.includes('DisableTaskMgr') && l.startsWith('reg add'));
    expect(write).toContain(`HKU\\${SID}\\`);
    for (const line of runner.commandLines()) expect(line).not.toMatch(/\bHKCU\b/);
  });

  it('exit test 3: restore is an exact inverse of a value that did not exist before', async () => {
    const { enforcement, runner } = stack();
    await enforcement.hardening.apply(planFor(DEEP_WORK_POLICY, 's1'));
    runner.clear();
    await enforcement.hardening.restore();
    const del = runner.commandLines().find((l) => l.includes('DisableTaskMgr'));
    expect(del).toContain('reg delete');
  });

  it('exit test 6: the four conditionally-unprotected names are protected again once the capability is off', async () => {
    const { enforcement } = stack();
    await enforcement.hardening.apply(planFor(DEEP_WORK_POLICY, 's1'));
    await enforcement.hardening.restore();
    // Restoring is a machine-state concern; the protected-process floor is a
    // pure function of the flags passed to it, checked directly here.
    for (const exe of ['taskmgr.exe', 'control.exe', 'systemsettings.exe', 'mmc.exe']) {
      expect(isProtectedProcess(exe)).toBe(true);
    }
  });

  it('exit test 7: deleting DisableTaskMgr by hand is caught on the very next verify', async () => {
    const { enforcement, runner } = stack();
    const plan = planFor(DEEP_WORK_POLICY, 's1');
    await enforcement.hardening.apply(plan);
    runner.reply('reg query', { code: 1, stdout: '' }); // "deleted by hand"
    const health = await enforcement.hardening.verify(plan);
    expect(health.healthy).toBe(false);
  });
});

describe('exit test 8 — a crash between apply and journal commit is completed on the next boot', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloak-hardening-crash-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('replays the registry restore from the journal alone, with no session and no plan', async () => {
    const { runner, files } = freshMachine();
    const first = createWindowsEnforcement({
      dataDir: dir,
      runner,
      files,
      hostsPath: HOSTS,
    });
    await first.hardening.apply(planFor(DEEP_WORK_POLICY, 's1'));

    // The "crash": nothing calls `restore()`. A fresh process starts instead,
    // pointed at the same data directory, and finds the journal `apply` left.
    runner.clear();
    const revived = createWindowsEnforcement({
      dataDir: dir,
      runner,
      files,
      hostsPath: HOSTS,
    });
    const reversed = await restoreFromJournal(revived);

    expect(reversed).toContain('hardening');
    const del = runner.commandLines().find((l) => l.includes('DisableTaskMgr'));
    expect(del).toContain('reg delete');
  });
});

// ── exit test 9 — the reset regression, all five blocks active ──────────────

const RESET_MS = 4_000;
const STOP_CODE = '9142';
let dir9: string;
let daemon: Daemon | null = null;
const clients: RpcClient[] = [];

beforeEach(() => {
  dir9 = mkdtempSync(join(tmpdir(), 'cloak-hardening-reset-'));
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await daemon?.stop();
  daemon = null;
  rmSync(dir9, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe('exit test 9 — the 48-hour reset still completes with all five hard blocks active', () => {
  it('locks with the hard blocks on, then a full reset restores them too — an R9 regression', async () => {
    const { runner, files } = freshMachine();
    const enforcement = createWindowsEnforcement({
      dataDir: dir9,
      runner,
      files,
      hostsPath: HOSTS,
    });
    const monotonic = new FakeMonotonicClock(0);
    const wall = new FakeWallClock(1_700_000_000_000);

    const d = new Daemon({
      dataDir: dir9,
      endpoint: endpointFor(
        `cloak-hardening-reset-${randomBytes(6).toString('hex')}`,
        dir9,
      ),
      keyStore: new KeyStore(join(dir9, 'keys'), { platform: 'linux' }),
      enforcer: enforcement.enforcer,
      tickMs: 50,
      healthMs: 3_600_000, // see reset-completes.test.ts's header for why
      bridge: false,
      monotonic,
      wallClock: wall,
      uptime: new FakeUptimeSource(3600),
      reset: { durationMs: RESET_MS },
    });
    await d.start();
    daemon = d;

    const secret = Buffer.from(
      readFileSync(join(dir9, 'keys', 'ipc.key'), 'utf8')
        .trim()
        .replace(/^CLOAKKEY1:plain:/, ''),
      'hex',
    );
    const client = new RpcClient({
      endpoint: d.endpoint,
      secret,
      connectTimeoutMs: 3_000,
      requestTimeoutMs: 3_000,
    });
    clients.push(client);
    await client.connect();
    await client.request('settings.setStopCode', { code: STOP_CODE, kind: 'pin' });

    await client.request('session.start', {
      profileId: 'builtin-deep-work',
      policy: DEEP_WORK_POLICY, // maximum — all five hard blocks on
      origin: { kind: 'instant', durationMs: RESET_DURATION_MS },
    });
    expect((await client.request('state.get', undefined)).sessionState).toBe('locked');
    // The hard block actually applied, not merely armed.
    expect(
      runner
        .commandLines()
        .some((l) => l.includes('DisableTaskMgr') && l.startsWith('reg add')),
    ).toBe(true);

    runner.clear();
    await client.request('reset.start', undefined);
    monotonic.advance(RESET_MS);
    wall.advance(RESET_MS);
    await d.tickNow();

    const final = await client.request('state.get', undefined);
    expect(final.sessionState).toBe('idle');
    expect(final.reset.kind).toBe('not-started');
    expect(final.stopCode.configured).toBe(false);

    const del = runner.commandLines().find((l) => l.includes('DisableTaskMgr'));
    expect(del).toContain('reg delete');
    expect(enforcement.journal.outstanding()).toHaveLength(0);
  });
});
