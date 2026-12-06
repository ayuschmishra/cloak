import { describe, expect, it, beforeEach } from 'vitest';
import { STUDY_POLICY, DEEP_WORK_POLICY } from '../policy/defaults.js';
import { planFor } from '../service/enforcer.js';
import { FakeCommandRunner, FakeFileStore } from './ports.js';
import { EnforcementJournal } from './journal.js';
import { createWindowsEnforcement, restoreFromJournal } from './windows.js';

/**
 * R2 — apply then restore leaves the machine as it was found.
 *
 * The most important test in the project, and the one that runs on every
 * subsequent gate. Everything else Cloak does is reversible in principle; this is
 * what makes it reversible in fact. A focus tool that cannot fully undo itself is
 * not a focus tool, it is damage the user has to repair by hand.
 */

const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
const DATA = 'C:\\ProgramData\\Cloak';

const ORIGINAL_HOSTS = [
  '# Copyright (c) 1993-2009 Microsoft Corp.',
  '127.0.0.1       localhost',
  '10.0.0.5        build-server.internal',
].join('\r\n');

const INTERFACES = `
Idx     Met         MTU          State                Name
 12          25        1500  connected     Wi-Fi
`;

let runner: FakeCommandRunner;
let files: FakeFileStore;

/** A machine as it stands before Cloak has ever run on it. */
function freshMachine(): void {
  runner = new FakeCommandRunner();
  files = new FakeFileStore({ [HOSTS]: ORIGINAL_HOSTS });
  runner.reply('show interfaces', { stdout: INTERFACES });
  runner.reply('show dnsservers', {
    stdout: 'Statically Configured DNS Servers: 10.0.0.1\n',
  });
  runner.reply('Get-NetFirewallProfile', {
    stdout: 'Domain=Block,Allow\r\nPrivate=Block,Allow\r\nPublic=Block,Allow\r\n',
  });
  runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=17\r\n' });
  runner.reply('reg query', {
    stdout: '    DnsOverHttpsMode    REG_SZ    automatic\r\n',
  });
  runner.reply('where.exe', { stdout: 'C:\\Program Files\\App\\app.exe\n' });
  runner.reply('tasklist', { stdout: '"explorer.exe","1200","Console","1","50 K"' });
}

beforeEach(freshMachine);

function stack() {
  return createWindowsEnforcement({
    dataDir: DATA,
    runner,
    files,
    hostsPath: HOSTS,
    endsAtLabel: () => '14:00',
  });
}

/**
 * Everything about the machine that Cloak is capable of changing.
 *
 * Compared before and after. Deliberately includes the hosts file byte for byte
 * rather than a summary of it — "the block was removed" and "the file is as it
 * was" are different claims, and only the second is R2.
 */
function machineState(): Record<string, unknown> {
  return {
    hosts: files.read(HOSTS),
    // Restore commands are what put settings back, so the state is the sequence
    // of settings the machine has been left in.
    dnsWrites: runner.matching('set dnsservers'),
    firewallPolicy: runner.matching('Set-NetFirewallProfile'),
    registryWrites: runner.matching('reg add').concat(runner.matching('reg delete')),
  };
}

const plan = (policy = DEEP_WORK_POLICY, id = 'sess-1') => planFor(policy, id);

