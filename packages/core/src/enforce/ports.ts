import { spawn } from 'node:child_process';
import { CloakError } from '@cloak/shared';
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import process from 'node:process';

/**
 * The seam between the enforcers and the machine.
 *
 * Every adapter below this line is written against these three ports and never
 * calls `spawn` or `fs` itself. That is what makes phase 4 testable at all: the
 * exact `netsh` and `reg` command lines are asserted on Linux against a fake,
 * and only their execution needs Windows. It also means a mistake shows up as a
 * failed assertion on a wrong argument rather than as a firewall rule nobody
 * noticed until a user's machine was in a state they could not get out of.
 */

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandRunner {
  run(command: string, args: readonly string[]): Promise<CommandResult>;
}

/** Files the enforcers read and write — the hosts file, and backups of it. */
export interface FileStore {
  read(path: string): string | null;
  write(path: string, contents: string): void;
  exists(path: string): boolean;
  /**
   * Removes a file, and says nothing if it was not there.
   *
   * Tearing state down by writing an empty string leaves an artifact behind, and
   * phase 14 compares the machine byte for byte against how it was found. The
   * absent-path case is deliberately not an error: every caller is cleaning up,
   * often on a path it is not certain exists, and a throw there would turn
   * successful teardown into a failure.
   */
  delete(path: string): void;
}

export class RealCommandRunner implements CommandRunner {
  readonly #timeoutMs: number;

  constructor(timeoutMs = 20_000) {
    this.#timeoutMs = timeoutMs;
  }

  async run(command: string, args: readonly string[]): Promise<CommandResult> {
    return new Promise<CommandResult>((resolve) => {
      // No shell. Every argument is passed as its own argv entry, so a domain or
      // path containing a quote, space or ampersand cannot become part of the
      // command — which matters when the strings come from a user's allowlist.
      const child = spawn(command, [...args], { shell: false, windowsHide: true });
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => {
        child.kill();
        resolve({
          code: -1,
          stdout,
          stderr: `${stderr}\ntimed out after ${String(this.#timeoutMs)}ms`,
        });
      }, this.#timeoutMs);
      timer.unref?.();

      child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()));
      child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({ code: -1, stdout, stderr: `${stderr}${err.message}` });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, stdout, stderr });
      });
    });
  }
}

export class RealFileStore implements FileStore {
  read(path: string): string | null {
    if (!existsSync(path)) return null;
    return readFileSync(path, 'utf8');
  }

  write(path: string, contents: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents, 'utf8');
  }

  exists(path: string): boolean {
    return existsSync(path);
  }

  delete(path: string): void {
    // `force` covers the path that vanished between the check and the unlink,
    // which on Windows is not hypothetical: an antivirus scanner holding the
    // file is enough.
    rmSync(path, { force: true });
  }
}

// ── test doubles ────────────────────────────────────────────────────────────

export interface RecordedCommand {
  readonly command: string;
  readonly args: readonly string[];
}

/**
 * Records what would have been run, and answers with whatever the test scripted.
 *
 * `commandLines()` renders each call the way it would appear in a terminal, which
 * is what the golden snapshots compare — a snapshot of an argv array is unreadable
 * in a diff, and unreadable snapshots get re-blessed without being looked at.
 */
export class FakeCommandRunner implements CommandRunner {
  readonly calls: RecordedCommand[] = [];
  #responses = new Map<string, CommandResult>();
  #default: CommandResult = { code: 0, stdout: '', stderr: '' };
  /** Substrings that should make a matching command fail. */
  readonly failWhen: string[] = [];

  /** Scripts a reply for any command line containing `match`. */
  reply(match: string, result: Partial<CommandResult>): void {
    this.#responses.set(match, { ...this.#default, ...result });
  }

  setDefault(result: Partial<CommandResult>): void {
    this.#default = { code: 0, stdout: '', stderr: '', ...result };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async run(command: string, args: readonly string[]): Promise<CommandResult> {
    this.calls.push({ command, args: [...args] });
    const line = `${command} ${args.join(' ')}`;
    for (const needle of this.failWhen) {
      if (line.includes(needle))
        return { code: 1, stdout: '', stderr: `failed: ${needle}` };
    }
    for (const [match, result] of this.#responses) {
      if (line.includes(match)) return result;
    }
    return this.#default;
  }

  commandLines(): string[] {
    return this.calls.map((c) => `${c.command} ${c.args.join(' ')}`);
  }

  /** Command lines whose text contains `needle`. */
  matching(needle: string): string[] {
    return this.commandLines().filter((l) => l.includes(needle));
  }

  clear(): void {
    this.calls.length = 0;
  }
}

/** An in-memory filesystem, so hosts-file tests never touch a real one. */
export class FakeFileStore implements FileStore {
  readonly files = new Map<string, string>();
  /** Paths that must never be written; a write to one throws. */
  readonly readOnly = new Set<string>();

  constructor(seed: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(seed)) this.files.set(k, v);
  }

  read(path: string): string | null {
    return this.files.get(path) ?? null;
  }

  write(path: string, contents: string): void {
    if (this.readOnly.has(path)) throw new Error(`EACCES: ${path} is read-only`);
    this.files.set(path, contents);
  }

  exists(path: string): boolean {
    return this.files.has(path);
  }

  delete(path: string): void {
    if (this.readOnly.has(path)) throw new Error(`EACCES: ${path} is read-only`);
    this.files.delete(path);
  }
}

/**
 * Throws when a command that had to work did not.
 *
 * Fail closed — design rule R4. A `netsh add rule` that quietly returned 1 left
 * the session reporting itself locked with nothing enforcing it, which is the
 * single worst state this product can be in: the user believes they are
 * protected and they are not.
 */
export function mustSucceed(result: CommandResult, what: string): void {
  if (result.code === 0) return;
  const detail = (result.stderr.trim() || result.stdout.trim()).split('\n')[0] ?? '';
  throw new CloakError(
    'E_ENFORCE_FAILED',
    `Could not ${what}${detail === '' ? '' : `: ${detail}`}`,
  );
}

/** Where Windows keeps the hosts file, honouring a redirected system root. */
export function defaultHostsPath(): string {
  const root = process.env['SystemRoot'] ?? 'C:\\Windows';
  return `${root}\\System32\\drivers\\etc\\hosts`;
}
