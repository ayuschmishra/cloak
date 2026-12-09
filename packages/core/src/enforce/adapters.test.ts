import { describe, expect, it, beforeEach } from 'vitest';
import { STUDY_POLICY, DEEP_WORK_POLICY, CUSTOM_POLICY } from '../policy/defaults.js';
import { NoopEnforcer, planFor, reliefPlanFor } from '../service/enforcer.js';
import { enforcementFor } from './windows.js';
import { BrowserGuard } from '../service/browser-guard.js';
import { FakeCommandRunner, FakeFileStore } from './ports.js';
import { EnforcementJournal } from './journal.js';
import { DnsEnforcer, parseAdapters, parseDnsServers, parseRegQuery } from './dns.js';
import { ProcessEnforcer, parseTasklist } from './process.js';
import { ExecutableResolver, firstPath, parseAppPath } from './resolve-exe.js';

const JOURNAL = 'C:\\ProgramData\\Cloak\\enforcement.journal';

/** A real machine's interface list, disconnected virtual adapters and all. */
const INTERFACES = `
Idx     Met         MTU          State                Name
---  ----------  ----------  ------------  ---------------------------
  1          75  4294967295  connected     Loopback Pseudo-Interface 1
 12          25        1500  connected     Wi-Fi
 18          35        1500  connected     Ethernet
 22          65        1500  disconnected  Bluetooth Network Connection
  9          25        1500  disconnected  Local Area Connection* 1
 14          25        1500  disconnected  Local Area Connection* 2
`;

let runner: FakeCommandRunner;
let files: FakeFileStore;
let journal: EnforcementJournal;

beforeEach(() => {
  runner = new FakeCommandRunner();
  files = new FakeFileStore();
  journal = new EnforcementJournal(files, JOURNAL, () => 0);
  runner.reply('show interfaces', { stdout: INTERFACES });
  runner.reply('show dnsservers', {
    stdout: 'Statically Configured DNS Servers: 10.0.0.1\n',
  });
});

const plan = (policy = STUDY_POLICY) => planFor(policy, 'sess-1');

describe('reading Windows output', () => {
  it('lists connected adapters only, skipping loopback and dormant virtuals', () => {
    // A real machine reports Bluetooth and one "Local Area Connection* n" per
    // WiFi-Direct virtual adapter. Pinning DNS on a disconnected adapter achieves
    // nothing and — because a failed pin fails the whole apply — would turn an
    // idle Bluetooth radio into a session that refuses to start.
    expect(parseAdapters(INTERFACES)).toEqual(['Wi-Fi', 'Ethernet']);
  });

  it('tells a static configuration from DHCP', () => {
    expect(parseDnsServers('Statically Configured DNS Servers: 10.0.0.1')).toEqual([
      '10.0.0.1',
    ]);
    expect(
      parseDnsServers('DNS servers configured through DHCP: 192.168.0.1'),
    ).toBeNull();
  });

  it('reads a registry value and its type', () => {
    const out =
      '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\...\r\n    DnsOverHttpsMode    REG_SZ    automatic\r\n';
    expect(parseRegQuery(out, 'DnsOverHttpsMode')).toEqual({
      type: 'REG_SZ',
      data: 'automatic',
    });
  });

  it('answers null for a value that is not there', () => {
    expect(
      parseRegQuery('ERROR: The system was unable to find', 'DnsOverHttpsMode'),
    ).toBeNull();
  });

  it('keeps process names that contain spaces intact', () => {
    // The reason for CSV rather than the default table: splitting a table on
    // whitespace turns "Microsoft Edge.exe" into two fields and a wrong decision.
    const csv =
      '"Microsoft Edge.exe","4812","Console","1","250,132 K"\r\n"chrome.exe","901","Console","1","80 K"';
    expect(parseTasklist(csv)).toEqual([
      { name: 'Microsoft Edge.exe', pid: 4812 },
      { name: 'chrome.exe', pid: 901 },
    ]);
  });

  it('ignores tasklist noise rather than inventing a process', () => {
    expect(parseTasklist('INFO: No tasks are running.')).toEqual([]);
    expect(parseTasklist('')).toEqual([]);
  });

  it('picks the first path out of where.exe output', () => {
    expect(firstPath('C:\\Windows\\notepad.exe\r\nC:\\Other\\notepad.exe')).toBe(
      'C:\\Windows\\notepad.exe',
    );
    expect(firstPath('INFO: Could not find files')).toBeNull();
  });
});

