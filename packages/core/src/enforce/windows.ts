import { join } from 'node:path';
import process from 'node:process';
import { CompositeEnforcer, type Enforcer } from '../service/enforcer.js';
import { RealCommandRunner, RealFileStore, defaultHostsPath } from './ports.js';
import type { CommandRunner, FileStore } from './ports.js';
import { EnforcementJournal } from './journal.js';
import { HostsEnforcer } from './hosts.js';
import { FirewallEnforcer } from './firewall.js';
import { DnsEnforcer } from './dns.js';
import { IncognitoEnforcer } from './incognito.js';
import { ProcessEnforcer, type RunningProcess } from './process.js';
import { HardeningEnforcer } from './hardening.js';
import { ForegroundTracker } from './foreground.js';
import { InteractiveSessionProbe } from './interactive-sessions.js';
import { WindowGuard } from './window-guard.js';
import { BrowserGuard } from '../service/browser-guard.js';

/**
 * Assembles the Windows enforcement stack.
 *
 * Order matters, and it is the order of least to most disruptive: the hosts file
 * first because it is instant and cheap to undo, then the firewall, then DNS, and
 * the process sweeper last. `CompositeEnforcer` rolls back everything already
 * applied if a later member throws, so a machine that half-applied a policy does
 * not stay half-applied — and the same order run backwards is what restore does.
 */

export interface WindowsEnforcementOptions {
  readonly dataDir: string;
  readonly runner?: CommandRunner | undefined;
  readonly files?: FileStore | undefined;
  readonly hostsPath?: string | undefined;
  readonly endsAtLabel?: (() => string) | undefined;
  readonly onBlockedProcess?: ((process: RunningProcess) => void) | undefined;
}

export interface WindowsEnforcement {
  readonly enforcer: Enforcer;
  readonly journal: EnforcementJournal;
  readonly hosts: HostsEnforcer;
  readonly firewall: FirewallEnforcer;
  readonly dns: DnsEnforcer;
  /** Private browsing off during allowlist blocks (VM finding B42). */
  readonly incognito: IncognitoEnforcer;
  readonly processes: ProcessEnforcer;
  readonly hardening: HardeningEnforcer;
  /**
   * Both process-acting adapters combined onto one timer. `ProcessEnforcer`
   * closes whatever the user's own policy blocks; `HardeningEnforcer` closes
   * the two command-line-scoped dialogs phase 9 adds. Neither knows about the
   * other, so the daemon is wired to this instead of to either alone.
   */
  readonly sweeper: { sweep(nowMs: number): Promise<readonly RunningProcess[]> };
  /**
   * Foreground-app time (parity plan phase 13b). Separate from `sweeper` above:
   * that combines two adapters that both *act* on the process list; this one
   * only *reads* who has focus, and belongs on its own timer for the reason
   * `daemon.ts`'s `foreground` option doc comment gives.
   */
  readonly foreground: ForegroundTracker;
  /** Minimises or closes windows by title or action (parity plan phase 15). */
  readonly windowGuard: WindowGuard;
  /**
   * Closes a browser that can't be policed during an allowlist block (no
   * extension heard from, or a browser Cloak has no extension for). Without
   * it the daemon has no second line behind the hosts file, and allowlist
   * blocks are open to any browser (VM finding B41).
   */
  readonly browserGuard: BrowserGuard;
  /**
   * Which sessions have a desktop signed in, for starting a session at sign-in
   * or wake. Reads the process list and changes nothing — not an enforcer.
   */
  readonly interactiveSessions: () => Promise<readonly number[] | null>;
}

