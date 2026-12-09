import { describe, expect, it, beforeEach } from 'vitest';
import { STUDY_POLICY, DEEP_WORK_POLICY, CUSTOM_POLICY } from '../policy/defaults.js';
import { planFor, reliefPlanFor } from '../service/enforcer.js';
import { FakeCommandRunner, FakeFileStore } from './ports.js';
import { EnforcementJournal } from './journal.js';
import {
  FirewallEnforcer,
  GROUP,
  parseFirewallProfiles,
  readGroupState,
  rulesFor,
  toPowerShell,
} from './firewall.js';

const JOURNAL = 'C:\\ProgramData\\Cloak\\enforcement.journal';
const OWN = ['cloak-core.exe'];

/**
 * Paths as a real machine would report them.
 *
 * Rules are only written for executables whose path is known, so a test that
 * resolved nothing would snapshot an empty rule set and prove nothing.
 */
const RESOLVED = new Map<string, string>([
  [
    'brave.exe',
    'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
  ],
  ['chrome.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
  ['code.exe', 'C:\\Users\\ayush\\AppData\\Local\\Programs\\VS Code\\Code.exe'],
  ['winword.exe', 'C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE'],
  ['wireguard.exe', 'C:\\Program Files\\WireGuard\\wireguard.exe'],
  ['discord.exe', 'C:\\Users\\ayush\\AppData\\Local\\Discord\\Discord.exe'],
]);

let runner: FakeCommandRunner;
let files: FakeFileStore;
let journal: EnforcementJournal;

/** What the profile query prints on a machine with default settings. */
const DEFAULT_PROFILES =
  'Domain=Block,Allow\r\nPrivate=Block,Allow\r\nPublic=Block,Allow\r\n';

beforeEach(() => {
  runner = new FakeCommandRunner();
  files = new FakeFileStore();
  journal = new EnforcementJournal(files, JOURNAL, () => 0);
  runner.reply('Get-NetFirewallProfile', { stdout: DEFAULT_PROFILES });
  runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=17\r\n' });
  // A machine where the allowed applications are actually installed.
  runner.reply('where.exe', { stdout: 'C:\\Program Files\\App\\app.exe\n' });
});

const enforcer = (): FirewallEnforcer => new FirewallEnforcer({ runner, journal });
const plan = (policy = STUDY_POLICY) => planFor(policy, 'sess-1');
const lines = (policy = DEEP_WORK_POLICY): string[] =>
  rulesFor(plan(policy), OWN, RESOLVED).map(toPowerShell);

describe('the rules for each lockdown level', () => {
  // Golden snapshots. A change to what Cloak does to somebody's firewall should
  // show up as a reviewed diff in this file, not as a surprise on a machine.
  it('light — no firewall rules at all', () => {
    const light = { ...CUSTOM_POLICY, lockdown: 'light' as const };
    expect(planFor(light, 's').capabilities.firewallRules).toBe(false);
  });

  it('strict', () => {
    expect(lines(STUDY_POLICY)).toMatchSnapshot();
  });

  it('maximum', () => {
    expect(lines(DEEP_WORK_POLICY)).toMatchSnapshot();
  });
});

describe('the PowerShell each rule becomes', () => {
  it('uses New-NetFirewallRule with a group, which is the whole point', () => {
    // netsh cannot do this. `netsh advfirewall firewall add rule` has no `group`
    // parameter at all — it is a selector for show/delete/set and there is no
    // syntax that assigns one. The first real Windows run rejected every rule
    // with "'group' is not a valid argument for this command", which took the
    // one-command cleanup R2 depends on with it.
    const rule = toPowerShell({
      name: 'Cloak local network',
      direction: 'Outbound',
      action: 'Allow',
      remoteAddress: ['LocalSubnet'],
    });
    expect(rule).toBe(
      "New-NetFirewallRule -DisplayName 'Cloak local network' -Group 'Cloak' " +
        '-Direction Outbound -Action Allow -Profile Any -Enabled True ' +
        "-RemoteAddress 'LocalSubnet' | Out-Null",
    );
  });

  it('quotes a path containing a space', () => {
    const rule = toPowerShell({
      name: 'Cloak allowed app code.exe',
      direction: 'Outbound',
      action: 'Allow',
      program: 'C:\\Program Files\\VS Code\\Code.exe',
    });
    expect(rule).toContain("-Program 'C:\\Program Files\\VS Code\\Code.exe'");
  });

  it('escapes a quote rather than letting it end the string', () => {
    // Rule names are built from a user's own allowlist, so an apostrophe in a
    // folder name must not be able to terminate the argument and let whatever
    // follows be read as PowerShell.
    const rule = toPowerShell({
      name: "Cloak allowed app Ayush's Editor.exe",
      direction: 'Outbound',
      action: 'Allow',
      program: "C:\\Users\\Ayush's Tools\\thing.exe",
    });
    expect(rule).toContain("-DisplayName 'Cloak allowed app Ayush''s Editor.exe'");
    expect(rule).toContain("-Program 'C:\\Users\\Ayush''s Tools\\thing.exe'");
  });
});

describe('what the rules must always contain', () => {
  it('allows the local network before anything else', () => {
    // A default-deny that cuts the machine off from the network around it would
    // take the way out with it. R1 outranks the policy's strictness.
    expect(lines()[0]).toContain("-RemoteAddress 'LocalSubnet'");
    expect(lines()[0]).toContain('-Action Allow');
  });

  it('writes no loopback rule, because Windows will not accept one', () => {
    // `New-NetFirewallRule` rejects `::1` outright — "an unspecified, multicast,
    // broadcast, or loopback IPv6 address was specified" — and it is right to:
    // Windows Filtering Platform exempts loopback from firewall rules entirely,
    // so the rule could neither block nor allow anything. Asserting its absence
    // keeps someone from helpfully adding it back.
    for (const line of lines()) {
      expect(line).not.toContain('127.0.0.1');
      expect(line).not.toContain("'::1'");
    }
  });

  it("allows Cloak's own processes out", () => {
    expect(
      lines().some((l) => l.includes('cloak-core.exe') && l.includes('-Action Allow')),
    ).toBe(true);
  });

  it('tags every rule with the Cloak group, so cleanup cannot miss one', () => {
    for (const line of lines()) expect(line).toContain(`-Group '${GROUP}'`);
  });

  it('blocks the DoH resolvers whenever the DNS lock is on', () => {
    const doh = lines(STUDY_POLICY).find((l) => l.includes('doh resolvers'));
    expect(doh).toBeDefined();
    expect(doh).toContain('1.1.1.1');
    expect(doh).toContain('8.8.8.8');
    expect(doh).toContain('-Action Block');
  });

  it('blocks VPN clients and ports only at maximum', () => {
    expect(lines(STUDY_POLICY).some((l) => l.includes('wireguard.exe'))).toBe(false);
    expect(lines(DEEP_WORK_POLICY).some((l) => l.includes('wireguard.exe'))).toBe(true);
    expect(lines(DEEP_WORK_POLICY).some((l) => l.includes('1194'))).toBe(true);
  });
});

describe('browsers the profile never named', () => {
  /** A machine with Brave and Edge, and neither Chrome nor Firefox. */
  const BRAVE_MACHINE = new Map<string, string>([
    [
      'brave.exe',
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ],
    ['msedge.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
  ]);

  it('allows the browser that is actually installed', () => {
    // The shipped profiles name only Chrome and Edge (BASELINE_APPS —
    // Firefox is deliberately absent, parity plan phase 11b: it cannot run
    // Cloak's website filter at all). On a machine running Brave that means
    // the user starts a focus session and finds their browser completely dead
    // under default-deny — while the protection panel reports everything
    // healthy. A strict policy that blocks the only browser present is not
    // strict, it is broken.
    const rules = rulesFor(plan(STUDY_POLICY), OWN, BRAVE_MACHINE).map(toPowerShell);
    expect(
      rules.some((l) => l.includes('brave.exe') && l.includes('-Action Allow')),
    ).toBe(true);
  });

  it('gives up nothing by doing so', () => {
    // Which browser someone uses has no bearing on what gets blocked: the hosts
    // file, the DNS pin and the firewall all apply machine-wide. Allowing Brave
    // alongside Edge costs nothing and stops the session breaking.
    const rules = rulesFor(plan(STUDY_POLICY), OWN, BRAVE_MACHINE).map(toPowerShell);
    expect(rules.some((l) => l.includes('doh resolvers'))).toBe(true);
    expect(rules.some((l) => l.includes('external dns'))).toBe(true);
  });

  it('writes one rule per browser, not two when the profile also named it', () => {
    const rules = rulesFor(plan(STUDY_POLICY), OWN, BRAVE_MACHINE).map(toPowerShell);
    const edge = rules.filter((l) => l.includes('msedge.exe'));
    expect(edge).toHaveLength(1);
  });

  it('leaves browsers alone at a level with no allowlist', () => {
    const light = { ...CUSTOM_POLICY, lockdown: 'light' as const };
    const rules = rulesFor(plan(light), OWN, BRAVE_MACHINE).map(toPowerShell);
    expect(rules.some((l) => l.includes('brave.exe'))).toBe(false);
  });

  it('reports which browsers the session will let through', async () => {
    const machine = new FakeCommandRunner();
    machine.reply('Get-NetFirewallProfile', { stdout: DEFAULT_PROFILES });
    machine.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=9\r\n' });
    machine.reply('App Paths\\brave.exe', {
      stdout: '    (Default)    REG_SZ    C:\\Program Files\\Brave\\brave.exe\r\n',
    });
    machine.reply('reg query', { code: 1 });
    machine.reply('where.exe', { code: 1 });

    const e = new FirewallEnforcer({ runner: machine, journal });
    await e.apply(plan(STUDY_POLICY));
    expect(e.allowedBrowsers).toEqual(['brave.exe']);
  });

  it('does not list an absent browser as a missing allowlist entry', async () => {
    // Chrome not being installed is expected and uninteresting. The unresolved
    // list is for entries the *user* put in their policy that Cloak could not
    // find — otherwise every machine reports four or five phantom problems.
    const machine = new FakeCommandRunner();
    machine.reply('Get-NetFirewallProfile', { stdout: DEFAULT_PROFILES });
    machine.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=9\r\n' });
    machine.reply('App Paths\\brave.exe', {
      stdout: '    (Default)    REG_SZ    C:\\Program Files\\Brave\\brave.exe\r\n',
    });
    machine.reply('reg query', { code: 1 });
    machine.reply('where.exe', { code: 1 });

    const bespoke = {
      ...STUDY_POLICY,
      apps: { ...STUDY_POLICY.apps, allow: ['chrome.exe', 'my-notes.exe'] },
    };
    const e = new FirewallEnforcer({ runner: machine, journal });
    await e.apply(plan(bespoke));

    // chrome.exe is a browser the user named themselves, so it stays listed;
    // firefox and the rest of the catalogue do not appear at all.
    expect(e.unresolvedAllowed).toEqual(['chrome.exe', 'my-notes.exe']);
  });
});

describe('applying', () => {
  it('clears the group first, so re-applying does not stack rules', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(runner.matching('Remove-NetFirewallRule')).toHaveLength(1);
    runner.clear();
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(runner.matching('Remove-NetFirewallRule')).toHaveLength(1);
    expect(runner.matching(`Remove-NetFirewallRule -Group '${GROUP}'`)).toHaveLength(1);
  });

  it('adds every rule in a single PowerShell invocation', async () => {
    // Starting PowerShell costs about half a second. A process per rule would add
    // fifteen seconds to the start of every session for no benefit.
    await enforcer().apply(plan(DEEP_WORK_POLICY));
    const adds = runner.matching('New-NetFirewallRule');
    expect(adds).toHaveLength(1);
    expect(adds[0]?.split('New-NetFirewallRule').length).toBeGreaterThan(10);
  });

  it('stops the apply when PowerShell refuses a rule', async () => {
    // R4, fail closed. A session that reports itself locked with no rules behind
    // it is the worst state this product can be in.
    runner.failWhen.push('New-NetFirewallRule');
    await expect(enforcer().apply(plan(DEEP_WORK_POLICY))).rejects.toThrow(
      /add the Cloak firewall rules/i,
    );
  });

  it('records what each profile defaulted to before changing it', async () => {
    await enforcer().apply(plan(DEEP_WORK_POLICY));
    const record = journal.outstandingFor('firewall');
    expect(record?.data['priorProfiles']).toEqual({
      Domain: { inbound: 'Block', outbound: 'Allow' },
      Private: { inbound: 'Block', outbound: 'Allow' },
      Public: { inbound: 'Block', outbound: 'Allow' },
    });
  });

  it('keeps the pre-session defaults when the session re-applies mid-way', async () => {
    // A re-apply used to read back Cloak's own default-deny as "before", so the
    // restore left outbound traffic blocked after the session ended.
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.reply('Get-NetFirewallProfile', {
      stdout: 'Domain=Block,Block\r\nPrivate=Block,Block\r\nPublic=Block,Block\r\n',
    });
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(journal.outstandingFor('firewall')?.data['priorProfiles']).toEqual({
      Domain: { inbound: 'Block', outbound: 'Allow' },
      Private: { inbound: 'Block', outbound: 'Allow' },
      Public: { inbound: 'Block', outbound: 'Allow' },
    });
  });

  it('journals before it touches the firewall', async () => {
    const order: string[] = [];
    const watched = new FakeFileStore();
    const write = watched.write.bind(watched);
    watched.write = (p: string, c: string): void => {
      order.push('journal');
      write(p, c);
    };
    const spy = new FakeCommandRunner();
    spy.reply('Get-NetFirewallProfile', { stdout: DEFAULT_PROFILES });
    const original = spy.run.bind(spy);
    spy.run = async (command, args) => {
      const line = args.join(' ');
      if (
        line.includes('New-NetFirewallRule') ||
        line.includes('Set-NetFirewallProfile')
      ) {
        order.push('mutate');
      }
      return original(command, args);
    };

    await new FirewallEnforcer({
      runner: spy,
      journal: new EnforcementJournal(watched, JOURNAL, () => 0),
    }).apply(plan(DEEP_WORK_POLICY));

    expect(order.indexOf('journal')).toBeLessThan(order.indexOf('mutate'));
  });

  it('turns the outbound default to block only under an allowlist', async () => {
    await enforcer().apply(plan(DEEP_WORK_POLICY));
    expect(runner.matching('-DefaultOutboundAction Block')).toHaveLength(1);

    runner.clear();
    // A fresh journal, not the one `journal` already has an outstanding entry
    // in from the apply above — this checks what a Light-lockdown session
    // emits on its own, not what undoing an unrelated prior apply emits (that
    // is `describe('a relief transition mid-session', ...)`, below).
    const freshJournal = new EnforcementJournal(new FakeFileStore(), JOURNAL, () => 0);
    const denylist = { ...CUSTOM_POLICY, lockdown: 'light' as const };
    await new FirewallEnforcer({ runner, journal: freshJournal }).apply(plan(denylist));
    expect(runner.matching('Set-NetFirewallProfile')).toHaveLength(0);
  });
});

describe('a machine with nothing to allow through', () => {
  /**
   * The worst outcome Cloak can produce, and it was reachable.
   *
   * `rulesFor` writes an outbound Allow for every browser it can find a path
   * for — that is what stops an allowlist level from blocking the only browser
   * installed. On a machine where it can find none, it writes zero, and setting
   * `DefaultOutboundAction Block` next leaves nothing on the machine able to
   * reach the network: not a browser, not Windows Update, not the thing you
   * would use to look up how to undo it.
   *
   * Design rule R4 says Cloak fails closed for distraction and **open for the
   * OS**. Blocking everything is failing closed for the OS.
   */
  const noApplicationsFound = (): void => {
    runner.clear();
    runner.reply('Get-NetFirewallProfile', { stdout: DEFAULT_PROFILES });
    // Cloak's own service rules are still written, so the group is not empty —
    // what is missing is anything the user could browse with.
    runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=4\r\n' });
    // Only the *resolution* fails. Failing every command would abort the apply
    // before it reached the decision this is about.
    runner.reply('where.exe', { code: 1, stdout: '', stderr: 'nothing installed' });
    runner.reply('reg query', { code: 1, stdout: '', stderr: 'not found' });
  };

  it('does not block outbound traffic by default', async () => {
    noApplicationsFound();
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(runner.matching('-DefaultOutboundAction Block')).toHaveLength(0);
  });

  it('says why, in words that name the consequence it avoided', async () => {
    noApplicationsFound();
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(e.outboundBlockSkipped).toMatch(/no internet at all/i);
    expect(e.outboundBlockSkipped).toMatch(/hosts file/i);
  });

  it('reports the session degraded rather than healthy', async () => {
    noApplicationsFound();
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    const health = await e.verify(plan(DEEP_WORK_POLICY));
    // Not healthy: the level the user chose is not fully in force, and they
    // should be told. Not "the firewall broke" either — Cloak chose this.
    expect(health.healthy).toBe(false);
    expect(health.detail).toMatch(/no internet at all/i);
  });

  it('still blocks by default when something did resolve', async () => {
    // The ordinary machine. The guard must not be so eager that it disables the
    // feature on every machine to protect the rare one.
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(runner.matching('-DefaultOutboundAction Block')).toHaveLength(1);
    expect(e.outboundBlockSkipped).toBeNull();
  });

  it('is a fact about one apply, not a latch', async () => {
    /*
     * A browser installed later is picked up by the next *service*, not the next
     * apply: `ExecutableResolver` caches its lookups for the life of the
     * enforcer, so one instance keeps the answer it found. That is deliberate —
     * a lookup per session start rather than per rule — and it means the honest
     * statement of this property is about a fresh enforcer, which is what a
     * service restart produces.
     */
    noApplicationsFound();
    const before = enforcer();
    await before.apply(plan(DEEP_WORK_POLICY));
    expect(before.outboundBlockSkipped).not.toBeNull();

    runner.reply('where.exe', { stdout: 'C:\\Program Files\\App\\app.exe\n' });
    runner.clear();
    const after = enforcer();
    await after.apply(plan(DEEP_WORK_POLICY));
    expect(after.outboundBlockSkipped).toBeNull();
    expect(runner.matching('-DefaultOutboundAction Block')).toHaveLength(1);
  });
});

describe('restoring', () => {
  it('removes the whole group in one command', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();
    await e.restore();
    expect(runner.matching(`Remove-NetFirewallRule -Group '${GROUP}'`)).toHaveLength(1);
  });

  it('puts each profile back to exactly what it was', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();
    await e.restore();

    const restored = runner.matching('Set-NetFirewallProfile')[0] ?? '';
    expect(restored).toContain(
      '-Profile Domain -DefaultInboundAction Block -DefaultOutboundAction Allow',
    );
    expect(restored).toContain('-Profile Public -DefaultInboundAction Block');
  });

  it('leaves a machine that was already blocking outbound still blocking it', async () => {
    // Restoring to an assumed default rather than the recorded one would quietly
    // open up a machine whose owner had deliberately locked it down.
    runner.reply('Get-NetFirewallProfile', {
      stdout: 'Domain=Block,Block\r\nPrivate=Block,Block\r\nPublic=Block,Block\r\n',
    });
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();
    await e.restore();

    const restored = runner.matching('Set-NetFirewallProfile')[0] ?? '';
    expect(restored).toContain(
      '-Profile Domain -DefaultInboundAction Block -DefaultOutboundAction Block',
    );
    expect(restored).not.toContain('-DefaultOutboundAction Allow');
  });

  it('is safe when nothing was ever applied', async () => {
    await expect(enforcer().restore()).resolves.toBeUndefined();
    // Still clears the group: a previous run may have left rules behind, and this
    // path is what the uninstaller calls.
    expect(runner.matching('Remove-NetFirewallRule')).toHaveLength(1);
    expect(runner.matching('Set-NetFirewallProfile')).toHaveLength(0);
  });

  it('leaves nothing in the group afterwards', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    await e.restore();
    runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=0\r\n' });
    await expect(e.groupIsEmpty()).resolves.toBe(true);
  });
});

