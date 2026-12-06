import type { CommandRunner } from './ports.js';

/**
 * Turns an executable name into the absolute path Windows Firewall needs.
 *
 * This exists because of a bug that passed its own tests. Firewall rules were
 * being written as `program=wireguard.exe`, which reads perfectly well and
 * matches nothing: `-Program` takes a path, not a name, so every one of those
 * rules was inert. A snapshot test happily recorded them, and on a real machine
 * they would have blocked precisely nothing while the interface reported the
 * session as protected.
 *
 * Matching by name is genuinely impossible at the firewall layer, so the layers
 * split by what each can actually do:
 *
 *  - **Firewall** works on paths, ports and addresses. It gets rules only for
 *    executables whose path is known.
 *  - **Process sweeper** works on names, and terminates by name regardless of
 *    where the binary lives.
 *
 * ## How a name becomes a path
 *
 * **App Paths first.** `HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths`
 * is the registry key Windows itself consults when you type `msedge` into the Run
 * box, and every installer that wants its application launchable by name writes
 * there — Chrome, Edge, Firefox, Word, Acrobat. It is a single registry read, so
 * it costs about a millisecond.
 *
 * The first version skipped it and went straight to `dir /s /b` across Program
 * Files. That is a recursive scan of tens of thousands of directories per lookup,
 * it exceeded the command timeout, and it failed to find **Edge** — which is
 * installed on every Windows machine in existence. Seven unresolved applications
 * would have spent minutes of a session's start finding nothing. The scan is gone;
 * a name that is neither registered nor on PATH is now reported rather than hunted
 * for, and the user can give a full path instead.
 */

export interface ResolvedExecutables {
  /** Lower-cased executable name to absolute path. */
  readonly paths: ReadonlyMap<string, string>;
  /** Names no path could be found for. */
  readonly unresolved: readonly string[];
}

/**
 * Where Windows records how to launch an application by name.
 *
 * All three views, because they hold different things: 64-bit installers write to
 * the first, 32-bit ones (Edge among them) land under WOW6432Node, and anything
 * installed for one user only — which is Chrome's default — is under HKCU.
 */
const APP_PATHS_KEYS: readonly string[] = Object.freeze([
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths',
]);

export class ExecutableResolver {
  readonly #runner: CommandRunner;
  readonly #cache = new Map<string, string | null>();

  constructor(runner: CommandRunner) {
    this.#runner = runner;
  }

  async resolveAll(names: readonly string[]): Promise<ResolvedExecutables> {
    const paths = new Map<string, string>();
    const unresolved: string[] = [];
    // One entry per name, whichever way it went. The first version only checked
    // `paths`, so a name that failed and appeared in two input lists — an
    // allowlist entry that is also in the browser catalogue — was reported as
    // missing twice.
    const seen = new Set<string>();
    for (const name of names) {
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const found = await this.resolve(name);
      if (found === null) unresolved.push(name);
      else paths.set(key, found);
    }
    return { paths, unresolved };
  }

  async resolve(name: string): Promise<string | null> {
    const key = name.toLowerCase();
    const cached = this.#cache.get(key);
    if (cached !== undefined) return cached;

    // An absolute path was given; take it as-is.
    if (/^[a-z]:\\/i.test(name) || name.startsWith('%')) {
      this.#cache.set(key, name);
      return name;
    }

    const found = (await this.#viaAppPaths(name)) ?? (await this.#viaWhere(name));
    this.#cache.set(key, found);
    return found;
  }

  async #viaAppPaths(name: string): Promise<string | null> {
    for (const root of APP_PATHS_KEYS) {
      // `/ve` reads the key's default value, which is where the full path lives.
      const result = await this.#runner.run('reg', ['query', `${root}\\${name}`, '/ve']);
      if (result.code !== 0) continue;
      const path = parseAppPath(result.stdout);
      if (path !== null) return path;
    }
    return null;
  }

  async #viaWhere(name: string): Promise<string | null> {
    const result = await this.#runner.run('where.exe', [name]);
    if (result.code !== 0) return null;
    return firstPath(result.stdout);
  }
}

/**
 * Pulls the path out of `reg query "…\App Paths\name" /ve`.
 *
 * The value line reads `(Default)    REG_SZ    C:\…\thing.exe`, and the path may
 * be quoted. Splitting on `REG_SZ` rather than on whitespace matters: the name of
 * the value is localised on non-English Windows, and almost every one of these
 * paths contains a space.
 */
export function parseAppPath(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const index = line.indexOf('REG_SZ');
    if (index === -1) continue;
    const value = line
      .slice(index + 'REG_SZ'.length)
      .trim()
      .replace(/^"|"$/g, '');
    if (value !== '') return value;
  }
  return null;
}

/** The first non-empty line that looks like a Windows path. */
export function firstPath(stdout: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (/^[a-z]:\\/i.test(trimmed) || trimmed.startsWith('\\\\')) return trimmed;
  }
  return null;
}
