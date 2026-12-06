/**
 * Matching a window by its title (parity plan phase 15) — Cold Turkey's
 * "Add window title".
 *
 * A pattern is matched against the whole window title with `*` standing for any
 * run of characters (including none), case-insensitively, exactly as Cold
 * Turkey describes it: "Window titles are not case-sensitive. Use * as a
 * wildcard to represent any text." So `*YouTube*` matches any title containing
 * "YouTube", and a bare `Steam` matches only a window titled exactly "Steam".
 *
 * Pure, and it decides nothing about safety: whether a matched window may
 * actually be acted on is the enforcing adapter's call, which checks the owning
 * process against the protected list first (`protected-processes.ts`). This
 * only answers "does the title match".
 */

/** A pattern that only ever matches everything — a bare `*`, `**`, `* *`, blank. */
export function isUsableTitlePattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (trimmed === '') return false;
  // Something other than `*` and spaces must remain, or it matches every window.
  return trimmed.replace(/[*\s]/g, '') !== '';
}

const ESCAPE = /[.*+?^${}()|[\]\\]/g;

/** Turns one title pattern into a whole-string, case-insensitive regex, or null if unusable. */
export function compileTitlePattern(pattern: string): RegExp | null {
  if (!isUsableTitlePattern(pattern)) return null;
  const body = pattern
    .trim()
    .split('*')
    .map((part) => part.replace(ESCAPE, '\\$&'))
    .join('.*');
  return new RegExp(`^${body}$`, 'i');
}

/** A set of patterns compiled once, so a sweep does not recompile per window. */
export class CompiledTitleRules {
  readonly #patterns: readonly RegExp[];
  readonly invalidPatterns: readonly string[];

  private constructor(patterns: RegExp[], invalid: string[]) {
    this.#patterns = Object.freeze(patterns);
    this.invalidPatterns = Object.freeze(invalid);
  }

  static compile(patterns: readonly string[]): CompiledTitleRules {
    const compiled: RegExp[] = [];
    const invalid: string[] = [];
    for (const p of patterns) {
      const re = compileTitlePattern(p);
      if (re === null) invalid.push(p);
      else compiled.push(re);
    }
    return new CompiledTitleRules(compiled, invalid);
  }

  /** Does any usable pattern match this title? A blank title never matches. */
  matches(title: string): boolean {
    const t = title.trim();
    if (t === '') return false;
    return this.#patterns.some((re) => re.test(t));
  }
}

/** Convenience for a one-off check against a raw pattern list. */
export function matchesWindowTitle(title: string, patterns: readonly string[]): boolean {
  return CompiledTitleRules.compile(patterns).matches(title);
}