describe('a relief transition mid-session (parity plan phase 12)', () => {
  // `apply()` with `firewallRules` off used to only ever mean "the level
  // never asked for this" and returned immediately, doing nothing. A
  // relieving break is the first plan that turns it off *after* an earlier
  // apply turned it on, and that transition has to actually undo the group
  // and the profile defaults — not silently leave Strict's rules standing
  // through a break meant to lift them.
  it('removes the group and restores profile defaults when a later apply turns the capability off', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.clear();

    await e.apply(reliefPlanFor(plan(DEEP_WORK_POLICY)));

    expect(runner.matching(`Remove-NetFirewallRule -Group '${GROUP}'`)).toHaveLength(1);
    const restored = runner.matching('Set-NetFirewallProfile')[0] ?? '';
    expect(restored).toContain('-DefaultOutboundAction Allow');
  });

  it('re-applies cleanly once the break ends and the capability comes back on', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    await e.apply(reliefPlanFor(plan(DEEP_WORK_POLICY)));
    runner.clear();

    await e.apply(plan(DEEP_WORK_POLICY));
    expect(runner.matching('New-NetFirewallRule')).toHaveLength(1);
    expect(runner.matching('-DefaultOutboundAction Block')).toHaveLength(1);
  });

  it('is a no-op beyond the group removal when the capability was never on', async () => {
    // The ordinary Light-lockdown case: nothing was ever journalled, so there
    // is nothing to put back — only the same defensive group removal
    // `restore()` always does.
    const light = { ...CUSTOM_POLICY, lockdown: 'light' as const };
    await enforcer().apply(plan(light));
    expect(runner.matching('Set-NetFirewallProfile')).toHaveLength(0);
  });
});

