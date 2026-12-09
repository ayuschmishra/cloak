/**
 * Putting the machine back when Cloak cannot.
 *
 * This is design rule R1's last resort and design rule R2's insurance policy. It
 * exists because every other way out runs Cloak's own code, and the situations
 * that need a way out most are the ones where that code is the problem: a
 * corrupted state file, a service that will not start, an install that was
 * deleted while a session was running.
 *
 * So it depends on as little as possible. It does not read the sealed state file,
 * it does not need the encryption keys, it does not talk to the service, and it
 * does not need a session to have existed. Two passes, in order:
 *
 *  1. **From the journal.** `enforcement.journal` is deliberately plain NDJSON,
 *     not sealed, so it can be read by this tool — or by a person with a text
 *     editor. It records what was changed, so it can be changed back exactly,
 *     including DNS servers, which cannot be guessed.
 *
 *  2. **By pattern, without the journal.** If the journal is missing, empty or
 *     unreadable, the machine may still be carrying changes. The hosts block is
 *     fenced by markers and the firewall rules are all in one named group, so
 *     both can be found and removed by shape alone. DNS cannot: nothing on the
 *     machine records what the servers used to be, so this reports it rather than
 *     guessing, which is the honest answer and the one that does not break a VPN.
 *
 * The second pass runs even when the first succeeded, because "the journal said
 * everything was reversed" and "the machine is actually clean" are different
 * claims, and only the second one matters.
 */

import { EnforcementJournal } from '../enforce/journal.js';
import { stripCloakBlock, extractCloakBlock } from '../enforce/hosts.js';
import { GROUP } from '../enforce/firewall.js';
import { DNS_ADAPTER } from '../enforce/dns.js';
import { INCOGNITO_ADAPTER, IncognitoEnforcer } from '../enforce/incognito.js';
import { HARDENING_ADAPTER, HardeningEnforcer } from '../enforce/hardening.js';
import type { CommandRunner, FileStore } from '../enforce/ports.js';

export type StepStatus = 'clean' | 'repaired' | 'failed' | 'needs-attention';

export interface RecoveryStep {
  readonly name: string;
  readonly status: StepStatus;
  readonly detail: string;
  /** Shown when the step could not finish, so the user can do it by hand. */
  readonly manual?: string;
}

export interface RecoveryReport {
  readonly steps: readonly RecoveryStep[];
  /** True when nothing is known to be left on the machine. */
  readonly clean: boolean;
  readonly journalFound: boolean;
}

export interface RecoveryOptions {
  readonly files: FileStore;
  readonly runner: CommandRunner;
  /** Where Cloak keeps its data — the journal and the hosts backup live here. */
  readonly dataDir: string;
  readonly hostsPath: string;
  /** Report what would be done without changing anything. */
  readonly dryRun?: boolean;
  /** True on the machine this tool can actually repair. */
  readonly windows?: boolean;
}

const HOSTS_MANUAL =
  'Open C:\\Windows\\System32\\drivers\\etc\\hosts in Notepad run as administrator, ' +
  'delete everything from the "# >>> CLOAK SESSION" line to the "# <<< CLOAK SESSION" ' +
  'line inclusive, and save.';

const FIREWALL_MANUAL =
  "In an administrator PowerShell: Remove-NetFirewallRule -Group 'Cloak' ; " +
  'Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Allow';

const PRIVATE_BROWSING_MANUAL =
  'In an administrator PowerShell: ' +
  "Remove-ItemProperty -Path 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge' -Name InPrivateModeAvailability ; " +
  "Remove-ItemProperty -Path 'HKLM:\\SOFTWARE\\Policies\\Google\\Chrome' -Name IncognitoModeAvailability ; " +
  "Remove-ItemProperty -Path 'HKLM:\\SOFTWARE\\Policies\\BraveSoftware\\Brave' -Name IncognitoModeAvailability";

const HARDENING_MANUAL =
  'In PowerShell: ' +
  "Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System' -Name DisableTaskMgr ; " +
  "Remove-ItemProperty -Path 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer' -Name SettingsPageVisibility";

const DNS_MANUAL =
  'Settings → Network & Internet → your adapter → Edit DNS settings → Automatic (DHCP). ' +
  'If you used a custom DNS before Cloak, set it back there.';

