import { describe, expect, it, beforeEach } from 'vitest';
import { FakeCommandRunner, FakeFileStore } from '../enforce/ports.js';
import { EnforcementJournal } from '../enforce/journal.js';
import { renderBlock, extractCloakBlock } from '../enforce/hosts.js';
import { formatReport, recover, type RecoveryReport } from './recover.js';

const DATA = '/data';
const HOSTS = '/etc/hosts';
const JOURNAL = '/data/enforcement.journal';

const ORIGINAL = ['127.0.0.1 localhost', '::1 localhost', ''].join('\n');

let files: FakeFileStore;
let runner: FakeCommandRunner;

beforeEach(() => {
  files = new FakeFileStore();
  runner = new FakeCommandRunner();
  files.write(HOSTS, ORIGINAL);
});

/** A hosts file with a real Cloak block in it, rendered by the real renderer. */
function withCloakBlock(): void {
  // And a firewall that reports Cloak's rules, since the tool asks before acting.
  runner.reply('Get-NetFirewallRule', { stdout: '7|Block,Block,Block' });
  const block = renderBlock('sess-1', ['reddit.com', 'twitter.com'], '18:30');
  files.write(HOSTS, `${ORIGINAL}${block}\n`);
}

const run = (
  over: Partial<Parameters<typeof recover>[0]> = {},
): Promise<RecoveryReport> =>
  recover({ files, runner, dataDir: DATA, hostsPath: HOSTS, windows: true, ...over });

const stepFor = (report: RecoveryReport, name: string) =>
  report.steps.find((s) => s.name === name);

describe('a machine with nothing on it', () => {
  it('reports clean and changes nothing', async () => {
    const report = await run();
    expect(report.clean).toBe(true);
    expect(stepFor(report, 'hosts file')?.status).toBe('clean');
    expect(files.read(HOSTS)).toBe(ORIGINAL);
  });
});

describe('with the journal intact', () => {
  beforeEach(() => {
    withCloakBlock();
    const journal = new EnforcementJournal(files, JOURNAL, () => 1_700_000_000_000);
    journal.begin({ adapter: 'hosts', sessionId: 'sess-1', data: { path: HOSTS } });
    journal.begin({ adapter: 'firewall', sessionId: 'sess-1', data: {} });
  });

  it('finds it, and says so', async () => {
    expect((await run()).journalFound).toBe(true);
  });

  it('removes the hosts block and leaves the rest byte-identical', async () => {
    const report = await run();
    expect(stepFor(report, 'hosts file')?.status).toBe('repaired');
    expect(files.read(HOSTS)).toBe(ORIGINAL);
  });

  it('puts private browsing back from the journal before clearing it (B42)', async () => {
    new EnforcementJournal(files, JOURNAL, () => 1).begin({
      adapter: 'incognito',
      sessionId: 'sess-1',
      data: {
        priorRegistry: [
          {
            key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge',
            value: 'InPrivateModeAvailability',
            data: null,
            type: null,
          },
        ],
      },
    });
    const report = await run();
    expect(stepFor(report, 'private browsing')?.status).toBe('repaired');
    expect(runner.matching('reg delete')).toEqual([
      'reg delete HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge /v InPrivateModeAvailability /f',
    ]);
  });

  it('unblocks Task Manager from the journal', async () => {
    const key =
      'HKU\\S-1-5-21-1-2-3-1001\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
    new EnforcementJournal(files, JOURNAL, () => 1).begin({
      adapter: 'hardening',
      sessionId: 'sess-1',
      data: {
        sid: 'S-1-5-21-1-2-3-1001',
        priorTaskMgr: { key, value: 'DisableTaskMgr', data: null, type: null },
        priorSettingsVisibility: null,
        priorPrivilege: null,
      },
    });
    const report = await run();
    expect(stepFor(report, 'Task Manager and Settings pages')?.status).toBe('repaired');
    expect(runner.matching('reg delete')).toEqual([`reg delete ${key} /v DisableTaskMgr /f`]);
  });

  it('reports private browsing as clean when the journal records no change', async () => {
    expect(stepFor(await run(), 'private browsing')?.status).toBe('clean');
  });

  it('reports DNS as clean when the journal records no DNS change', async () => {
    expect(stepFor(await run(), 'DNS settings')?.status).toBe('clean');
  });

  it('points at the journal values when a DNS change is outstanding', async () => {
    new EnforcementJournal(files, JOURNAL, () => 1).begin({
      adapter: 'dns',
      sessionId: 'sess-1',
      data: { 'Wi-Fi': ['1.1.1.1'] },
    });
    const step = stepFor(await run(), 'DNS settings');
    expect(step?.status).toBe('needs-attention');
    expect(step?.manual).toMatch(/DNS settings/);
  });

  it('clears the journal once the machine is verified clean', async () => {
    await run();
    expect(files.read(JOURNAL)?.trim()).toBe('');
  });
});