describe('resolving executables to paths', () => {
  const APP_PATH_HIT =
    '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe\r\n' +
    '    (Default)    REG_SZ    C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe\r\n';

  it('asks the App Paths registry first', async () => {
    // The key Windows itself uses to turn a name into a path. Every installer
    // that wants its application launchable by name writes there.
    runner.reply('App Paths', { stdout: APP_PATH_HIT });
    await expect(new ExecutableResolver(runner).resolve('msedge.exe')).resolves.toBe(
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    );
    expect(runner.matching('where.exe')).toHaveLength(0);
  });

  it('looks in all three registry views', async () => {
    // 64-bit installers write to the first, 32-bit ones — Edge among them — land
    // under WOW6432Node, and a per-user install (Chrome's default) is under HKCU.
    runner.reply('reg query', { code: 1 });
    await new ExecutableResolver(runner).resolve('chrome.exe');
    const queries = runner.matching('App Paths');
    expect(queries).toHaveLength(3);
    expect(queries.some((q) => q.includes('WOW6432Node'))).toBe(true);
    expect(queries.some((q) => q.startsWith('reg query HKCU'))).toBe(true);
  });

  it('falls back to PATH for something not registered', async () => {
    runner.reply('reg query', { code: 1 });
    runner.reply('where.exe', { stdout: 'C:\\Windows\\System32\\notepad.exe\n' });
    await expect(new ExecutableResolver(runner).resolve('notepad.exe')).resolves.toBe(
      'C:\\Windows\\System32\\notepad.exe',
    );
  });

  it('never scans the filesystem looking for it', async () => {
    // A recursive `dir /s /b` across Program Files was the original fallback. It
    // exceeded the command timeout, failed to find Edge, and would have spent
    // minutes of every session start finding nothing.
    runner.reply('reg query', { code: 1 });
    runner.reply('where.exe', { code: 1 });
    await new ExecutableResolver(runner).resolve('ghost.exe');
    expect(runner.matching('dir /s')).toHaveLength(0);
    expect(runner.matching('cmd.exe')).toHaveLength(0);
  });

  it('takes an absolute path as given, without looking it up', async () => {
    const resolver = new ExecutableResolver(runner);
    await expect(resolver.resolve('C:\\Tools\\thing.exe')).resolves.toBe(
      'C:\\Tools\\thing.exe',
    );
    expect(runner.calls).toHaveLength(0);
  });

  it('reports what it could not find rather than pretending', async () => {
    runner.reply('reg query', { code: 1 });
    runner.reply('where.exe', { code: 1 });
    const resolved = await new ExecutableResolver(runner).resolveAll(['ghost.exe']);
    expect(resolved.paths.size).toBe(0);
    expect(resolved.unresolved).toEqual(['ghost.exe']);
  });

  it('reports a name that appears in two lists only once', async () => {
    // An allowlist entry that is also in the browser catalogue was reported as
    // missing twice, because the dedupe only checked the resolved names.
    runner.reply('reg query', { code: 1 });
    runner.reply('where.exe', { code: 1 });
    const resolved = await new ExecutableResolver(runner).resolveAll([
      'chrome.exe',
      'chrome.exe',
      'CHROME.EXE',
    ]);
    expect(resolved.unresolved).toEqual(['chrome.exe']);
  });

  it('looks each name up once', async () => {
    runner.reply('App Paths', { stdout: APP_PATH_HIT });
    const resolver = new ExecutableResolver(runner);
    await resolver.resolve('msedge.exe');
    await resolver.resolve('MSEDGE.EXE');
    expect(runner.matching('App Paths')).toHaveLength(1);
  });

  it('reads a quoted path, and one containing spaces', () => {
    expect(
      parseAppPath('    (Default)    REG_SZ    "C:\\Program Files\\A B\\x.exe"'),
    ).toBe('C:\\Program Files\\A B\\x.exe');
    expect(parseAppPath('    (Padrão)    REG_SZ    C:\\Arquivos\\y.exe')).toBe(
      'C:\\Arquivos\\y.exe',
    );
  });

  it('answers null when the key holds nothing useful', () => {
    expect(parseAppPath('ERROR: The system was unable to find')).toBeNull();
    expect(parseAppPath('    (Default)    REG_SZ    ')).toBeNull();
  });
});