describe('verifying', () => {
  it('is healthy while the rules and the defaults are in place', async () => {
    runner.reply('Get-NetFirewallProfile', {
      stdout: 'Domain=Block,Block\r\nPrivate=Block,Block\r\nPublic=Block,Block\r\n',
    });
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    await expect(e.verify(plan(DEEP_WORK_POLICY))).resolves.toMatchObject({
      healthy: true,
    });
  });

  it('notices the rules being deleted', async () => {
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=0\r\n' });
    const health = await e.verify(plan(DEEP_WORK_POLICY));
    expect(health.healthy).toBe(false);
    expect(health.detail).toMatch(/gone/i);
  });

  it('notices a single profile being opened back up', async () => {
    // Per-profile, because they genuinely can differ — and a machine that is
    // wide open on the Public profile is wide open in a coffee shop.
    const e = enforcer();
    await e.apply(plan(DEEP_WORK_POLICY));
    runner.reply('Get-NetFirewallProfile', {
      stdout: 'Domain=Block,Block\r\nPrivate=Block,Block\r\nPublic=Block,Allow\r\n',
    });
    const health = await e.verify(plan(DEEP_WORK_POLICY));
    expect(health.healthy).toBe(false);
    expect(health.detail).toContain('Public');
  });

  it('stays healthy when an allowed application simply is not installed', async () => {
    // The shipped Study profile allows Chrome and Edge because Cloak cannot
    // know which of the two someone uses. Treating the one they do not have
    // as a fault would mark every machine on earth unhealthy — health means "is
    // enforcement intact", and an allowlist entry for absent software is not
    // drift. The names are still reported, for the policy editor to show beside
    // the entry.
    const bare = new FakeCommandRunner();
    bare.reply('Get-NetFirewallProfile', {
      stdout: 'Domain=Block,Block\r\nPrivate=Block,Block\r\nPublic=Block,Block\r\n',
    });
    bare.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=5\r\n' });
    bare.reply('reg query', { code: 1 });
    // Nothing the *policy* named is installed — but a browser is, so the machine
    // can still reach the internet. The fixture used to make everything
    // unresolvable, which was a cheap way of saying "the named apps are absent"
    // and accidentally also described a machine with no browser at all. That is a
    // different situation with a different right answer: see "a machine with
    // nothing to allow through".
    bare.reply('where.exe msedge.exe', {
      stdout: 'C:\\Program Files\\Microsoft\\Edge\\msedge.exe\n',
    });
    bare.reply('where.exe', { code: 1 });

    const e = new FirewallEnforcer({ runner: bare, journal });
    await e.apply(plan(DEEP_WORK_POLICY));
    expect(e.unresolvedAllowed.length).toBeGreaterThan(0);
    await expect(e.verify(plan(DEEP_WORK_POLICY))).resolves.toMatchObject({
      healthy: true,
    });
  });

  it('has nothing to check when the level has no firewall rules', async () => {
    const light = { ...CUSTOM_POLICY, lockdown: 'light' as const };
    await expect(enforcer().verify(plan(light))).resolves.toMatchObject({
      healthy: true,
    });
  });
});

