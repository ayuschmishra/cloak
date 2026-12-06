/**
 * Per-site and per-app time (parity plan phase 13).
 *
 * A `HistoryEntry` (`types/stats.ts`) says how long a *session* ran and how it
 * ended. It says nothing about where the time inside it actually went — which
 * this file is for. The two are deliberately separate stores (see
 * `core/src/store/activity-store.ts`'s own doc comment for why) and deliberately
 * separate types: an `ActivityEntry` is a single dwell on one site or one
 * application, dozens of which make up a single session's `focusedMs`.
 *
 * ## What this tracks, and what it does not
 *
 * **Session-scoped.** Nothing here is recorded outside a locked session — Cloak
 * has no notion of always-on monitoring anywhere else (enforcement, breaks, the
 * sweeper are all gated on the session being active), and a general browsing
 * history logger is a different, much larger privacy footprint than "where did
 * my focus time go" needs. See `SessionEngine.recordActivity`.
 *
 * **Host-level, not per-URL.** `target` is a hostname (`"reddit.com"`) for a
 * site or a process basename (`"discord.exe"`) for an app — the same
 * granularity the rest of the product already reasons about a site at
 * (`BlockedAttempt.target`, the hosts-file layer). No path, no query string:
 * those can carry content the blocking layer never needed to know either, and
 * "time on reddit.com" already answers the question this feature exists for.
 *
 * **Foreground-only for apps.** `kind: 'app'` entries are the process that had
 * the user's actual window focus, polled the same way `kind: 'site'` entries
 * come from the tab that had the browser's focus — an app merely *running* in
 * the background is not "where the time went". See `core/src/enforce/foreground.ts`.
 *
 * Everything is framed the way `types/stats.ts` already is (blueprint §22):
 * counts and durations, never a target, a score, or a color.
 */

export type ActivityKind = 'site' | 'app';

export interface ActivityEntry {
  readonly kind: ActivityKind;
  /** The session this happened during — every entry belongs to exactly one. */
  readonly sessionId: string;
  /** A hostname for `'site'`, a process basename for `'app'`. */
  readonly target: string;
  readonly startedAtWallClock: number;
  readonly endedAtWallClock: number;
  /** Always `false` for `kind: 'app'` — incognito is a browser-tab concept. */
  readonly incognito: boolean;
}

/** How long an entry lasted. Floors at zero — a clock anomaly must not go negative. */
export function durationOf(entry: ActivityEntry): number {
  return Math.max(0, entry.endedAtWallClock - entry.startedAtWallClock);
}

export interface TargetTotal {
  readonly target: string;
  readonly totalMs: number;
  /** How many separate dwells made up the total — a session switching tabs a lot is visible here. */
  readonly visits: number;
}

/**
 * Total time per target, for one `kind`, sorted by time descending.
 *
 * `sinceWallClock` filters by when an entry *started* — consistent with how
 * `types/stats.ts` buckets a session on the day it started, not the day it
 * ended, for the same reason: a dwell that happens to straddle the cutoff is
 * counted once, on the side its own beginning belongs to, rather than split
 * into an invented fraction.
 *
 * `untilWallClock` is the matching exclusive end, so "last week" is
 * `[since, until)` with no dwell counted in two ranges.
 */
export function topTargets(
  entries: readonly ActivityEntry[],
  kind: ActivityKind,
  options: {
    readonly sinceWallClock?: number;
    readonly untilWallClock?: number;
    readonly limit?: number;
  } = {},
): readonly TargetTotal[] {
  const since = options.sinceWallClock ?? 0;
  const until = options.untilWallClock ?? Number.POSITIVE_INFINITY;
  const totals = new Map<string, { totalMs: number; visits: number }>();
  for (const entry of entries) {
    if (entry.kind !== kind) continue;
    if (entry.startedAtWallClock < since || entry.startedAtWallClock >= until) continue;
    const existing = totals.get(entry.target) ?? { totalMs: 0, visits: 0 };
    totals.set(entry.target, {
      totalMs: existing.totalMs + durationOf(entry),
      visits: existing.visits + 1,
    });
  }
  const out = [...totals.entries()]
    .map(([target, t]) => ({ target, totalMs: t.totalMs, visits: t.visits }))
    .sort((a, b) => b.totalMs - a.totalMs || a.target.localeCompare(b.target));
  return options.limit === undefined ? out : out.slice(0, Math.max(0, options.limit));
}