describe('the DNS lock', () => {
  const dns = (): DnsEnforcer => new DnsEnforcer({ runner, journal });

  it('pins every adapter and turns browser DoH off', async () => {
    await dns().apply(plan(DEEP_WORK_POLICY));
    expect(runner.matching('name=Wi-Fi source=static address=1.1.1.1')).toHaveLength(1);
    expect(runner.matching('name=Ethernet source=static address=1.1.1.1')).toHaveLength(
      1,
    );
    // `reg add`, not just the key: every key is read before it is written, so a
    // looser match counts the query too and would pass with no write at all.
    expect(
      runner.matching('reg add HKLM\\SOFTWARE\\Policies\\Google\\Chrome'),
    ).toHaveLength(1);
    expect(
      runner.matching('reg add HKLM\\SOFTWARE\\Policies\\Mozilla\\Firefox'),
    ).toHaveLength(1);
  });

  it('does nothing at a level without the DNS lock', async () => {
    const light = { ...CUSTOM_POLICY, lockdown: 'light' as const };
    await dns().apply(plan(light));
    expect(runner.matching('set dnsservers')).toHaveLength(0);
    expect(runner.matching('reg add')).toHaveLength(0);
  });

  it('records what each adapter had before changing it', async () => {
    await dns().apply(plan(DEEP_WORK_POLICY));
    const record = journal.outstandingFor('dns');
    expect(record?.data['priorDns']).toEqual([
      { adapter: 'Wi-Fi', servers: ['10.0.0.1'] },
      { adapter: 'Ethernet', servers: ['10.0.0.1'] },
    ]);
  });

  it('keeps the pre-session servers when the session re-applies mid-way', async () => {
    // A re-apply used to read back the pinned resolver as "before", so the
    // restore left every adapter pinned to it.
    const e = dns();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.reply('show dnsservers', {
      stdout: 'Statically Configured DNS Servers: 1.1.1.1\n',
    });
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(journal.outstandingFor('dns')?.data['priorDns']).toEqual([
      { adapter: 'Wi-Fi', servers: ['10.0.0.1'] },
      { adapter: 'Ethernet', servers: ['10.0.0.1'] },
    ]);
    runner.clear();
    await e.restore();
    expect(runner.matching('name=Wi-Fi source=static address=10.0.0.1')).toHaveLength(1);
  });

  it('puts a static configuration back exactly as it was', async () => {
    const e = dns();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();
    await e.restore();
    expect(runner.matching('name=Wi-Fi source=static address=10.0.0.1')).toHaveLength(1);
  });

  it('puts an adapter that was on DHCP back on DHCP', async () => {
    // Restoring a DHCP adapter to a static address would leave the machine on a
    // resolver its network never gave it — working today, broken on another Wi-Fi.
    runner.reply('show dnsservers', {
      stdout: 'DNS servers configured through DHCP: 192.168.0.1',
    });
    const e = dns();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();
    await e.restore();
    expect(runner.matching('name=Wi-Fi source=dhcp')).toHaveLength(1);
    expect(runner.matching('source=static')).toHaveLength(0);
  });

  it('deletes a policy value that did not exist before, rather than setting one', async () => {
    // The difference between restoring a machine and leaving a key behind that
    // quietly disables a browser feature long after Cloak is gone.
    runner.reply('reg query', { code: 1 });
    const e = dns();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();
    await e.restore();
    expect(runner.matching('reg delete').length).toBeGreaterThan(0);
    expect(runner.matching('reg add')).toHaveLength(0);
  });

  it('puts back a policy value the user or their employer had already set', async () => {
    runner.reply('reg query', {
      stdout: '    DnsOverHttpsMode    REG_SZ    automatic\r\n',
    });
    const e = dns();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();
    await e.restore();
    expect(runner.matching('reg add').some((l) => l.includes('automatic'))).toBe(true);
    // Firefox's key holds a differently-named value, so the scripted reply does
    // not apply to it and it is correctly deleted rather than restored. Asserting
    // zero deletions here would be asserting the fake, not the behaviour.
    expect(runner.matching('reg delete').every((l) => l.includes('Firefox'))).toBe(true);
  });

  it('has nothing to undo when it never applied', async () => {
    await dns().restore();
    expect(runner.calls).toHaveLength(0);
  });

  it('notices the pin being removed', async () => {
    const e = dns();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.reply('show dnsservers', {
      stdout: 'DNS servers configured through DHCP: 8.8.8.8',
    });
    const health = await e.verify(plan(DEEP_WORK_POLICY));
    expect(health.healthy).toBe(false);
    expect(health.detail).toMatch(/no longer pinned/i);
  });

  describe('a relief transition mid-session (parity plan phase 12)', () => {
    it('unpins DNS and restores the DoH registry values when a later apply turns the lock off', async () => {
      const e = dns();
      await e.apply(plan(DEEP_WORK_POLICY));
      runner.clear();

      await e.apply(reliefPlanFor(plan(DEEP_WORK_POLICY)));

      expect(runner.matching('name=Wi-Fi source=static address=10.0.0.1')).toHaveLength(
        1,
      );
      expect(runner.matching('reg add').some((l) => l.includes('automatic'))).toBe(false);
      expect(runner.matching('reg delete').length).toBeGreaterThan(0);
    });

    it('re-pins cleanly once the break ends and the lock comes back on', async () => {
      const e = dns();
      await e.apply(plan(DEEP_WORK_POLICY));
      await e.apply(reliefPlanFor(plan(DEEP_WORK_POLICY)));
      runner.clear();

      await e.apply(plan(DEEP_WORK_POLICY));
      expect(runner.matching('name=Wi-Fi source=static address=1.1.1.1')).toHaveLength(1);
    });
  });
});

