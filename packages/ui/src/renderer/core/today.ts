import type { CoreState, HistoryEntry, ScheduleRule } from '@cloak/shared';
import { MINUTES_PER_DAY } from '@cloak/shared';

/**
 * Today, built from what the service actually reported — finished sessions in
 * the history, the running session, and the schedules — never invented.
 */

export interface Window {
  readonly startMinute: number;
  readonly endMinute: number;
}

export interface UpcomingSlot {
  readonly rule: ScheduleRule;
  readonly startMinute: number;
  readonly endMinute: number;
}

export interface TodayView {
  /** Focused windows today, in minutes from local midnight. */
  readonly sessions: readonly Window[];
  /** Scheduled slots still to come today. */
  readonly upcoming: readonly UpcomingSlot[];
  readonly focusedByHour: Readonly<Record<number, number>>;
  readonly scheduledByHour: Readonly<Record<number, number>>;
  /** Finished sessions that started today, newest first. */
  readonly finished: readonly HistoryEntry[];
  readonly focusedMs: number;
  /** Minute of the day now. */
  readonly nowMinute: number;
}

function midnightOf(wallClock: number): number {
  const d = new Date(wallClock);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function addByHour(target: Record<number, number>, w: Window): void {
  for (let h = Math.floor(w.startMinute / 60); h * 60 < w.endMinute && h < 24; h++) {
    const a = Math.max(w.startMinute, h * 60);
    const b = Math.min(w.endMinute, (h + 1) * 60);
    if (b > a) target[h] = (target[h] ?? 0) + (b - a) * 60_000;
  }
}

export function buildToday(
  now: number,
  history: readonly HistoryEntry[],
  state: CoreState | null,
  schedules: readonly ScheduleRule[],
): TodayView {
  const midnight = midnightOf(now);
  const toMinute = (t: number): number =>
    Math.max(0, Math.min(MINUTES_PER_DAY, (t - midnight) / 60_000));
  const nowMinute = Math.floor(toMinute(now));

  const finished = history
    .filter((h) => h.endedAtWallClock > midnight && h.startedAtWallClock <= now)
    .sort((a, b) => b.startedAtWallClock - a.startedAtWallClock);

  const sessions: Window[] = finished.map((h) => ({
    startMinute: toMinute(h.startedAtWallClock),
    endMinute: toMinute(h.endedAtWallClock),
  }));
  let focusedMs = finished.reduce((sum, h) => {
    // Only the part of a session that fell after midnight counts as today.
    const span = Math.max(1, h.endedAtWallClock - h.startedAtWallClock);
    const today = h.endedAtWallClock - Math.max(h.startedAtWallClock, midnight);
    return sum + Math.round(h.focusedMs * Math.min(1, Math.max(0, today / span)));
  }, 0);

  const snap = state?.snapshot ?? null;
  if (state?.sessionState === 'locked' && snap !== null) {
    sessions.push({
      startMinute: toMinute(snap.startedAtWallClock),
      endMinute: nowMinute,
    });
    focusedMs += Math.max(
      0,
      Math.min(
        state.progress?.elapsedMs ?? 0,
        now - Math.max(snap.startedAtWallClock, midnight),
      ),
    );
  }

  const weekday = new Date(now).getDay();
  const todayDate = (() => {
    const d = new Date(now);
    return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  const upcoming: UpcomingSlot[] = [];
  for (const rule of schedules) {
    if (!rule.enabled) continue;
    const today =
      rule.daysOfWeek.length === 0
        ? rule.date === todayDate
        : rule.daysOfWeek.includes(weekday);
    if (!today) continue;
    const end =
      rule.endMinuteOfDay > rule.startMinuteOfDay ? rule.endMinuteOfDay : MINUTES_PER_DAY;
    if (end <= nowMinute) continue;
    upcoming.push({ rule, startMinute: rule.startMinuteOfDay, endMinute: end });
  }
  upcoming.sort((a, b) => a.startMinute - b.startMinute);

  const focusedByHour: Record<number, number> = {};
  for (const w of sessions) addByHour(focusedByHour, w);
  const scheduledByHour: Record<number, number> = {};
  for (const u of upcoming) {
    addByHour(scheduledByHour, {
      startMinute: Math.max(u.startMinute, nowMinute),
      endMinute: u.endMinute,
    });
  }

  return {
    sessions,
    upcoming,
    focusedByHour,
    scheduledByHour,
    finished,
    focusedMs,
    nowMinute,
  };
}