describe('reading the rule group', () => {
  // Three answers, not two. An earlier version treated any failure as "empty", so
  // a firewall that could not be asked at all reported the group as clean — a
  // false all-clear on the check that exists to prove R2.
  it('knows an empty group from one it could not read', () => {
    expect(
      readGroupState({ code: 0, stdout: 'CLOAK_RULE_COUNT=0\r\n', stderr: '' }),
    ).toBe('empty');
    expect(
      readGroupState({ code: 0, stdout: 'CLOAK_RULE_COUNT=12\r\n', stderr: '' }),
    ).toBe('has-rules');
    expect(readGroupState({ code: 1, stdout: '', stderr: 'Access is denied.' })).toBe(
      'unknown',
    );
  });

  it('does not report an unreadable group as empty', async () => {
    const blind = new FakeCommandRunner();
    blind.reply('Get-NetFirewallRule', { code: 1, stderr: 'Access is denied.' });
    const e = new FirewallEnforcer({ runner: blind, journal });

    await expect(e.groupIsEmpty()).resolves.toBe(false);
    await expect(e.groupState()).resolves.toBe('unknown');
  });

  it('reports protection as unconfirmed when the firewall cannot be queried', async () => {
    // R4 — fail closed. Not being able to check is not evidence of health.
    const blind = new FakeCommandRunner();
    blind.reply('Get-NetFirewallProfile', { stdout: DEFAULT_PROFILES });
    blind.reply('Get-NetFirewallRule', { code: 1, stderr: 'Access is denied.' });
    blind.reply('where.exe', { stdout: 'C:\\Program Files\\App\\app.exe\n' });

    const e = new FirewallEnforcer({ runner: blind, journal });
    await e.apply(plan(DEEP_WORK_POLICY));
    const health = await e.verify(plan(DEEP_WORK_POLICY));
    expect(health.healthy).toBe(false);
    expect(health.detail).toMatch(/could not be queried/i);
  });
});

describe('reading the profile defaults', () => {
  it('reads every profile, because they can differ', () => {
    expect(parseFirewallProfiles(DEFAULT_PROFILES)).toEqual({
      Domain: { inbound: 'Block', outbound: 'Allow' },
      Private: { inbound: 'Block', outbound: 'Allow' },
      Public: { inbound: 'Block', outbound: 'Allow' },
    });
  });

  it('answers empty rather than guessing when the output is unfamiliar', () => {
    // Restoring to a guessed value would be worse than restoring to nothing.
    expect(parseFirewallProfiles('Pare-feu: active')).toEqual({});
  });
});