/** Runs both passes and reports what happened, step by step. */
export async function recover(options: RecoveryOptions): Promise<RecoveryReport> {
  const { files, runner, dataDir, hostsPath } = options;
  const dryRun = options.dryRun ?? false;
  const journalPath = join(dataDir, 'enforcement.journal');

  const raw = files.read(journalPath);
  /*
   * "Found" means readable, not merely present.
   *
   * A file full of unparseable lines is not a journal that says nothing is
   * outstanding — it is a journal that says nothing at all, and the two must not
   * be treated alike. Conflating them made a torn journal suppress the DNS
   * warning entirely: the tool reported the machine handled while its record of
   * what had been changed was garbage.
   */
  const journalFound = raw !== null && countEntries(raw) > 0;
  const journal = new EnforcementJournal(files, journalPath);
  const outstanding = journalFound ? journal.outstanding() : [];

  const hosts = hostsStep(files, hostsPath, dryRun);
  const firewall = await firewallStep(runner, options.windows ?? false, dryRun);
  /*
   * DNS is raised only when there is other evidence Cloak touched this machine.
   *
   * Without the journal there is no way to tell a machine Cloak never ran on
   * from one it cleaned up after. Warning about DNS in both cases would make
   * every run report "not clean", which makes the exit code mean nothing and
   * trains the user to ignore the output — so the warning fires when the hosts
   * file or the firewall showed Cloak's fingerprints and the journal that would
   * explain them is missing.
   */
  const touched = hosts.status !== 'clean' || firewall.status !== 'clean';
  const steps: RecoveryStep[] = [
    hosts,
    firewall,
    dnsStep({
      outstandingInJournal: outstanding.some((r) => r.adapter === DNS_ADAPTER),
      journalFound,
      touched,
    }),
    await privateBrowsingStep({
      runner,
      journal,
      outstandingInJournal: outstanding.some((r) => r.adapter === INCOGNITO_ADAPTER),
      journalFound,
      touched,
      dryRun,
    }),
    await hardeningStep({
      runner,
      files,
      journal,
      tempDir: dataDir,
      outstandingInJournal: outstanding.some((r) => r.adapter === HARDENING_ADAPTER),
      journalFound,
      touched,
      dryRun,
    }),
  ];

  // Cleared only when it was read, described outstanding work, and that work is
  // done. A journal whose lines would not parse is kept: it is unusable to this
  // tool but a person with a text editor may still get something out of it, and
  // deleting the only record of what was changed is not a recovery step.
  if (!dryRun && outstanding.length > 0 && steps.every((s) => s.status !== 'failed')) {
    try {
      journal.clear();
    } catch {
      /* the journal being left behind is untidy, not dangerous */
    }
  }

  return {
    steps,
    clean: steps.every((s) => s.status === 'clean' || s.status === 'repaired'),
    journalFound,
  };
}

/**
 * The hosts file, by marker rather than by journal.
 *
 * `stripCloakBlock` is the same function the enforcer's own restore uses, so a
 * file this tool repairs is byte-identical to one the service would have
 * repaired. Writing a second implementation here would be a second thing to get
 * right, in the one place where getting it wrong leaves the user unable to reach
 * the internet.
 */
function hostsStep(files: FileStore, hostsPath: string, dryRun: boolean): RecoveryStep {
  const name = 'hosts file';
  let contents: string | null;
  try {
    contents = files.read(hostsPath);
  } catch (err) {
    return {
      name,
      status: 'failed',
      detail: `could not read ${hostsPath}: ${message(err)}`,
      manual: HOSTS_MANUAL,
    };
  }

  if (contents === null) {
    return { name, status: 'clean', detail: 'no hosts file on this machine' };
  }
  if (extractCloakBlock(contents) === null) {
    return { name, status: 'clean', detail: 'no Cloak block found' };
  }

  const stripped = stripCloakBlock(contents);
  const lines = contents.split('\n').length - stripped.split('\n').length;
  if (dryRun) {
    return { name, status: 'needs-attention', detail: `${lines} lines would be removed` };
  }

  try {
    files.write(hostsPath, stripped);
    return { name, status: 'repaired', detail: `removed ${lines} lines` };
  } catch (err) {
    return {
      name,
      status: 'failed',
      // The overwhelmingly likely cause, and the one the message should name.
      detail: `could not write ${hostsPath}: ${message(err)} — run this as administrator`,
      manual: HOSTS_MANUAL,
    };
  }
}

/**
 * Firewall rules, by group rather than by journal.
 *
 * Every rule Cloak writes carries `-Group 'Cloak'`, which makes them removable
 * as a set without knowing what any of them were. The default outbound action is
 * set back to Allow unconditionally: Cloak only ever sets it to Block, so Allow
 * is the only value it could have been asked to change *from*, and leaving a
 * machine with a Block default and no allow rules is leaving it offline.
 */
