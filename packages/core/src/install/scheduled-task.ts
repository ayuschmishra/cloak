import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { CloakError } from '@cloak/shared';
import { mustSucceed, type CommandRunner } from '../enforce/ports.js';

/**
 * Keeps `cloak-watchdog` — and, as its child, `cloak-core` — running across
 * reboots as SYSTEM.
 *
 * Not a Windows Service. The Service Control Manager requires a process to
 * call `StartServiceCtrlDispatcher` and answer its control protocol; a plain
 * Node executable has no way to do that without a native addon, so a bare
 * `sc create` pointed at a SEA-compiled `.exe` would pass on Windows exactly
 * once — SCM would give up waiting for the handshake, log Error 1053, and
 * kill it. A Scheduled Task has no such requirement: Task Scheduler just
 * launches a process at boot and watches whether it is still running, which
 * is all either binary here needs. No third-party service-wrapper binary
 * (WinSW and friends exist for exactly this reason), no native code — this
 * is `schtasks.exe`, shelled out to via `CommandRunner`, the same pattern
 * `firewall.ts`/`dns.ts`/`hardening.ts` already use for everything else
 * Windows-native.
 *
 * Only one task is ever registered in production — `cloak-watchdog`, which
 * spawns `cloak-core` itself (`watchdog/src/main.ts`'s existing `Supervisor`)
 * — not two. `supervisor.ts`'s own doc comment says it is "used both ways
 * round: the watchdog supervises the core, and the core supervises the
 * watchdog," but nothing in `packages/core` actually constructs a second
 * `Supervisor` pointed at the watchdog; the only real `new Supervisor(...)`
 * call site is the watchdog's own. This task's `RestartOnFailure` setting is
 * what actually provides that second direction — if the whole process tree
 * dies (not just one half of it, which the in-process `Supervisor` already
 * covers), Task Scheduler restarts `cloak-watchdog`, which re-spawns
 * `cloak-core` as it always does.
 *
 * `ExecutionTimeLimit` is set to `PT0S` (no limit) deliberately — Task
 * Scheduler's *default* time limit for a task with none specified is 72
 * hours, which would silently kill a background process meant to run
 * indefinitely. This is exactly the kind of Windows default that reads fine
 * until a real machine hits it days later, so the builder pins it rather
 * than relying on Task Scheduler's own default staying suitable forever.
 */

export interface ScheduledTaskSpec {
  readonly name: string;
  readonly description: string;
  readonly command: string;
  readonly args?: readonly string[] | undefined;
  /** Minutes between restart attempts if the task's process exits. */
  readonly restartIntervalMinutes?: number | undefined;
  /** How many times Task Scheduler retries before giving up. */
  readonly restartCount?: number | undefined;
}

/** Escapes a value for inclusion in Task Scheduler's XML task definition. */
function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Quotes and joins argv for the `<Arguments>` element, the way a shell would. */
function joinArgs(args: readonly string[]): string {
  return args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
}

/**
 * The Task Scheduler XML for a spec — run at boot, as SYSTEM, elevated, with
 * no execution time limit, restarting on failure.
 */
export function taskDefinitionXml(spec: ScheduledTaskSpec): string {
  const restartMinutes = spec.restartIntervalMinutes ?? 1;
  const restartCount = spec.restartCount ?? 3;
  const argsElement =
    spec.args !== undefined && spec.args.length > 0
      ? `\n      <Arguments>${xmlEscape(joinArgs(spec.args))}</Arguments>`
      : '';
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>${xmlEscape(spec.description)}</Description>
  </RegistrationInfo>
  <Triggers>
    <BootTrigger>
      <Enabled>true</Enabled>
    </BootTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>SYSTEM</UserId>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure>
      <Interval>PT${String(restartMinutes)}M</Interval>
      <Count>${String(restartCount)}</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(spec.command)}</Command>${argsElement}
    </Exec>
  </Actions>
</Task>`;
}

export function createTaskArgs(name: string, xmlPath: string): readonly string[] {
  return ['/create', '/tn', name, '/xml', xmlPath, '/f'];
}

export function runTaskArgs(name: string): readonly string[] {
  return ['/run', '/tn', name];
}

export function endTaskArgs(name: string): readonly string[] {
  return ['/end', '/tn', name];
}

export function deleteTaskArgs(name: string): readonly string[] {
  return ['/delete', '/tn', name, '/f'];
}

export function queryTaskArgs(name: string): readonly string[] {
  return ['/query', '/tn', name, '/fo', 'list'];
}

/**
 * Reads `schtasks /query /fo list`'s `Status:` line.
 *
 * Keyed on the literal English word, unlike `parseServiceState` would have
 * to be for `sc query` (see that module's own reasoning) — `schtasks.exe`'s
 * `/fo list` output has no numeric status code to key on instead, only this
 * word. Both this project's install and its check scripts run on the same
 * en-US-provisioned Windows image every other real-machine check already
 * assumes (see `docs/HANDOFF.md`), so this is a real, accepted limitation
 * rather than an oversight.
 */
export function parseTaskStatus(stdout: string): 'running' | 'ready' | 'unknown' {
  const line = /^Status:\s*(.+)$/im.exec(stdout)?.[1]?.trim().toLowerCase();
  if (line === undefined) return 'unknown';
  if (line.includes('running')) return 'running';
  if (line.includes('ready')) return 'ready';
  return 'unknown';
}

export class ScheduledTaskInstaller {
  readonly #runner: CommandRunner;

  constructor(runner: CommandRunner) {
    this.#runner = runner;
  }

  /** Registers the task and starts it immediately, so install needs no reboot. */
  async install(spec: ScheduledTaskSpec): Promise<void> {
    const xmlPath = join(tmpdir(), `cloak-task-${randomUUID()}.xml`);
    // UTF-16LE with a BOM: the encoding the XML declaration above claims, and
    // what `schtasks /xml` actually expects — handing it UTF-8 text produces
    // a parse failure that says nothing about encoding at all. Node's
    // 'utf16le' never writes a BOM itself, so it is prepended here; without
    // it schtasks says "The task XML is malformed" (VM test X60/X61).
    writeFileSync(xmlPath, `\ufeff${taskDefinitionXml(spec)}`, { encoding: 'utf16le' });
    try {
      mustSucceed(
        await this.#runner.run('schtasks', createTaskArgs(spec.name, xmlPath)),
        `register the ${spec.name} scheduled task`,
      );
    } finally {
      try {
        unlinkSync(xmlPath);
      } catch {
        /* a leftover temp file is not worth failing the install over */
      }
    }
    mustSucceed(
      await this.#runner.run('schtasks', runTaskArgs(spec.name)),
      `start the ${spec.name} scheduled task`,
    );
  }

  /** Ends the running instance, if any, and deletes the task. Idempotent. */
  async uninstall(name: string): Promise<void> {
    // Ending a task that is not running is a normal outcome here, not a
    // failure — the machine may already be stopped, or never started this
    // session. `schtasks /end` on a non-running task exits non-zero either
    // way, so this deliberately does not use `mustSucceed` for it.
    await this.#runner.run('schtasks', endTaskArgs(name));
    const result = await this.#runner.run('schtasks', deleteTaskArgs(name));
    if (result.code !== 0 && !/cannot find/i.test(result.stderr)) {
      throw new CloakError(
        'E_ENFORCE_FAILED',
        `Could not remove the ${name} scheduled task: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    }
  }
}
