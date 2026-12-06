/**
 * Reading and writing a plain-text list of applications — Cold Turkey's app
 * list import/export, in a simple one-per-line form Cloak can round-trip.
 *
 * Each line is an executable name (`discord.exe`), a full path, or a folder
 * path ending in `\` (which the app matcher already treats as "everything in
 * this folder"). Blank lines and `#` comments are ignored.
 */

export interface AppListParse {
  readonly entries: readonly string[];
  /** Lines that did not look like an executable or a path, so the user can be told. */
  readonly skipped: number;
}

/** True for an executable name, a path, or a folder path. */
function looksLikeApp(line: string): boolean {
  return /[\\/]/.test(line) || /^[a-z]:/i.test(line) || /\.exe$/i.test(line);
}

export function parseAppList(text: string): AppListParse {
  const byKey = new Map<string, string>();
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/["']/g, '');
    if (line === '' || line.startsWith('#')) continue;
    if (!looksLikeApp(line)) {
      skipped++;
      continue;
    }
    const key = line.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, line);
  }
  return { entries: [...byKey.values()], skipped };
}

/** Folds imported entries into an existing list, case-insensitively. */
export function mergeApps(
  existing: readonly string[],
  incoming: readonly string[],
): { next: readonly string[]; added: number } {
  const seen = new Set(existing.map((e) => e.toLowerCase()));
  const next = [...existing];
  for (const e of incoming) {
    if (seen.has(e.toLowerCase())) continue;
    seen.add(e.toLowerCase());
    next.push(e);
  }
  return { next, added: next.length - existing.length };
}

export function appListText(entries: readonly string[]): string {
  return entries.length === 0 ? '' : `${entries.join('\r\n')}\r\n`;
}
