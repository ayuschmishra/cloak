import type { CommandRunner } from './ports.js';

/**
 * Which Windows sessions have someone signed in to a desktop right now.
 *
 * A signed-in desktop is an `explorer.exe` in that session, so this asks
 * `tasklist` for exactly that process and reads the session number each copy
 * runs in. A number that was not there a moment ago is a sign-in
 * (`session/autostart-watcher.ts` decides that); a number that goes away is a
 * sign-out.
 *
 * `tasklist`, not PowerShell, for the same reason `process.ts` uses it: one
 * small process with machine-readable CSV and no script host. And it only runs
 * while "start a session when I sign in" is switched on — an install that has
 * not asked for it never spawns anything for this.
 */

/**
 * The session numbers in `tasklist /FI "IMAGENAME eq explorer.exe" /FO CSV /NH`.
 *
 * Columns are image name, PID, session name, session number, memory. With no
 * match, Windows prints an `INFO:` line instead of a row, which has no quoted
 * fields and so yields nothing.
 */
export function parseExplorerSessions(stdout: string): readonly number[] {
  const sessions = new Set<number>();
  for (const line of stdout.split(/\r?\n/)) {
    const fields = line.trim().match(/"([^"]*)"/g);
    if (fields === null || fields.length < 4) continue;
    const name = fields[0]?.slice(1, -1).toLowerCase();
    const session = Number.parseInt(fields[3]?.slice(1, -1) ?? '', 10);
    if (name === 'explorer.exe' && Number.isInteger(session) && session >= 0) {
      sessions.add(session);
    }
  }
  return [...sessions].sort((a, b) => a - b);
}

export class InteractiveSessionProbe {
  readonly #runner: CommandRunner;

  constructor(options: { readonly runner: CommandRunner }) {
    this.#runner = options.runner;
  }

  /** Null when Windows could not be asked — "unknown", never "nobody is signed in". */
  async sessions(): Promise<readonly number[] | null> {
    try {
      const r = await this.#runner.run('tasklist', [
        '/FI',
        'IMAGENAME eq explorer.exe',
        '/FO',
        'CSV',
        '/NH',
      ]);
      return r.code === 0 ? parseExplorerSessions(r.stdout) : null;
    } catch {
      return null;
    }
  }
}