/**
 * Entries whose target contains `keyword`, case-insensitively, most recent first.
 *
 * A blank or whitespace-only keyword matches nothing rather than everything —
 * "search" is not a way to ask for the full list, which `topTargets` already
 * answers more usefully.
 */
export function searchActivity(
  entries: readonly ActivityEntry[],
  keyword: string,
  options: { readonly limit?: number } = {},
): readonly ActivityEntry[] {
  const needle = keyword.trim().toLowerCase();
  if (needle === '') return [];
  const matches = entries
    .filter((e) => e.target.toLowerCase().includes(needle))
    .sort((a, b) => b.startedAtWallClock - a.startedAtWallClock);
  return options.limit === undefined
    ? matches
    : matches.slice(0, Math.max(0, options.limit));
}

/** A dwell in progress — what `advanceDwell` opens and closes. */
export interface ActiveDwell {
  /** Identifies "the same thing" across two checks — a tab id; unused (pass 0) for apps. */
  readonly id: number;
  readonly target: string;
  readonly startedAtWallClock: number;
  readonly incognito: boolean;
}

export interface DwellReport {
  readonly target: string;
  readonly startedAtWallClock: number;
  readonly endedAtWallClock: number;
  readonly incognito: boolean;
}

/**
 * Closes out the current dwell and opens a new one, if what has the user's
 * attention actually changed.
 *
 * Shared by the extension's tab-focus tracking (`packages/extension/src/
 * activity.ts`) and the core's foreground-app tracking (`core/src/enforce/
 * foreground.ts`) — both are "what is in focus right now, and how long has
 * it been," differing only in what identifies "the same thing" (a tab id
 * plus its host; a bare process name, `id` always 0) and in where `next`
 * comes from. Pure, so both sides test the one rule — do not end and
 * immediately restart the same dwell for an event that changed nothing —
 * once rather than twice.
 */
export function advanceDwell(
  current: ActiveDwell | null,
  next: {
    readonly id: number;
    readonly target: string;
    readonly incognito: boolean;
  } | null,
  nowWallClock: number,
): { readonly completed: DwellReport | null; readonly current: ActiveDwell | null } {
  const unchanged =
    current !== null &&
    next !== null &&
    current.id === next.id &&
    current.target === next.target;
  if (unchanged) return { completed: null, current };

  const completed: DwellReport | null =
    current === null
      ? null
      : {
          target: current.target,
          startedAtWallClock: current.startedAtWallClock,
          endedAtWallClock: nowWallClock,
          incognito: current.incognito,
        };

  const started: ActiveDwell | null =
    next === null
      ? null
      : {
          id: next.id,
          target: next.target,
          startedAtWallClock: nowWallClock,
          incognito: next.incognito,
        };

  return { completed, current: started };
}

/** Reads an unknown value back into an `ActivityEntry`, or null if the shape is wrong. */
export function parseActivityEntry(value: unknown): ActivityEntry | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v['kind'] !== 'site' && v['kind'] !== 'app') return null;
  if (typeof v['sessionId'] !== 'string' || v['sessionId'] === '') return null;
  if (typeof v['target'] !== 'string' || v['target'] === '') return null;
  if (
    typeof v['startedAtWallClock'] !== 'number' ||
    !Number.isFinite(v['startedAtWallClock'])
  ) {
    return null;
  }
  if (
    typeof v['endedAtWallClock'] !== 'number' ||
    !Number.isFinite(v['endedAtWallClock'])
  ) {
    return null;
  }
  return {
    kind: v['kind'],
    sessionId: v['sessionId'],
    target: v['target'],
    startedAtWallClock: v['startedAtWallClock'],
    endedAtWallClock: v['endedAtWallClock'],
    // Always false for an app entry, whatever a hand-edited file claims —
    // incognito describes a browser tab, and an app entry never came from one.
    incognito: v['kind'] === 'site' && v['incognito'] === true,
  };
}