describe('the process sweeper', () => {
  /**
   * A level that terminates applications, with a VPN client explicitly allowed.
   *
   * CUSTOM_POLICY is Light, which does not terminate anything — sweeping under it
   * proves nothing. Allowing wireguard.exe is what makes the Maximum test
   * meaningful: it shows VPN resistance overriding the user's own allow, rather
   * than the client simply falling outside an allowlist.
   */
  const TERMINATING = {
    ...STUDY_POLICY,
    apps: {
      ...STUDY_POLICY.apps,
      allow: ['code.exe', 'wireguard.exe'],
      deny: ['discord.exe'],
    },
  };
  const MAXIMUM = { ...TERMINATING, lockdown: 'maximum' as const };

  const RUNNING = [
    '"explorer.exe","1200","Console","1","50 K"',
    '"lsass.exe","800","Services","0","20 K"',
    '"discord.exe","4210","Console","1","300 K"',
    '"code.exe","5000","Console","1","400 K"',
    '"wireguard.exe","6100","Console","1","10 K"',
  ].join('\r\n');

  function sweeper(
    onBlocked?: (p: { name: string; pid: number }) => void,
  ): ProcessEnforcer {
    runner.reply('tasklist', { stdout: RUNNING });
    return new ProcessEnforcer({
      runner,
      graceMs: 5_000,
      ...(onBlocked ? { onBlocked } : {}),
    });
  }

  it('asks a blocked application to close before forcing it', async () => {
    const e = sweeper();
    await e.apply(plan(TERMINATING));
    await e.sweep(0);
    // Without /F: the window gets a close request and an editor can prompt about
    // unsaved work. Losing an afternoon's writing to a focus app would be a
    // bitter way to learn it was running.
    expect(runner.matching('taskkill /PID 4210')).toEqual(['taskkill /PID 4210']);
  });

  it('does not close a policy-blocked app when the action is minimise', async () => {
    // The WindowGuard minimises it instead (window-guard.test.ts). The sweeper
    // leaves it running — nothing unsaved is lost.
    const e = sweeper();
    await e.apply(
      plan({ ...TERMINATING, apps: { ...TERMINATING.apps, blockAction: 'minimize' } }),
    );
    await e.sweep(0);
    expect(runner.matching('taskkill /PID 4210')).toHaveLength(0);
  });

  it('still force-closes a VPN client even when the app action is minimise', async () => {
    // The kill lists are anti-tamper, not distraction-blocking: minimise is a
    // choice about blocked *apps*, and a VPN client is closed regardless.
    const e = sweeper();
    await e.apply({
      ...plan({ ...MAXIMUM, apps: { ...MAXIMUM.apps, blockAction: 'minimize' } }),
    });
    await e.sweep(0);
    expect(runner.matching('taskkill /PID 6100')).toHaveLength(1);
  });

  it('forces it only after the grace period', async () => {
    const e = sweeper();
    await e.apply(plan(TERMINATING));
    await e.sweep(0);
    runner.clear();

    await e.sweep(2_000);
    // Not just '/F' — `tasklist /FO CSV /NH` contains that too.
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(0);

    await e.sweep(6_000);
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(1);
  });

  it('never touches a protected process, whatever the policy says', async () => {
    // A user who types explorer.exe into their block list gets it ignored. The
    // check sits immediately before the kill, not at policy-compile time, because
    // this decision is made hundreds of times a session against names that
    // arrived from a running machine.
    const policy = {
      ...TERMINATING,
      apps: { ...TERMINATING.apps, deny: ['explorer.exe', 'lsass.exe'] },
    };
    const e = sweeper();
    await e.apply(plan(policy));
    await e.sweep(0);
    expect(runner.matching('taskkill /PID 1200')).toHaveLength(0);
    expect(runner.matching('taskkill /PID 800')).toHaveLength(0);
  });

  it('closes an allowed VPN client at maximum, where the firewall cannot match it', async () => {
    // Maximum overrides the user's own allow. That is what the level means, and
    // it is the layer that can do it: `program=` in a firewall rule takes a path,
    // so a rule naming wireguard.exe matches nothing wherever it was installed.
    const e = sweeper();
    await e.apply(plan(MAXIMUM));
    await e.sweep(0);
    expect(runner.matching('taskkill /PID 6100')).toHaveLength(1);
  });

  it('leaves an allowed VPN client alone below maximum', async () => {
    const e = sweeper();
    await e.apply(plan(TERMINATING));
    await e.sweep(0);
    expect(runner.matching('taskkill /PID 6100')).toHaveLength(0);
  });

  it('does nothing at a level that does not terminate applications', async () => {
    const light = { ...CUSTOM_POLICY, lockdown: 'light' as const };
    const e = sweeper();
    await e.apply(plan(light));
    await expect(e.sweep(0)).resolves.toEqual([]);
    expect(runner.matching('taskkill')).toHaveLength(0);
  });

  it('reports what it acted on, so the session can record it', async () => {
    const seen: string[] = [];
    const e = sweeper((p) => seen.push(p.name));
    await e.apply(plan(TERMINATING));
    const acted = await e.sweep(0);
    expect(acted.map((p) => p.name)).toContain('discord.exe');
    expect(seen).toContain('discord.exe');
  });

  it('forgets a pid once its process is gone', async () => {
    // Windows reuses pids. A stale entry would send the next process to inherit
    // that number straight to a forced kill with no warning.
    const e = sweeper();
    await e.apply(plan(TERMINATING));
    await e.sweep(0);

    runner.reply('tasklist', { stdout: '"explorer.exe","1200","Console","1","50 K"' });
    await e.sweep(1_000);

    runner.reply('tasklist', { stdout: RUNNING });
    runner.clear();
    await e.sweep(20_000);
    // Asked again, not forced: as far as the sweeper is concerned this is a new
    // process that happens to have an old number.
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(0);
    expect(runner.matching('taskkill /PID 4210')).toHaveLength(1);
  });

  it('stops sweeping once restored', async () => {
    const e = sweeper();
    await e.apply(plan(TERMINATING));
    await e.restore();
    await expect(e.sweep(0)).resolves.toEqual([]);
  });

  describe('a relief transition mid-session (parity plan phase 12)', () => {
    // A relieving break turns `appTermination` off while keeping
    // `blockInstaller`/`blockUninstaller`/`blockAccountSettings` on — the
    // first plan ever to split these, since every lockdown level ships them
    // in lockstep. `apply()` used to gate the whole sweeper on
    // `appTermination` alone, which would have also stopped closing the
    // Cloak uninstaller for the length of any relieved break.
    const RUNNING_WITH_UNINSTALLER = [
      ...RUNNING.split('\r\n'),
      '"cloak-uninstall.exe","7000","Console","1","50 K"',
    ].join('\r\n');

    it('still closes the Cloak uninstaller while application termination is relieved', async () => {
      const e = sweeper();
      await e.apply(plan(MAXIMUM));
      const relieved = reliefPlanFor(plan(MAXIMUM));
      expect(relieved.capabilities.appTermination).toBe(false);
      expect(relieved.capabilities.blockUninstaller).toBe(true);
      await e.apply(relieved);

      runner.reply('tasklist', { stdout: RUNNING_WITH_UNINSTALLER });
      await e.sweep(0);
      expect(runner.matching('taskkill /PID 7000')).toHaveLength(1);
      // Ordinary app-policy termination, meanwhile, does not run.
      expect(runner.matching('taskkill /PID 4210')).toHaveLength(0);
    });

    it('does not terminate an app-policy violation while relieved, even though the sweeper is still active', async () => {
      const e = sweeper();
      await e.apply(plan(TERMINATING));
      await e.apply(reliefPlanFor(plan(TERMINATING)));
      await e.sweep(0);
      expect(runner.matching('taskkill /PID 4210')).toHaveLength(0);
    });
  });
});

