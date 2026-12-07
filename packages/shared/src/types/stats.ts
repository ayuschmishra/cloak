/**
 * Statistics over the sealed history.
 *
 * Everything here is local-only and derived: the journal is the record, and this
 * file never writes to it. Aggregation is pure so it can be tested against
 * awkward calendars — sessions that run past midnight, weeks that contain a
 * daylight-saving change — without a service, a store or a clock.
 *
 * Two rules decide every number below.
 *
 * **A session counts on the local date it started.** A block that runs 22:30 to
 * 01:30 belongs to the evening it began, not to the small hours it ended in.
 * This is the same rule `occurrenceKey` uses for scheduled windows, and it is
 * chosen over splitting the time across the two days because splitting would
 * mean inventing a number: the journal records how long a session focused, not
 * which minutes of it fell on which side of midnight. An honest whole beats a
 * precise-looking fiction.
 *
 * **A session Cloak failed is not a session the user ended early.** `failed`
 * sessions are counted in the total and in neither bucket. Folding them into
 * `endedEarly` would read back to the user as their own lapse, which is exactly
 * the kind of quiet blame the neutral-language rule exists to prevent.
 */

import { localStampOf } from './schedule.js';
import type { SessionOutcome } from './session.js';

/** Milliseconds in a day, for callers that need the constant. */
export const DAY_MS = 86_400_000;

/**
 * One line of history, as statistics read it.
 *
 * Structurally the subset of the core's `JournalEntry` this module uses. Kept
 * here, in the package with no dependencies, so the aggregation stays pure.
 */
export interface HistoryLine {
  /** Wall clock. For a session record this is when the session ended. */
  readonly at: number;
  readonly event: string;
  readonly detail?: string | undefined;
}

/**
 * The payload `appendHistory` serialises into a session line's `detail`.
 *
 * `startedAt` was added when statistics were built; a line written before that
 * does not carry one. Such a line is bucketed by its end time instead, which is
 * right for every session that did not cross a day boundary and wrong only for
 * the ones that did. It is not worth a schema migration of an append-only file:
 * the alternative is discarding the line, and a slightly misplaced session is a
 * better answer than a missing one.
 */
export interface HistoryDetail {
  readonly focusedMs?: number;
  readonly blockedAttempts?: number;
  readonly clockAnomalies?: number;
  readonly profile?: string;
  readonly startedAt?: number;
  readonly plannedMs?: number;
}

/**
 * Every outcome that has ever been written, not every outcome still writable.
 *
 * `emergency-unlocked` is retired (see `RetiredSessionOutcome`) and must stay in
 * this pattern. Drop it and every pre-phase-8 emergency unlock stops matching,
 * `outcomeOf` returns null for those lines, and they fall out of the weekly
 * totals — history silently rewritten by a regex tidy-up.
 */
const SESSION_EVENT = /^session-(completed|stopped|emergency-unlocked|cancelled|failed)$/;

/** The outcome a history line records, or null if it is not a session record. */
export function outcomeOf(line: HistoryLine): SessionOutcome | null {
  const m = SESSION_EVENT.exec(line.event);
  return m === null ? null : (m[1] as SessionOutcome);
}

