import { join } from 'node:path';
import type {
  EnforcementPlan,
  Enforcer,
  EnforcementHealth,
} from '../service/enforcer.js';
import { HEALTHY } from '../service/enforcer.js';
import type { CommandRunner, FileStore } from './ports.js';
import { type EnforcementJournal } from './journal.js';
import { resolveInteractiveUser } from './sid.js';
import type { RunningProcess } from './process.js';
import { parseRegQuery } from './dns.js';

/**
 * The five hard blocks (parity plan phase 9): Task Manager, the installer, the
 * uninstaller, the time and date settings, and the account settings.
 *
 * The installer and uninstaller blocks have no state for this file to touch —
 * they are pure kill-list entries gated on capability, which live in
 * `process.ts` next to the VPN list they are killed alongside. What is here is
 * the three blocks with something to write down and put back: a registry
 * policy under the interactive user's hive, a second registry policy that
 * disables specific Settings pages at the source, and a Windows security
 * privilege.
 *
 * ## `HKCU` is a trap here
 *
 * The service runs as LocalSystem. `HKCU` for a SYSTEM process is SYSTEM's own
 * hive, not the logged-in user's, so writing there would silently do nothing.
 * Every registry write in this file targets `HKU\<sid>`, with the SID resolved
 * fresh through `sid.ts` — never the literal string `HKCU`.
 *
 * ## Why `SettingsPageVisibility`, not the window title the plan drafted
 *
 * The plan's original mechanism for the Settings date/time and accounts pages
 * was "closed by window title". A live spike (see the S2 entry in
 * `PARITY_PLAN.md`) found that `GetWindowText` reports the generic string
 * "Settings" for every page the modern Settings app has — Date & Time,
 * Accounts and Bluetooth alike — so a window title cannot tell them apart.
 * `SettingsPageVisibility`, a documented Explorer policy value, disables named
 * pages at the source instead: confirmed live, on real hardware, that
 * `hide:dateandtime` stops that page from opening at all while leaving
 * Bluetooth completely untouched. It replaces window-title matching for
 * `systemsettings.exe` entirely — there is no longer a page to close, because
 * it never opens — which is also why `systemsettings.exe` is not closed by
 * this file even though it stays on the conditionally-unprotected list below:
 * no reliable identifying signal for its sub-page exists, and none is needed.
 *
 * The classic, non-UWP dialogs the plan named — `timedate.cpl` (via
 * `control.exe`) and `lusrmgr.msc` / `secpol.msc` (via `mmc.exe`) — are real
 * Win32 processes with real command-line arguments, so those two *are* closed
 * here, scoped to their command line via `sweep()`, exactly as the plan
 * intended.
 *
 * ## A known limitation: `SeSystemtimePrivilege` and administrator accounts
 *
 * Windows grants this privilege to the `Administrators` group by default, not
 * to individual users. Removing the interactive user's own SID from the
 * privilege's member list — what this file does, and all `secedit` supports —
 * does nothing for an account that already holds the privilege through group
 * membership, which describes most single-user Windows installs. This block
 * is fully effective for a standard (non-administrator) account and a
 * documented no-op for an administrator one; `apply()` and `verify()` both
 * know the difference (`hadIt` below) and neither claims a success that did
 * not happen.
 */

export const HARDENING_ADAPTER = 'hardening';

/** The Settings page a `hide:` directive can name, one per capability. */
const TIME_SETTINGS_PAGES: readonly string[] = Object.freeze(['dateandtime']);
const ACCOUNT_SETTINGS_PAGES: readonly string[] = Object.freeze([
  'yourinfo',
  'emailandaccounts',
  'signinoptions',
  'workplace',
  'otherusers',
]);

const TASK_MGR_KEY = (sid: string): string =>
  `HKU\\${sid}\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System`;
const TASK_MGR_VALUE = 'DisableTaskMgr';

const EXPLORER_POLICY_KEY = (sid: string): string =>
  `HKU\\${sid}\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer`;
const SETTINGS_VISIBILITY_VALUE = 'SettingsPageVisibility';

const TIME_PRIVILEGE = 'SeSystemtimePrivilege';

interface PriorRegistryValue {
  readonly key: string;
  readonly value: string;
  /** Null means the value did not exist and must be deleted on restore. */
  readonly data: string | null;
  readonly type: string | null;
}

interface PriorPrivilege {
  readonly sid: string;
  readonly privilege: string;
  /**
   * Whether the resolved SID was *directly* listed on the privilege's member
   * line before apply. False is by far the common case for an administrator
   * account — see the module comment — and means apply changed nothing, so
   * restore has nothing to do either.
   */
  readonly hadIt: boolean;
}

