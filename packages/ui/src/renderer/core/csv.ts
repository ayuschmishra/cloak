import type { ActivityEntry, HistoryEntry } from '@cloak/shared';
import { parseActivityEntry } from '@cloak/shared';

/** One CSV field, quoted when it has to be. Also defuses spreadsheet formula injection. */
export function csvField(value: string | number | boolean): string {
  let s = String(value);
  // A leading = + - @ makes Excel treat the cell as a formula; profile names are user text.
  if (/^[=+\-@\t\r]/.test(s) && typeof value === 'string') s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(
  header: readonly string[],
  rows: readonly (readonly (string | number | boolean)[])[],
): string {
  return [header, ...rows].map((r) => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

export function historyCsv(entries: readonly HistoryEntry[]): string {
  return toCsv(
    [
      'Profile',
      'Outcome',
      'Started',
      'Ended',
      'Focused minutes',
      'Planned minutes',
      'Blocked',
    ],
    entries.map((h) => [
      h.profileName,
      h.outcome,
      new Date(h.startedAtWallClock).toISOString(),
      new Date(h.endedAtWallClock).toISOString(),
      Math.round(h.focusedMs / 60_000),
      Math.round(h.plannedMs / 60_000),
      h.blockedAttempts,
    ]),
  );
}

/**
 * One row per stretch of time on a website or app — the detail behind the
 * totals, the way Cold Turkey's statistics export is. Times are ISO 8601 so a
 * spreadsheet sorts them; minutes are rounded to one decimal place.
 */
export function activityCsv(entries: readonly ActivityEntry[]): string {
  return toCsv(
    ['Kind', 'Website or app', 'Started', 'Ended', 'Minutes', 'Incognito'],
    [...entries]
      .sort((a, b) => a.startedAtWallClock - b.startedAtWallClock)
      .map((e) => [
        e.kind === 'site' ? 'Website' : 'App',
        e.target,
        new Date(e.startedAtWallClock).toISOString(),
        new Date(e.endedAtWallClock).toISOString(),
        Math.round(Math.max(0, e.endedAtWallClock - e.startedAtWallClock) / 6_000) / 10,
        e.incognito ? 'yes' : 'no',
      ]),
  );
}

/**
 * The entries in an `activity.export` file that started in `[from, until)`.
 * Shape-checked with the same parser the service reads its own log with, so a
 * damaged export yields fewer rows rather than a broken spreadsheet.
 */
export function activityInRange(
  exportContents: string,
  fromWallClock: number,
  untilWallClock: number,
): readonly ActivityEntry[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(exportContents);
  } catch {
    return [];
  }
  const raw = (parsed as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((e) => parseActivityEntry(e))
    .filter(
      (e): e is ActivityEntry =>
        e !== null &&
        e.startedAtWallClock >= fromWallClock &&
        e.startedAtWallClock < untilWallClock,
    );
}

/** Hands the text to the user as a file. Renderer-only; nothing leaves the machine. */
export function downloadText(filename: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