async function firewallStep(
  runner: CommandRunner,
  windows: boolean,
  dryRun: boolean,
): Promise<RecoveryStep> {
  const name = 'firewall rules';
  if (!windows) {
    return {
      name,
      status: 'clean',
      detail: 'not a Windows machine — Cloak writes no firewall rules here',
    };
  }

  const found = await probeFirewall(runner);
  if (found === null) {
    return {
      name,
      status: 'needs-attention',
      detail: 'could not read the firewall — run this as administrator',
      manual: FIREWALL_MANUAL,
    };
  }
  if (found.rules === 0 && !found.blocking) {
    return { name, status: 'clean', detail: `no rules in the ${GROUP} group` };
  }
  if (dryRun) {
    return {
      name,
      status: 'needs-attention',
      detail: `would remove ${String(found.rules)} rules and re-allow outbound traffic`,
    };
  }

  const script =
    `Remove-NetFirewallRule -Group '${GROUP}' -ErrorAction SilentlyContinue; ` +
    `Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Allow`;
  try {
    const result = await powershell(runner, script);
    if (result.code !== 0) {
      return {
        name,
        status: 'failed',
        detail: `powershell exited ${String(result.code)}: ${result.stderr.trim()}`,
        manual: FIREWALL_MANUAL,
      };
    }
    return {
      name,
      status: 'repaired',
      detail: `removed ${String(found.rules)} rules from the ${GROUP} group`,
    };
  } catch (err) {
    return { name, status: 'failed', detail: message(err), manual: FIREWALL_MANUAL };
  }
}

/**
 * What Cloak has left on the firewall, or null if that cannot be read.
 *
 * Asked before anything is changed, for two reasons. It lets the report
 * distinguish "there was nothing here" from "I removed what was here", which is
 * the difference between a tool you can run to check and one you can only run to
 * fix. And the outbound default matters as much as the rules: a machine with
 * zero Cloak rules and a Block default is a machine with no internet, which is
 * the worst state Cloak can leave and the one a half-finished restore produces.
 */
async function probeFirewall(
  runner: CommandRunner,
): Promise<{ rules: number; blocking: boolean } | null> {
  try {
    const result = await powershell(
      runner,
      `$r = @(Get-NetFirewallRule -Group '${GROUP}' -ErrorAction SilentlyContinue); ` +
        `$p = (Get-NetFirewallProfile -Profile Domain,Private,Public | ` +
        `ForEach-Object { $_.DefaultOutboundAction }) -join ','; ` +
        `Write-Output "$($r.Count)|$p"`,
    );
    if (result.code !== 0) return null;
    const [count, actions] = result.stdout.trim().split('|');
    return {
      rules: Number.parseInt(count ?? '0', 10) || 0,
      blocking: (actions ?? '').includes('Block'),
    };
  } catch {
    return null;
  }
}

function powershell(runner: CommandRunner, script: string) {
  return runner.run('powershell', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    script,
  ]);
}

/**
 * DNS, which cannot be repaired by pattern.
 *
 * There is no marker on a DNS setting saying Cloak put it there, and no way to
 * find out what was configured before. Guessing "set it to automatic" would be
 * wrong for anyone on a corporate network or a VPN, and silently wrong. So when
 * the journal is gone this reports and stops, which is the difference between a
 * recovery tool and a reset button.
 */
function dnsStep(ctx: {
  outstandingInJournal: boolean;
  journalFound: boolean;
  touched: boolean;
}): RecoveryStep {
  const { outstandingInJournal, journalFound, touched } = ctx;
  const name = 'DNS settings';
  if (journalFound && !outstandingInJournal) {
    return { name, status: 'clean', detail: 'the journal records no outstanding change' };
  }
  if (!journalFound && !touched) {
    return {
      name,
      status: 'clean',
      detail: 'nothing else on this machine shows Cloak changed anything',
    };
  }
  if (!journalFound) {
    return {
      name,
      status: 'needs-attention',
      detail:
        'no journal, so Cloak cannot tell whether it changed your DNS, or what to. ' +
        'Check it by hand — if it was already automatic, nothing needs doing.',
      manual: DNS_MANUAL,
    };
  }
  return {
    name,
    status: 'needs-attention',
    detail:
      'the journal records an outstanding DNS change; restore it from the values in it',
    manual: DNS_MANUAL,
  };
}

/**
 * Private browsing (VM finding B42), which, unlike DNS, the journal can put
 * back exactly: it holds each policy value as it was before the block.
 *
 * This step must run before the journal is cleared below, or the record of
 * those values would be lost and private browsing left switched off.
 */