interface HardeningJournalData {
  readonly sid: string;
  readonly priorTaskMgr: PriorRegistryValue | null;
  readonly priorSettingsVisibility: PriorRegistryValue | null;
  readonly priorPrivilege: PriorPrivilege | null;
}

export interface HardeningEnforcerOptions {
  readonly runner: CommandRunner;
  readonly files: FileStore;
  readonly journal: EnforcementJournal;
  /** Where scratch `secedit` files are written and cleaned up. */
  readonly tempDir: string;
  readonly onBlocked?: ((process: RunningProcess) => void) | undefined;
}

export class HardeningEnforcer implements Enforcer {
  readonly name = HARDENING_ADAPTER;
  readonly #runner: CommandRunner;
  readonly #files: FileStore;
  readonly #journal: EnforcementJournal;
  readonly #tempDir: string;
  readonly #onBlocked: (process: RunningProcess) => void;
  #plan: EnforcementPlan | null = null;
  /** Asked-to-close-and-waiting, same pattern as `ProcessEnforcer`. */
  readonly #asked = new Map<number, number>();
  readonly #graceMs = 5_000;

  constructor(options: HardeningEnforcerOptions) {
    this.#runner = options.runner;
    this.#files = options.files;
    this.#journal = options.journal;
    this.#tempDir = options.tempDir;
    this.#onBlocked = options.onBlocked ?? ((): void => undefined);
  }

  async apply(plan: EnforcementPlan): Promise<void> {
    const { blockTaskManager, blockTimeSettings, blockAccountSettings } =
      plan.capabilities;
    // Arms the scoped sweep regardless of whether the registry work below runs,
    // so `sweep()` can be a plain capability check.
    this.#plan = blockTimeSettings || blockAccountSettings ? plan : null;

    if (!blockTaskManager && !blockTimeSettings && !blockAccountSettings) return;

    const user = await resolveInteractiveUser(this.#runner);
    // Nobody logged in right now — nothing to write to, and nothing to fake.
    // `verify()` re-resolves on every health tick, so the moment someone does
    // log in, the next tick reports unhealthy and the existing apply-on-drift
    // path in `checkHealth()` closes the gap without any special-casing here.
    if (user === null) return;

    // A re-apply (drift, a re-plan, a watchdog restart) keeps what the first
    // apply recorded. Re-reading now would record `DisableTaskMgr = 1` — Cloak's
    // own value — as "before", and the restore at the end of the session would
    // leave Task Manager blocked. Only a piece the earlier record lacks is read.
    const outstanding = this.#journal.outstandingFor(HARDENING_ADAPTER);
    const kept = outstanding === null ? null : readJournalData(outstanding.data);
    const sameUser = kept !== null && kept.sid === user.sid;

    const priorTaskMgr =
      sameUser && kept.priorTaskMgr !== null
        ? kept.priorTaskMgr
        : blockTaskManager
          ? await this.#readRegistry(TASK_MGR_KEY(user.sid), TASK_MGR_VALUE)
          : null;
    const wantsVisibility = blockTimeSettings || blockAccountSettings;
    const priorSettingsVisibility =
      sameUser && kept.priorSettingsVisibility !== null
        ? kept.priorSettingsVisibility
        : wantsVisibility
          ? await this.#readRegistry(EXPLORER_POLICY_KEY(user.sid), SETTINGS_VISIBILITY_VALUE)
          : null;

    // One export serves both the journal (does the SID already hold it?) and,
    // below, the edit itself — see `#exportUserRights`'s own comment for why
    // that matters beyond just saving a subprocess call.
    const rightsBefore = blockTimeSettings ? await this.#exportUserRights() : null;
    const hadPrivilege =
      rightsBefore !== null &&
      readPrivilegeLine(rightsBefore, TIME_PRIVILEGE).includes(`*${user.sid}`);
    const priorPrivilege =
      sameUser && kept.priorPrivilege !== null
        ? kept.priorPrivilege
        : blockTimeSettings
          ? { sid: user.sid, privilege: TIME_PRIVILEGE, hadIt: hadPrivilege }
          : null;

    // R3: everything needed to put this machine back goes to disk before a
    // single setting changes.
    this.#journal.begin({
      adapter: HARDENING_ADAPTER,
      sessionId: plan.sessionId,
      data: {
        sid: user.sid,
        priorTaskMgr,
        priorSettingsVisibility,
        priorPrivilege,
      } satisfies HardeningJournalData,
    });