describe('a deliberately corrupted install', () => {
  /**
   * The case the tool exists for.
   *
   * The journal is the precise record, and it is exactly what a corrupted or
   * half-deleted install is missing. Everything below runs with no usable
   * journal at all, because a recovery tool that needs Cloak's own data intact
   * is not a recovery tool.
   */
  beforeEach(withCloakBlock);

  it('repairs the hosts file with no journal at all', async () => {
    const report = await run();
    expect(report.journalFound).toBe(false);
    expect(stepFor(report, 'hosts file')?.status).toBe('repaired');
    expect(files.read(HOSTS)).toBe(ORIGINAL);
  });

  it('repairs it when the journal is present but empty', async () => {
    files.write(JOURNAL, '');
    expect((await run()).journalFound).toBe(false);
    expect(extractCloakBlock(files.read(HOSTS) ?? '')).toBeNull();
  });

  it('repairs it when every journal line is corrupt', async () => {
    files.write(JOURNAL, 'not json\n{"half-written\n\u0000\u0000\n');
    const report = await run();
    expect(stepFor(report, 'hosts file')?.status).toBe('repaired');
    expect(extractCloakBlock(files.read(HOSTS) ?? '')).toBeNull();
  });

  it('still removes the firewall group, which needs no journal either', async () => {
    const report = await run();
    expect(stepFor(report, 'firewall rules')?.status).toBe('repaired');
    const script = runner.calls.map((c) => c.args.join(' ')).join('\n');
    expect(script).toMatch(/Remove-NetFirewallRule -Group 'Cloak'/);
    // Putting the rules back is not enough on its own: a machine left with a
    // Block default and no allow rules is a machine with no internet.
    expect(script).toMatch(/-DefaultOutboundAction Allow/);
  });

  it('refuses to guess at DNS, and says why', async () => {
    const step = stepFor(await run(), 'DNS settings');
    expect(step?.status).toBe('needs-attention');
    expect(step?.detail).toMatch(/cannot tell/i);
    // "Set it to automatic" would be wrong for anyone behind a corporate
    // resolver or a VPN, and wrong silently.
    expect(step?.status).not.toBe('repaired');
  });

  it('is not called clean while DNS is unknown', async () => {
    expect((await run()).clean).toBe(false);
  });

  it('does not clear a journal it could not fully act on', async () => {
    files.write(JOURNAL, 'not json\n');
    await run();
    expect(files.read(JOURNAL)).toBe('not json\n');
  });
});

describe('when it cannot do the work', () => {
  beforeEach(withCloakBlock);

  it('reports the hosts failure and prints the manual steps', async () => {
    files.readOnly.add(HOSTS);
    const step = stepFor(await run(), 'hosts file');
    expect(step?.status).toBe('failed');
    expect(step?.detail).toMatch(/run this as administrator/);
    expect(step?.manual).toMatch(/CLOAK SESSION/);
  });

  it('reports a firewall failure without giving up on the rest', async () => {
    runner.setDefault({ code: 1, stderr: 'Access is denied.' });
    const report = await run();
    expect(stepFor(report, 'firewall rules')?.status).toBe('failed');
    expect(stepFor(report, 'firewall rules')?.manual).toMatch(/Remove-NetFirewallRule/);
    // The hosts file was still repaired. One adapter refusing must not strand
    // the others — that is the same rule restoreFromJournal follows.
    expect(stepFor(report, 'hosts file')?.status).toBe('repaired');
  });

  it('exits unclean when anything failed', async () => {
    files.readOnly.add(HOSTS);
    expect((await run()).clean).toBe(false);
  });
});

describe('a dry run', () => {
  beforeEach(withCloakBlock);

  it('changes nothing at all', async () => {
    const before = files.read(HOSTS);
    await run({ dryRun: true });
    expect(files.read(HOSTS)).toBe(before);
    // It still asks the firewall what is there — reading is not changing, and
    // a dry run that cannot report the rule count is not worth running.
    const scripts = runner.calls.map((c) => c.args.join(' '));
    expect(scripts.every((x) => x.includes('Get-NetFirewallRule'))).toBe(true);
    expect(scripts.some((x) => x.includes('Remove-NetFirewallRule'))).toBe(false);
    expect(scripts.some((x) => x.includes('Set-NetFirewallProfile'))).toBe(false);
  });

  it('says what it would do', async () => {
    const report = await run({ dryRun: true });
    expect(stepFor(report, 'hosts file')?.detail).toMatch(/would be removed/);
    expect(stepFor(report, 'firewall rules')?.detail).toMatch(/would remove/);
  });
});

describe('off Windows', () => {
  it('does not pretend to touch a firewall that was never written', async () => {
    const step = stepFor(await run({ windows: false }), 'firewall rules');
    expect(step?.status).toBe('clean');
    expect(runner.calls).toHaveLength(0);
  });
});

describe('the printed report', () => {
  it('explains itself when there is no journal', async () => {
    withCloakBlock();
    const text = formatReport(await run());
    expect(text).toMatch(/No enforcement journal was found/);
    expect(text).toMatch(/hosts file/);
    expect(text).toMatch(/Some things could not be put back/);
  });

  it('says so plainly when the machine is clean', async () => {
    const text = formatReport(await run());
    expect(text).toMatch(/Nothing known to be left on this machine/);
  });

  it('prints the by-hand steps for anything that failed', async () => {
    withCloakBlock();
    files.readOnly.add(HOSTS);
    expect(formatReport(await run())).toMatch(/by hand: Open C:/);
  });
});