/** Parses a history line's detail, tolerating anything that is not the shape. */
export function detailOf(line: HistoryLine): HistoryDetail {
  if (line.detail === undefined) return {};
  try {
    const parsed: unknown = JSON.parse(line.detail);
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * When the session on this line started, in wall clock.
 *
 * Falls back to the end time for lines written before `startedAt` was recorded.
 */
export function startedAtOf(line: HistoryLine): number {
  const { startedAt } = detailOf(line);
  return typeof startedAt === 'number' && Number.isFinite(startedAt)
    ? startedAt
    : line.at;
}

/**
 * The day a week begins on, numbered as `Date.getDay()` numbers it: Sunday is
 * 0, Monday 1, Saturday 6. The three a person might mean — Cold Turkey offers
 * the same three — and Monday, ISO 8601's choice, is the default everywhere a
 * caller does not say.
 */
export type FirstDayOfWeek = 0 | 1 | 6;

/** In the order a settings screen lists them. */
export const FIRST_DAYS_OF_WEEK: readonly FirstDayOfWeek[] = Object.freeze([6, 0, 1]);

export function isFirstDayOfWeek(value: unknown): value is FirstDayOfWeek {
  return value === 0 || value === 1 || value === 6;
}

/**
 * Local midnight on the first day of the week containing `wallClock`.
 *
 * Built by stepping whole local days rather than subtracting milliseconds, so a
 * week containing a daylight-saving change is still seven days long. Subtracting
 * `n * DAY_MS` would land an hour out on one side of the change and could cross
 * into the wrong day.
 */
export function weekStartOf(wallClock: number, firstDay: FirstDayOfWeek = 1): number {
  const d = new Date(wallClock);
  d.setHours(0, 0, 0, 0);
  // getDay(): 0 = Sunday. How many days back the week began: with Monday first,
  // Sunday is six days into the week; with Sunday first, it is the first day.
  const back = (d.getDay() - firstDay + 7) % 7;
  d.setDate(d.getDate() - back);
  // setDate can cross a DST boundary and leave the clock at 23:00 or 01:00.
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The local midnight starting the day `days` after `weekStart`. */
function dayStart(weekStart: number, days: number): number {
  const d = new Date(weekStart);
  d.setDate(d.getDate() + days);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Which day of the week `wallClock` falls on, or null if it is outside it.
 *
 * Compares local calendar dates rather than millisecond ranges, so the answer
 * does not shift when a day in the week is 23 or 25 hours long.
 */
export function dayIndexInWeek(weekStart: number, wallClock: number): number | null {
  const target = localStampOf(wallClock).date;
  for (let i = 0; i < 7; i++) {
    if (localStampOf(dayStart(weekStart, i)).date === target) return i;
  }
  return null;
}

/**
 * One finished session, as the history list shows it.
 *
 * Deliberately not a `SessionRecord`: that carries the whole frozen policy, and
 * the journal has never stored one. `history.list` used to promise
 * `SessionRecord[]` and return `[]`, which is the same problem in a different
 * shape — a contract the storage could not honour.
 *
 * The emergency reason is not here, and not in the journal. It was free text the
 * user wrote while trying to get out of a session — the unlock asked for one
 * until parity plan phase 8.4 — and keeping it for ever and reading it back to
 * them in a list is a different product from the one the neutral-language rule
 * describes. The *count* of those exits is kept, which is the part that is
 * actually informative, and it is history now: nothing new is written with that
 * outcome, and the 48-hour reset journals as `cancelled`.
 */
export interface HistoryEntry {
  readonly sessionId: string;
  readonly profileName: string;
  readonly outcome: SessionOutcome;
  readonly startedAtWallClock: number;
  readonly endedAtWallClock: number;
  /** Measured monotonically. Excludes break time. */
  readonly focusedMs: number;
  /** What the session was set to run for. Zero when the line predates the field. */
  readonly plannedMs: number;
  readonly blockedAttempts: number;
}

/** Reads one history line as an entry, or null if the line is not a session record. */
export function historyEntryOf(
  line: HistoryLine,
  sessionId: string | null,
): HistoryEntry | null {
  const outcome = outcomeOf(line);
  if (outcome === null) return null;
  const d = detailOf(line);
  const num = (v: unknown): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0;
  return {
    sessionId: sessionId ?? '',
    profileName: typeof d.profile === 'string' ? d.profile : 'Session',
    outcome,
    startedAtWallClock: startedAtOf(line),
    endedAtWallClock: line.at,
    focusedMs: num(d.focusedMs),
    plannedMs: num(d.plannedMs),
    blockedAttempts: num(d.blockedAttempts),
  };
}

export interface WeeklyTotals {
  readonly focusedMs: number;
  readonly sessions: number;
  readonly completed: number;
  readonly endedEarly: number;
  readonly emergencyUnlocks: number;
  readonly blockedAttempts: number;
  /**
   * Seven entries in milliseconds focused, starting on the week's first day —
   * Monday unless the request said otherwise (`aggregateWeek`'s `firstDay`).
   */
  readonly byDay: readonly number[];
}

export const EMPTY_WEEK: WeeklyTotals = Object.freeze({
  focusedMs: 0,
  sessions: 0,
  completed: 0,
  endedEarly: 0,
  emergencyUnlocks: 0,
  blockedAttempts: 0,
  byDay: Object.freeze([0, 0, 0, 0, 0, 0, 0]),
});

/**
 * Totals for the week containing `weekStartWallClock`.
 *
 * The argument is normalised to the start of its week first, so a caller may
 * pass any instant inside the week it wants and does not have to know where
 * weeks begin. `firstDay` says where they begin; Monday when left out.
 */
export function aggregateWeek(
  lines: readonly HistoryLine[],
  weekStartWallClock: number,
  firstDay: FirstDayOfWeek = 1,
): WeeklyTotals {
  const weekStart = weekStartOf(weekStartWallClock, firstDay);
  const byDay = [0, 0, 0, 0, 0, 0, 0];

  let focusedMs = 0;
  let sessions = 0;
  let completed = 0;
  let endedEarly = 0;
  let emergencyUnlocks = 0;
  let blockedAttempts = 0;

  for (const line of lines) {
    const outcome = outcomeOf(line);
    if (outcome === null) continue;

    const day = dayIndexInWeek(weekStart, startedAtOf(line));
    if (day === null) continue;

    const detail = detailOf(line);
    const focused =
      typeof detail.focusedMs === 'number' && Number.isFinite(detail.focusedMs)
        ? Math.max(0, detail.focusedMs)
        : 0;
    const blocked =
      typeof detail.blockedAttempts === 'number' &&
      Number.isFinite(detail.blockedAttempts)
        ? Math.max(0, detail.blockedAttempts)
        : 0;

    sessions++;
    focusedMs += focused;
    blockedAttempts += blocked;
    byDay[day] = (byDay[day] ?? 0) + focused;

    if (outcome === 'completed') completed++;
    else if (outcome === 'failed') {
      // Counted in `sessions` and nowhere else. See the note at the top.
    } else {
      endedEarly++;
      if (outcome === 'emergency-unlocked') emergencyUnlocks++;
    }
  }

  return {
    focusedMs,
    sessions,
    completed,
    endedEarly,
    emergencyUnlocks,
    blockedAttempts,
    byDay: Object.freeze(byDay),
  };
}

// ── any range of days (Cold Turkey parity, batch 4) ─────────────────────────

/** One local day inside a range. */
export interface DayTotal {
  /** Local midnight starting the day. */
  readonly dayStartWallClock: number;
  readonly focusedMs: number;
  readonly sessions: number;
  /** That day's focused time split by profile, most focused first. */
  readonly byProfile: readonly {
    readonly profileName: string;
    readonly focusedMs: number;
  }[];
}

/** One profile's share of a range. */
export interface ProfileTotal {
  readonly profileName: string;
  readonly focusedMs: number;
  readonly sessions: number;
}

/**
 * Totals for a range of whole days — "last month", "these dates" — rather than
 * the one week `aggregateWeek` answers. The same two rules as the rest of this
 * file: a session counts on the local date it started, and a failed session is
 * counted in `sessions` and in neither outcome bucket.
 */
export interface RangeTotals {
  readonly fromWallClock: number;
  readonly untilWallClock: number;
  readonly focusedMs: number;
  readonly sessions: number;
  readonly completed: number;
  readonly endedEarly: number;
  readonly emergencyUnlocks: number;
  readonly blockedAttempts: number;
  /** One entry per local day the range touches, oldest first. */
  readonly byDay: readonly DayTotal[];
  /** Most focused first; ties by name, so the order is stable. */
  readonly byProfile: readonly ProfileTotal[];
}

/** A year and a bit. Longer than any range the interface offers; a cap, not a feature. */
export const MAX_RANGE_DAYS = 400;

/**
 * Totals for every session that *started* in `[fromWallClock, untilWallClock)`.
 *
 * Takes history entries rather than raw journal lines, so the service (which
 * reads them from the journal) and anything holding entries already — the
 * interface's in-memory fake — share one tested implementation. Days are local
 * calendar days, stepped the same DST-safe way `weekStartOf` steps them.
 */
export function aggregateRange(
  entries: readonly HistoryEntry[],
  fromWallClock: number,
  untilWallClock: number,
): RangeTotals {
  const days: {
    dayStartWallClock: number;
    focusedMs: number;
    sessions: number;
    split: Map<string, number>;
  }[] = [];
  const indexOfDate = new Map<string, number>();
  const cursor = new Date(fromWallClock);
  cursor.setHours(0, 0, 0, 0);
  while (cursor.getTime() < untilWallClock && days.length < MAX_RANGE_DAYS) {
    indexOfDate.set(localStampOf(cursor.getTime()).date, days.length);
    days.push({
      dayStartWallClock: cursor.getTime(),
      focusedMs: 0,
      sessions: 0,
      split: new Map(),
    });
    cursor.setDate(cursor.getDate() + 1);
    cursor.setHours(0, 0, 0, 0);
  }

  let focusedMs = 0;
  let sessions = 0;
  let completed = 0;
  let endedEarly = 0;
  let emergencyUnlocks = 0;
  let blockedAttempts = 0;
  const profiles = new Map<string, { focusedMs: number; sessions: number }>();

  for (const e of entries) {
    if (e.startedAtWallClock < fromWallClock || e.startedAtWallClock >= untilWallClock) {
      continue;
    }
    const focused = Math.max(0, e.focusedMs);
    sessions++;
    focusedMs += focused;
    blockedAttempts += Math.max(0, e.blockedAttempts);

    const day = indexOfDate.get(localStampOf(e.startedAtWallClock).date);
    const bucket = day === undefined ? undefined : days[day];
    if (bucket !== undefined) {
      bucket.focusedMs += focused;
      bucket.sessions++;
      bucket.split.set(e.profileName, (bucket.split.get(e.profileName) ?? 0) + focused);
    }

    const p = profiles.get(e.profileName) ?? { focusedMs: 0, sessions: 0 };
    profiles.set(e.profileName, {
      focusedMs: p.focusedMs + focused,
      sessions: p.sessions + 1,
    });

    if (e.outcome === 'completed') completed++;
    else if (e.outcome === 'failed') {
      // Counted in `sessions` and nowhere else. See the note at the top.
    } else {
      endedEarly++;
      if (e.outcome === 'emergency-unlocked') emergencyUnlocks++;
    }
  }

  const byProfile = [...profiles.entries()]
    .map(([profileName, t]) => ({ profileName, ...t }))
    .sort(
      (a, b) => b.focusedMs - a.focusedMs || a.profileName.localeCompare(b.profileName),
    );

  return {
    fromWallClock,
    untilWallClock,
    focusedMs,
    sessions,
    completed,
    endedEarly,
    emergencyUnlocks,
    blockedAttempts,
    byDay: Object.freeze(
      days.map((d) =>
        Object.freeze({
          dayStartWallClock: d.dayStartWallClock,
          focusedMs: d.focusedMs,
          sessions: d.sessions,
          byProfile: Object.freeze(
            [...d.split.entries()]
              .map(([profileName, ms]) => Object.freeze({ profileName, focusedMs: ms }))
              .sort(
                (a, b) =>
                  b.focusedMs - a.focusedMs || a.profileName.localeCompare(b.profileName),
              ),
          ),
        }),
      ),
    ),
    byProfile: Object.freeze(byProfile),
  };
}