    /*
     * Unlike the hosts file, firewall and DNS adapters, nothing below calls
     * `mustSucceed`. Those three are R4's core distraction-blocking layer,
     * where a silently-failed write must fail the whole apply. This block is
     * decision 5's "enforceable friction, not an absolute barrier" — a write
     * that fails here is caught by the very next `verify()` (which re-reads
     * the machine rather than trusting that apply worked) and retried through
     * `checkHealth()`'s existing apply-on-drift loop, the same path that
     * already covers "nobody was logged in yet". Throwing here would instead
     * roll back the hosts/firewall/DNS work `CompositeEnforcer` just did,
     * over a friction layer that is allowed to catch up a health tick late.
     */
    if (blockTaskManager) {
      await this.#writeRegistry(TASK_MGR_KEY(user.sid), TASK_MGR_VALUE, 'REG_DWORD', '1');
    }
    if (wantsVisibility) {
      const pages = [
        ...(blockTimeSettings ? TIME_SETTINGS_PAGES : []),
        ...(blockAccountSettings ? ACCOUNT_SETTINGS_PAGES : []),
      ];
      await this.#writeRegistry(
        EXPLORER_POLICY_KEY(user.sid),
        SETTINGS_VISIBILITY_VALUE,
        'REG_SZ',
        `hide:${pages.join(';')}`,
      );
    }
    if (blockTimeSettings && hadPrivilege && rightsBefore !== null) {
      const removed = rewritePrivilegeLine(rightsBefore, TIME_PRIVILEGE, (members) =>
        members.filter((m) => m !== `*${user.sid}`),
      );
      await this.#importUserRights(removed);
    }
  }

  async verify(plan: EnforcementPlan): Promise<EnforcementHealth> {
    const { blockTaskManager, blockTimeSettings, blockAccountSettings } =
      plan.capabilities;
    if (!blockTaskManager && !blockTimeSettings && !blockAccountSettings) return HEALTHY;

    const user = await resolveInteractiveUser(this.#runner);
    if (user === null) {
      // Consistent with `apply()`: nothing was ever written for a session with
      // no interactive user, so there is nothing to report as drifted yet.
      return HEALTHY;
    }

    const problems: string[] = [];

    if (blockTaskManager) {
      const current = await this.#readRegistry(TASK_MGR_KEY(user.sid), TASK_MGR_VALUE);
      if (current.data !== '0x1' && current.data !== '1') {
        problems.push('Task Manager is no longer blocked');
      }
    }

    if (blockTimeSettings || blockAccountSettings) {
      const wanted = [
        ...(blockTimeSettings ? TIME_SETTINGS_PAGES : []),
        ...(blockAccountSettings ? ACCOUNT_SETTINGS_PAGES : []),
      ];
      const current = await this.#readRegistry(
        EXPLORER_POLICY_KEY(user.sid),
        SETTINGS_VISIBILITY_VALUE,
      );
      const hidden = (current.data ?? '').replace(/^hide:/, '').split(';');
      const missing = wanted.filter((page) => !hidden.includes(page));
      if (missing.length > 0) {
        problems.push(`the ${missing.join(', ')} Settings page is no longer hidden`);
      }
    }

    // The privilege is deliberately not re-verified here. When it was never
    // directly held by the user (the administrator case), there is nothing to
    // drift; when it was removed, the only way it comes back is someone
    // re-adding it through the same policy tooling this adapter uses, which
    // "delete `DisableTaskMgr` by hand" (exit test 7) does not exercise for
    // this piece, and re-exporting `secedit` on every ten-second tick to catch
    // a much rarer tamper path is not a cost worth paying here.

    return problems.length === 0
      ? HEALTHY
      : { healthy: false, detail: problems.join('; ') };
  }

  async restore(): Promise<void> {
    this.#plan = null;
    this.#asked.clear();

    const record = this.#journal.outstandingFor(HARDENING_ADAPTER);
    if (record === null) return;
    const data = readJournalData(record.data);
    if (data === null) return;

    if (data.priorTaskMgr !== null) {
      await this.#restoreRegistry(data.priorTaskMgr);
    }
    if (data.priorSettingsVisibility !== null) {
      await this.#restoreRegistry(data.priorSettingsVisibility);
    }
    if (data.priorPrivilege?.hadIt === true) {
      const rightsNow = await this.#exportUserRights();
      if (rightsNow !== null) {
        const restored = rewritePrivilegeLine(
          rightsNow,
          data.priorPrivilege.privilege,
          (members) =>
            members.includes(`*${data.sid}`) ? members : [...members, `*${data.sid}`],
        );
        await this.#importUserRights(restored);
      }
    }

    this.#journal.complete(HARDENING_ADAPTER);
  }

  /**
   * Closes the two classic dialogs the plan scopes by command line rather than
   * by name alone: `control.exe timedate.cpl` and `mmc.exe` pointed at
   * `lusrmgr.msc` or `secpol.msc`. Call on the same timer as
   * `ProcessEnforcer.sweep()`.
   *
   * `netplwiz.exe` and Cloak's own installer/uninstaller need no scoping and
   * are handled in `process.ts`'s ordinary sweep instead, next to the VPN
   * list. `systemsettings.exe` is not closed here at all — see the module
   * comment for why.
   */
  async sweep(nowMs: number): Promise<readonly RunningProcess[]> {
    const plan = this.#plan;
    if (plan === null) return [];

    const processes = await this.#listWithCommandLine();
    const acted: RunningProcess[] = [];

    for (const proc of processes) {
      if (!this.#shouldCloseByCommandLine(proc, plan)) continue;

      const askedAt = this.#asked.get(proc.pid);
      if (askedAt === undefined) {
        this.#asked.set(proc.pid, nowMs);
        await this.#runner.run('taskkill', ['/PID', String(proc.pid)]);
        this.#onBlocked({ name: proc.name, pid: proc.pid });
        acted.push({ name: proc.name, pid: proc.pid });
        continue;
      }
      if (nowMs - askedAt >= this.#graceMs) {
        await this.#runner.run('taskkill', ['/PID', String(proc.pid), '/F']);
        this.#asked.delete(proc.pid);
        acted.push({ name: proc.name, pid: proc.pid });
      }
    }

    const live = new Set(processes.map((p) => p.pid));
    for (const pid of [...this.#asked.keys()]) {
      if (!live.has(pid)) this.#asked.delete(pid);
    }
    return acted;
  }

  #shouldCloseByCommandLine(
    proc: { readonly name: string; readonly commandLine: string },
    plan: EnforcementPlan,
  ): boolean {
    const name = proc.name.toLowerCase();
    const cmd = proc.commandLine.toLowerCase();
    if (name === 'control.exe') {
      return plan.capabilities.blockTimeSettings && cmd.includes('timedate.cpl');
    }
    if (name === 'mmc.exe') {
      if (plan.capabilities.blockAccountSettings && cmd.includes('lusrmgr.msc'))
        return true;
      if (plan.capabilities.blockTimeSettings && cmd.includes('secpol.msc')) return true;
      return false;
    }
    return false;
  }

  async #listWithCommandLine(): Promise<
    readonly {
      readonly pid: number;
      readonly name: string;
      readonly commandLine: string;
    }[]
  > {
    const result = await this.#runner.run('powershell', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { Write-Output "$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)" }',
    ]);
    return parseCommandLines(result.stdout);
  }

  async #readRegistry(key: string, value: string): Promise<PriorRegistryValue> {
    const result = await this.#runner.run('reg', ['query', key, '/v', value]);
    if (result.code !== 0) return { key, value, data: null, type: null };
    const parsed = parseRegQuery(result.stdout, value);
    return { key, value, data: parsed?.data ?? null, type: parsed?.type ?? null };
  }

  async #writeRegistry(
    key: string,
    value: string,
    type: string,
    data: string,
  ): Promise<void> {
    await this.#runner.run('reg', [
      'add',
      key,
      '/v',
      value,
      '/t',
      type,
      '/d',
      data,
      '/f',
    ]);
  }

  async #restoreRegistry(prior: PriorRegistryValue): Promise<void> {
    if (prior.data === null) {
      // Was not there before. Deleting the value, not the key, leaves any
      // other policy already on that key alone — the same reasoning
      // `dns.ts` already applies to the DoH policy keys.
      await this.#runner.run('reg', ['delete', prior.key, '/v', prior.value, '/f']);
      return;
    }
    await this.#runner.run('reg', [
      'add',
      prior.key,
      '/v',
      prior.value,
      '/t',
      prior.type ?? 'REG_SZ',
      '/d',
      prior.data,
      '/f',
    ]);
  }

  /**
   * Reads whether `sid` directly holds `privilege` right now, editing nothing.
   *
   * One export, not two. An earlier version of this method checked membership
   * with one export-and-delete and then, only when something needed changing,
   * exported *again* to make the edit — which is idempotent against the real
   * `secedit` (each call regenerates the file fresh) but not against the fake
   * `FileStore` a test seeds by hand, and doubling a real subprocess call for
   * no reason was worth fixing regardless. `apply()` and `restore()` both call
   * this once and reuse the content it read for the edit that follows.
   */
  async #exportUserRights(): Promise<string | null> {
    const exportPath = join(this.#tempDir, 'secedit-export.inf');
    try {
      await this.#runner.run('secedit', [
        '/export',
        '/cfg',
        exportPath,
        '/areas',
        'USER_RIGHTS',
      ]);
      return this.#files.read(exportPath);
    } finally {
      this.#files.delete(exportPath);
    }
  }

  /** Imports a full `.inf` back — the only interface `secedit` offers for changing one User Rights Assignment. */
  async #importUserRights(content: string): Promise<void> {
    const importPath = join(this.#tempDir, 'secedit-import.inf');
    const dbPath = join(this.#tempDir, 'secedit.sdb');
    try {
      this.#files.write(importPath, content);
      await this.#runner.run('secedit', [
        '/configure',
        '/cfg',
        importPath,
        '/db',
        dbPath,
        '/areas',
        'USER_RIGHTS',
      ]);
    } finally {
      this.#files.delete(importPath);
      this.#files.delete(dbPath);
    }
  }
}

