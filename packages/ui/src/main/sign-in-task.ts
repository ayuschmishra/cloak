/**
 * Opening Cloak when you sign in to Windows — Cold Turkey's "launch the
 * interface on Windows startup".
 *
 * A Scheduled Task, not the `Run` registry key Electron's
 * `app.setLoginItemSettings` writes. The installed `Cloak.exe` needs
 * administrator rights (it has to read the service's key; it relaunches itself
 * elevated, see `index.ts`), and Windows silently skips elevated programs at sign-in — the switch
 * would look on and never do anything. A task with a logon trigger and
 * `HighestAvailable` is the documented way to start an elevated program at
 * sign-in without a UAC prompt, and it is the same mechanism the installer
 * already uses for the service (`core/src/install/scheduled-task.ts`).
 *
 * The blocks never depend on this: the service starts at boot on its own task.
 * This only brings the window — and with it the tray and notifications — back.
 *
 * Shelled out through an injected runner so the exact `schtasks` command lines
 * are tested here and only their execution needs Windows.
 */

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type Run = (command: string, args: readonly string[]) => Promise<RunResult>;

export interface SignInTaskSpec {
  /** The installed `Cloak.exe`. */
  readonly exePath: string;
  /**
   * `DOMAIN\user` of the person signing in. Read from the elevated process's
   * own environment, which is the same account for an administrator approving
   * their own prompt. A standard user elevated with someone else's
   * credentials would register it for that other account — the one honest
   * limit of doing this from an elevated window.
   */
  readonly userId: string;
  readonly args: readonly string[];
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * The task definition: at this user's sign-in, elevated, interactive.
 *
 * Two Task Scheduler defaults are overridden on purpose, because each would
 * break an interface quietly: a 72-hour `ExecutionTimeLimit` that would kill
 * the window three days in, and `DisallowStartIfOnBatteries`, which would skip
 * every sign-in on a laptop running on battery. `Priority` 4 is normal
 * priority; the default 7 runs a program below normal, which is right for a
 * background job and wrong for a window.
 */
export function signInTaskXml(spec: SignInTaskSpec): string {
  const user = xmlEscape(spec.userId);
  const args =
    spec.args.length === 0
      ? ''
      : `\n      <Arguments>${xmlEscape(spec.args.join(' '))}</Arguments>`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Opens the Cloak window when you sign in. Your blocks do not depend on it.</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>${user}</UserId>
    </LogonTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${user}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(spec.exePath)}</Command>${args}
    </Exec>
  </Actions>
</Task>`;
}

/** Windows says a missing task two ways depending on the build; both mean "not there". */
const NOT_FOUND = /cannot find|does not exist/i;

/**
 * One account's sign-in task. The name comes from `signInTaskName` in
 * `@cloak/shared`, which the uninstaller matches on to remove them all.
 */
export class SignInTask {
  readonly #name: string;
  readonly #run: Run;
  readonly #writeTemp: (contents: string) => string;
  readonly #removeTemp: (path: string) => void;

  constructor(options: {
    /** This account's task name — `signInTaskName(userId)`. */
    readonly name: string;
    readonly run: Run;
    /** Writes the definition somewhere `schtasks` can read it, returning the path. */
    readonly writeTemp: (contents: string) => string;
    readonly removeTemp: (path: string) => void;
  }) {
    this.#name = options.name;
    this.#run = options.run;
    this.#writeTemp = options.writeTemp;
    this.#removeTemp = options.removeTemp;
  }

  async registered(): Promise<boolean> {
    const r = await this.#run('schtasks', ['/query', '/tn', this.#name]);
    return r.code === 0;
  }

  /** Creates or replaces the task. */
  async register(spec: SignInTaskSpec): Promise<void> {
    const path = this.#writeTemp(signInTaskXml(spec));
    try {
      const r = await this.#run('schtasks', [
        '/create',
        '/tn',
        this.#name,
        '/xml',
        path,
        '/f',
      ]);
      if (r.code !== 0) {
        throw new Error(
          `Windows refused the sign-in task: ${r.stderr.trim() || r.stdout.trim() || `exit ${String(r.code)}`}`,
        );
      }
    } finally {
      try {
        this.#removeTemp(path);
      } catch {
        /* a leftover temp file is not worth failing over */
      }
    }
  }

  /** Removes the task. Removing one that is not there is success. */
  async unregister(): Promise<void> {
    const r = await this.#run('schtasks', ['/delete', '/tn', this.#name, '/f']);
    if (r.code !== 0 && !NOT_FOUND.test(`${r.stderr} ${r.stdout}`)) {
      throw new Error(
        `Windows refused to remove the sign-in task: ${r.stderr.trim() || r.stdout.trim()}`,
      );
    }
  }
}