describe('what the shipped service enforces with', () => {
  /**
   * The bug this guards is the one that made every other test in this file
   * meaningless: `cloak-core` built its `Daemon` without an enforcer, so the
   * `NoopEnforcer` default was used and the shipped service blocked nothing.
   * Every enforcement test constructed `createWindowsEnforcement` itself, so
   * every one of them passed against a product that never called it.
   */
  it('is a real Windows enforcement stack on Windows', () => {
    const enforcement = enforcementFor({
      platform: 'win32',
      dataDir: '/data',
      runner: new FakeCommandRunner(),
      files: new FakeFileStore(),
    });
    expect(enforcement).not.toBeNull();
    expect(enforcement?.enforcer).not.toBeInstanceOf(NoopEnforcer);
    // All four adapters, not a subset: a stack missing the firewall would still
    // look like enforcement from the outside.
    expect(enforcement?.hosts.name).toBe('hosts');
    expect(enforcement?.firewall.name).toBe('firewall');
    expect(enforcement?.dns.name).toBe('dns');
    expect(enforcement?.processes.name).toBe('process');
    // B41: the service once shipped without a browser guard, so allowlist
    // blocks never closed a browser whose extension had gone quiet.
    expect(enforcement?.browserGuard).toBeInstanceOf(BrowserGuard);
  });

  it('is nothing at all on a platform Cloak cannot enforce on', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      expect(enforcementFor({ platform, dataDir: '/data' })).toBeNull();
    }
  });

  it('journals into the data directory it was given', () => {
    const files = new FakeFileStore();
    const enforcement = enforcementFor({
      platform: 'win32',
      dataDir: 'C:\\ProgramData\\Cloak',
      runner: new FakeCommandRunner(),
      files,
    });
    // Asserted by shape, not as a literal: `path.join` uses the separator of
    // whatever platform the tests run on, and these run on Linux. What matters
    // is that the journal lands directly in the data directory under that name,
    // because RECOVERY.md tells the user to look there.
    expect(enforcement?.journal.path).toMatch(
      /^C:\\ProgramData\\Cloak[\\/]enforcement\.journal$/,
    );
  });
});