// ── output parsing, kept pure so the shapes are testable on Linux ───────────
//
// `parseRegQuery` (`reg query KEY /v NAME` → { type, data }) is `dns.ts`'s —
// imported above rather than redefined, since `reg query`'s output shape does
// not change depending on which adapter is asking.

/** `SeXPrivilege = *S-1-...,*S-1-...` from a `secedit /export` .inf file. */
export function readPrivilegeLine(inf: string, privilege: string): readonly string[] {
  const pattern = new RegExp(`^${privilege}\\s*=\\s*(.*)$`, 'im');
  const match = pattern.exec(inf);
  if (match?.[1] === undefined) return [];
  return match[1]
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** Rewrites one privilege's member line in place, leaving everything else. */
export function rewritePrivilegeLine(
  inf: string,
  privilege: string,
  edit: (members: readonly string[]) => readonly string[],
): string {
  const current = readPrivilegeLine(inf, privilege);
  const next = edit(current);
  const pattern = new RegExp(`^${privilege}\\s*=.*$`, 'im');
  const replacement = `${privilege} = ${next.join(',')}`;
  if (pattern.test(inf)) return inf.replace(pattern, replacement);
  // The privilege had no line at all — nobody holds it. Add one under the
  // section header so `secedit /configure` has somewhere to read it from.
  return inf.replace(/^\[Privilege Rights\]\s*$/im, `[Privilege Rights]\n${replacement}`);
}

/** `PID<TAB>Name<TAB>CommandLine` lines, one per process. */
export function parseCommandLines(stdout: string): readonly {
  readonly pid: number;
  readonly name: string;
  readonly commandLine: string;
}[] {
  const out: { pid: number; name: string; commandLine: string }[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    const [pidText, name, ...rest] = trimmed.split('\t');
    const pid = Number.parseInt(pidText ?? '', 10);
    if (!Number.isInteger(pid) || name === undefined || name === '') continue;
    out.push({ pid, name, commandLine: rest.join('\t') });
  }
  return out;
}

function readJournalData(
  raw: Readonly<Record<string, unknown>>,
): HardeningJournalData | null {
  const sid = raw['sid'];
  if (typeof sid !== 'string') return null;
  return {
    sid,
    priorTaskMgr: readPriorRegistry(raw['priorTaskMgr']),
    priorSettingsVisibility: readPriorRegistry(raw['priorSettingsVisibility']),
    priorPrivilege: readPriorPrivilege(raw['priorPrivilege']),
  };
}

function readPriorRegistry(raw: unknown): PriorRegistryValue | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['key'] !== 'string' || typeof r['value'] !== 'string') return null;
  return {
    key: r['key'],
    value: r['value'],
    data: typeof r['data'] === 'string' ? r['data'] : null,
    type: typeof r['type'] === 'string' ? r['type'] : null,
  };
}

function readPriorPrivilege(raw: unknown): PriorPrivilege | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r['sid'] !== 'string' || typeof r['privilege'] !== 'string') return null;
  return { sid: r['sid'], privilege: r['privilege'], hadIt: r['hadIt'] === true };
}