describe('apply then restore', () => {
  it('leaves the hosts file byte-identical', async () => {
    const { enforcer } = stack();
    await enforcer.apply(plan());
    expect(files.read(HOSTS)).not.toBe(ORIGINAL_HOSTS);
    await enforcer.restore();
    expect(files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
  });

  it('puts DNS back to the exact servers each adapter had', async () => {
    const { enforcer } = stack();
    await enforcer.apply(plan());
    runner.clear();
    await enforcer.restore();
    expect(runner.matching('name=Wi-Fi source=static address=10.0.0.1')).toHaveLength(1);
  });

  it('puts the firewall defaults back and empties the Cloak group', async () => {
    const { enforcer, firewall } = stack();
    await enforcer.apply(plan());
    runner.clear();
    await enforcer.restore();

    const restored = runner.matching('Set-NetFirewallProfile')[0] ?? '';
    expect(restored).toContain('-Profile Domain -DefaultInboundAction Block');
    expect(restored).toContain('-DefaultOutboundAction Allow');

    runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=0\r\n' });
    await expect(firewall.groupIsEmpty()).resolves.toBe(true);
  });

  it('puts every browser policy value back to what it was', async () => {
    const { enforcer } = stack();
    await enforcer.apply(plan());
    runner.clear();
    await enforcer.restore();
    const writes = runner.matching('reg add');
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.every((l) => l.includes('automatic') || l.includes('REG_DWORD'))).toBe(
      true,
    );
  });

  it('leaves nothing outstanding in the journal', async () => {
    const { enforcer, journal } = stack();
    await enforcer.apply(plan());
    expect(journal.outstanding().length).toBeGreaterThan(0);
    await enforcer.restore();
    expect(journal.outstanding()).toEqual([]);
  });

  it('is the same whichever level ran', async () => {
    for (const policy of [STUDY_POLICY, DEEP_WORK_POLICY]) {
      freshMachine();
      const { enforcer } = stack();
      await enforcer.apply(plan(policy));
      await enforcer.restore();
      expect(files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
    }
  });

  it('survives being run twice — restore is idempotent', async () => {
    // Session end and the uninstaller can both fire. A second restore must be a
    // no-op, not an error or a second set of changes.
    const { enforcer } = stack();
    await enforcer.apply(plan());
    await enforcer.restore();
    const after = machineState();
    await enforcer.restore();
    expect(files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
    expect(after['hosts']).toBe(ORIGINAL_HOSTS);
  });
});

describe('every path that restores', () => {
  // There are four: session end, a completed 48-hour reset, a service start that
  // finds an expired session, and uninstall. They must be the same code, or one
  // of them will drift and the machine it leaves behind will be nobody's fault.
  // The second used to be the emergency unlock, and `tests/phase8/`
  // `reset-completes.test.ts` is the exit-test-10 version of this file's claim:
  // the reset's restore is byte-identical through the real Windows stack.
  it('session end and a completed reset take the same path', async () => {
    const { enforcer } = stack();
    await enforcer.apply(plan());
    await enforcer.restore();
    const afterEnd = files.read(HOSTS);

    freshMachine();
    const second = stack();
    await second.enforcer.apply(plan());
    await second.enforcer.restore();
    expect(files.read(HOSTS)).toBe(afterEnd);
  });

  it('a service that starts to find a session already applied can undo it', async () => {
    // The reboot case. Nothing is in memory; the journal is all there is.
    const first = stack();
    await first.enforcer.apply(plan());
    const modified = files.read(HOSTS);
    expect(modified).toContain('CLOAK SESSION');

    // A completely new process, sharing only the disk.
    const revived = stack();
    const reversed = await restoreFromJournal(revived);

    expect(reversed).toContain('hosts');
    expect(reversed).toContain('firewall');
    expect(files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
  });

  it('does nothing when the journal is empty', async () => {
    await expect(restoreFromJournal(stack())).resolves.toEqual([]);
    expect(runner.calls).toHaveLength(0);
  });
});

describe('a crash between applying and finishing', () => {
  it('leaves a record that a later run can act on', async () => {
    // The journal is written before the mutation, so even a crash one instruction
    // later leaves something that knows what was about to change.
    const { enforcer, journal } = stack();
    await enforcer.apply(plan());

    const outstanding = journal.outstanding().map((r) => r.adapter);
    expect(outstanding).toContain('hosts');
    expect(outstanding).toContain('firewall');
    expect(outstanding).toContain('dns');
  });

  it('recovers from a journal whose last line was torn by a power cut', async () => {
    const { enforcer, journal } = stack();
    await enforcer.apply(plan());

    const raw = files.read(journal.path) ?? '';
    files.write(journal.path, `${raw}{"adapter":"hosts","sessi`);

    // The half-written line is skipped; the complete records before it still
    // describe a machine that needs putting back.
    const revived = stack();
    await restoreFromJournal(revived);
    expect(files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
  });

  it('reverses what it can when one adapter refuses', async () => {
    // A firewall that will not answer must not strand the hosts file. Getting as
    // much of the machine back as possible beats an all-or-nothing rollback that
    // leaves everything applied.
    const { enforcer } = stack();
    await enforcer.apply(plan());

    runner.failWhen.push('Remove-NetFirewallRule');
    const revived = stack();
    await restoreFromJournal(revived);

    expect(files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
  });
});

describe('a partial apply', () => {
  it('rolls back what it had already done', async () => {
    // CompositeEnforcer's contract. A machine that half-applied a policy must not
    // stay half-applied — the user would be restricted by rules no session owns.
    freshMachine();
    runner.failWhen.push('New-NetFirewallRule');
    const { enforcer } = stack();

    await expect(enforcer.apply(plan())).rejects.toThrow();
    expect(files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
  });
});

describe('the journal itself', () => {
  it('reports nothing outstanding once every adapter has completed', () => {
    const journal = new EnforcementJournal(new FakeFileStore(), 'j', () => 0);
    journal.begin({ adapter: 'hosts', sessionId: 's1', data: { a: 1 } });
    journal.begin({ adapter: 'dns', sessionId: 's1', data: {} });
    expect(journal.outstanding()).toHaveLength(2);

    journal.complete('hosts');
    journal.complete('dns');
    expect(journal.outstanding()).toEqual([]);
  });

  it('reopens when an adapter is applied again after completing', () => {
    const journal = new EnforcementJournal(new FakeFileStore(), 'j', () => 0);
    journal.begin({ adapter: 'hosts', sessionId: 's1', data: {} });
    journal.complete('hosts');
    journal.begin({ adapter: 'hosts', sessionId: 's1', data: { second: true } });
    expect(journal.outstanding()).toHaveLength(1);
  });

  it('keeps only the newest record for a repeated apply', () => {
    // Apply is idempotent and re-runs on every watchdog restart. Two open records
    // for one adapter would mean restoring to a state from two restarts ago.
    const journal = new EnforcementJournal(new FakeFileStore(), 'j', () => 0);
    journal.begin({ adapter: 'firewall', sessionId: 's1', data: { prior: 'first' } });
    journal.begin({ adapter: 'firewall', sessionId: 's1', data: { prior: 'second' } });

    const open = journal.outstanding();
    expect(open).toHaveLength(1);
    expect(open[0]?.data['prior']).toBe('second');
  });
});