async function privateBrowsingStep(ctx: {
  runner: CommandRunner;
  journal: EnforcementJournal;
  outstandingInJournal: boolean;
  journalFound: boolean;
  touched: boolean;
  dryRun: boolean;
}): Promise<RecoveryStep> {
  const name = 'private browsing';
  if (!ctx.outstandingInJournal) {
    if (!ctx.journalFound && ctx.touched) {
      return {
        name,
        status: 'needs-attention',
        detail:
          'no journal, so Cloak cannot tell whether it turned private browsing off. ' +
          'If InPrivate or Incognito is unavailable, remove the policy values by hand.',
        manual: PRIVATE_BROWSING_MANUAL,
      };
    }
    return { name, status: 'clean', detail: 'the journal records no outstanding change' };
  }
  if (ctx.dryRun) {
    return {
      name,
      status: 'needs-attention',
      detail:
        'would put the private-browsing policy values back as the journal records them',
    };
  }
  try {
    await new IncognitoEnforcer({ runner: ctx.runner, journal: ctx.journal }).restore();
    return {
      name,
      status: 'repaired',
      detail: 'private-browsing policy values put back as they were before the block',
    };
  } catch (err) {
    return {
      name,
      status: 'failed',
      detail: message(err),
      manual: PRIVATE_BROWSING_MANUAL,
    };
  }
}

/**
 * Task Manager and the hidden Settings pages, put back from the journal.
 *
 * Like private browsing, these are registry values with no marker saying
 * Cloak wrote them, so without the journal this reports rather than guesses.
 */
async function hardeningStep(ctx: {
  runner: CommandRunner;
  files: FileStore;
  journal: EnforcementJournal;
  tempDir: string;
  outstandingInJournal: boolean;
  journalFound: boolean;
  touched: boolean;
  dryRun: boolean;
}): Promise<RecoveryStep> {
  const name = 'Task Manager and Settings pages';
  if (!ctx.outstandingInJournal) {
    if (!ctx.journalFound && ctx.touched) {
      return {
        name,
        status: 'needs-attention',
        detail:
          'no journal, so Cloak cannot tell whether it blocked Task Manager. ' +
          'If Task Manager will not open, remove the policy values by hand.',
        manual: HARDENING_MANUAL,
      };
    }
    return { name, status: 'clean', detail: 'the journal records no outstanding change' };
  }
  if (ctx.dryRun) {
    return {
      name,
      status: 'needs-attention',
      detail: 'would put Task Manager and the Settings pages back as the journal records them',
    };
  }
  try {
    await new HardeningEnforcer({
      runner: ctx.runner,
      files: ctx.files,
      journal: ctx.journal,
      tempDir: ctx.tempDir,
    }).restore();
    return {
      name,
      status: 'repaired',
      detail: 'Task Manager and the Settings pages put back as they were before the session',
    };
  } catch (err) {
    return { name, status: 'failed', detail: message(err), manual: HARDENING_MANUAL };
  }
}

/** How many lines of the journal are entries this tool can act on. */
function countEntries(raw: string): number {
  let n = 0;
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === 'object' && 'adapter' in parsed) n++;
    } catch {
      /* a torn line at the tail is expected; the machine can lose power mid-append */
    }
  }
  return n;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Local join, so this module pulls in nothing it does not need. */
function join(dir: string, name: string): string {
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

/** Renders a report as the text the tool prints. */
export function formatReport(report: RecoveryReport): string {
  const mark = (s: StepStatus): string =>
    s === 'clean'
      ? '  ok '
      : s === 'repaired'
        ? ' fixed'
        : s === 'failed'
          ? ' FAIL'
          : ' NOTE';

  const lines = ['', 'Cloak recovery', ''];
  const foundSomething = report.steps.some((s) => s.status !== 'clean');
  if (!report.journalFound && foundSomething) {
    lines.push(
      'No enforcement journal was found. Working from what can be identified on',
      'the machine itself. This handles the hosts file and the firewall rules;',
      'DNS is reported but not changed, because nothing records what it was.',
      '',
    );
  }
  for (const step of report.steps) {
    lines.push(`${mark(step.status)}  ${step.name}: ${step.detail}`);
    if (step.manual !== undefined) lines.push(`        by hand: ${step.manual}`);
  }
  lines.push('');
  lines.push(
    report.clean
      ? 'Nothing known to be left on this machine.'
      : 'Some things could not be put back. See the notes above.',
  );
  lines.push('');
  return lines.join('\n');
}