export function createWindowsEnforcement(
  options: WindowsEnforcementOptions,
): WindowsEnforcement {
  const runner = options.runner ?? new RealCommandRunner();
  const files = options.files ?? new RealFileStore();
  const journal = new EnforcementJournal(
    files,
    join(options.dataDir, 'enforcement.journal'),
  );

  const hosts = new HostsEnforcer({
    files,
    runner,
    journal,
    hostsPath: options.hostsPath ?? defaultHostsPath(),
    backupPath: join(options.dataDir, 'hosts.backup'),
    endsAtLabel: options.endsAtLabel,
  });
  const firewall = new FirewallEnforcer({ runner, journal });
  const dns = new DnsEnforcer({ runner, journal });
  const incognito = new IncognitoEnforcer({ runner, journal });
  const processes = new ProcessEnforcer({ runner, onBlocked: options.onBlockedProcess });
  const hardening = new HardeningEnforcer({
    runner,
    files,
    journal,
    tempDir: options.dataDir,
    onBlocked: options.onBlockedProcess,
  });
  const foreground = new ForegroundTracker({ runner });
  const desktops = new InteractiveSessionProbe({ runner });
  const windowGuard = new WindowGuard({ runner, onActed: options.onBlockedProcess });
  const browserGuard = new BrowserGuard({ runner });

  return {
    // The window guard is last, after the process sweeper: both act on what is
    // running, and neither journals, so order only decides who acts first within
    // one apply — the guard minimising after the sweeper has had its pass.
    enforcer: new CompositeEnforcer([
      hosts,
      firewall,
      dns,
      incognito,
      processes,
      hardening,
      windowGuard,
    ]),
    journal,
    hosts,
    firewall,
    dns,
    incognito,
    processes,
    hardening,
    sweeper: {
      sweep: async (nowMs: number): Promise<readonly RunningProcess[]> => [
        ...(await processes.sweep(nowMs)),
        ...(await hardening.sweep(nowMs)),
        ...(await windowGuard.sweep()),
      ],
    },
    foreground,
    windowGuard,
    browserGuard,
    interactiveSessions: () => desktops.sessions(),
  };
}

/**
 * Undoes anything a previous run left behind, using only the journal.
 *
 * This is the path taken when the service starts and finds outstanding records —
 * the machine rebooted mid-session, the process was killed, the installer is
 * removing Cloak. It deliberately does not need a session, a policy, or any
 * in-memory state: everything required to reverse a mutation was written down
 * before that mutation happened, which is the entire reason for design rule R3.
 */
export async function restoreFromJournal(
  enforcement: WindowsEnforcement,
): Promise<readonly string[]> {
  const outstanding = enforcement.journal.outstanding();
  if (outstanding.length === 0) return [];

  const reversed: string[] = [];
  const byName = new Map<string, Enforcer>([
    [enforcement.hosts.name, enforcement.hosts],
    [enforcement.firewall.name, enforcement.firewall],
    [enforcement.dns.name, enforcement.dns],
    [enforcement.incognito.name, enforcement.incognito],
    [enforcement.processes.name, enforcement.processes],
    [enforcement.hardening.name, enforcement.hardening],
  ]);

  for (const record of outstanding) {
    const adapter = byName.get(record.adapter);
    if (adapter === undefined) continue;
    // One adapter refusing to restore must not strand the others; the whole point
    // of this path is to get as much of the machine back as possible.
    try {
      await adapter.restore();
      reversed.push(record.adapter);
    } catch {
      /* reported by the caller's health check */
    }
  }
  return reversed;
}

/**
 * What the shipped service should enforce with, decided by platform.
 *
 * This exists as its own function, tested, because of what it is fixing: the
 * `cloak-core` entry point constructed its `Daemon` without an enforcer, so the
 * default `NoopEnforcer` was used and **the shipped service enforced nothing at
 * all**. Sessions started, the countdown ran, the interface reported the machine
 * locked, and no host was ever sunk. Nothing caught it because every enforcement
 * test — including the real-machine gate — built `createWindowsEnforcement`
 * itself rather than asking the product what it uses.
 *
 * So the wiring is a decision with a name and a test on it, rather than an
 * argument someone can forget to pass.
 */
export function enforcementFor(options: {
  readonly platform: NodeJS.Platform;
  readonly dataDir: string;
  readonly runner?: CommandRunner | undefined;
  readonly files?: FileStore | undefined;
  readonly onBlockedProcess?: ((process: RunningProcess) => void) | undefined;
}): WindowsEnforcement | null {
  if (options.platform !== 'win32') return null;
  return createWindowsEnforcement({
    dataDir: options.dataDir,
    ...(options.runner === undefined ? {} : { runner: options.runner }),
    ...(options.files === undefined ? {} : { files: options.files }),
    ...(options.onBlockedProcess === undefined
      ? {}
      : { onBlockedProcess: options.onBlockedProcess }),
  });
}

/** True when this build can actually enforce anything on the current machine. */
export function canEnforce(): boolean {
  return process.platform === 'win32';
}
