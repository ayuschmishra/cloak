import { useCallback, useEffect, useState } from 'react';

/**
 * Focus session — the Windows Clock "Focus sessions" page, inside Cloak.
 *
 * Deliberately separate from Cloak's lock sessions: it blocks nothing, ends
 * nothing and asks nothing of the service. It is a countdown with a daily goal,
 * a streak and a task list, all kept in this window's localStorage.
 *
 * The main window and the keep-on-top window load the same page, so they share
 * an origin and the `storage` event tells each one when the other changed it.
 * Nothing ticks in storage: a running timer stores only when it ends.
 */

/*
 * The one place the renderer reads the wall clock. The rule against Date.now()
 * protects enforcement timing; this timer enforces nothing, and two windows can
 * only agree on when it ends through a wall-clock timestamp.
 */
// eslint-disable-next-line no-restricted-syntax -- UI-only timer shared across windows, see above
export const wallNow = (): number => Date.now();

export interface TimerState {
  readonly durationMs: number;
  readonly running: boolean;
  /** Wall-clock end while running, otherwise null. */
  readonly endsAt: number | null;
  /** Time left while paused or stopped. */
  readonly leftMs: number;
  /** True once started, until reset. */
  readonly started: boolean;
}

export interface FocusTask {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
}

export interface FocusData {
  readonly timer: TimerState;
  /** Focused milliseconds per local date, "YYYY-MM-DD". */
  readonly daily: Readonly<Record<string, number>>;
  readonly goalHours: number;
  readonly showTime: boolean;
  readonly tasks: readonly FocusTask[];
  /** Which music service the music card opens. */
  readonly music: MusicService;
}

export type MusicService = 'spotify' | 'youtube-music';

const KEY = 'cloak.focus';
const CHANGED = 'cloak-focus';
export const DEFAULT_MINUTES = 30;
export const MIN_MINUTES = 5;
export const MAX_MINUTES = 240;

const freshTimer = (minutes: number): TimerState => ({
  durationMs: minutes * 60_000,
  running: false,
  endsAt: null,
  leftMs: minutes * 60_000,
  started: false,
});

const DEFAULTS: FocusData = {
  timer: freshTimer(DEFAULT_MINUTES),
  daily: {},
  goalHours: 1,
  showTime: true,
  tasks: [],
  music: 'spotify',
};

export function dateKey(wall: number): string {
  const d = new Date(wall);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function loadFocus(): FocusData {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return DEFAULTS;
    const v = JSON.parse(raw) as {
      timer?: Partial<TimerState>;
      daily?: Record<string, number>;
      goalHours?: number;
      showTime?: boolean;
      tasks?: unknown[];
      music?: string;
    };
    const t: Partial<TimerState> = v.timer ?? {};
    const durationMs = num(t.durationMs, DEFAULTS.timer.durationMs);
    const endsAt = typeof t.endsAt === 'number' ? t.endsAt : null;
    return {
      timer: {
        durationMs,
        running: t.running === true && endsAt !== null,
        endsAt,
        leftMs: num(t.leftMs, durationMs),
        started: t.started === true,
      },
      daily: typeof v.daily === 'object' && v.daily !== null ? v.daily : {},
      goalHours: Math.min(12, Math.max(1, Math.round(num(v.goalHours, 1)))),
      showTime: v.showTime !== false,
      music: v.music === 'youtube-music' ? 'youtube-music' : 'spotify',
      tasks: Array.isArray(v.tasks)
        ? v.tasks.filter((x): x is FocusTask => {
            const o = x as Partial<FocusTask> | null;
            return typeof o?.id === 'string' && typeof o.text === 'string';
          })
        : [],
    };
  } catch {
    return DEFAULTS;
  }
}

function saveFocus(d: FocusData): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    // Storage can be unavailable; the timer still works in this window.
  }
  window.dispatchEvent(new Event(CHANGED));
}

function update(f: (d: FocusData) => FocusData): void {
  saveFocus(f(loadFocus()));
}

export function leftOf(t: TimerState, now: number): number {
  return t.running && t.endsAt !== null ? Math.max(0, t.endsAt - now) : t.leftMs;
}

/** Adds focused time to today's total. */
function credit(d: FocusData, ms: number, now: number): FocusData {
  if (ms <= 0) return d;
  const k = dateKey(now);
  return { ...d, daily: { ...d.daily, [k]: (d.daily[k] ?? 0) + ms } };
}

/** Days in a row, up to today, whose total reached the goal. */
export function streakOf(d: FocusData, now: number): number {
  const goal = d.goalHours * 3_600_000;
  const day = new Date(now);
  day.setHours(12, 0, 0, 0);
  // Today only counts once it has reached the goal; an unfinished today does not break it.
  if ((d.daily[dateKey(day.getTime())] ?? 0) < goal) day.setDate(day.getDate() - 1);
  let n = 0;
  while ((d.daily[dateKey(day.getTime())] ?? 0) >= goal && n < 3650) {
    n++;
    day.setDate(day.getDate() - 1);
  }
  return n;
}

export type FocusStatus = 'Ready' | 'Focusing' | 'Paused' | 'Done';

export interface Focus {
  readonly data: FocusData;
  readonly leftMs: number;
  /** 0..1 of the set time still left. */
  readonly fraction: number;
  readonly status: FocusStatus;
  readonly todayMs: number;
  readonly yesterdayMs: number;
  readonly streak: number;
  start(): void;
  pause(): void;
  resume(): void;
  reset(): void;
  setMinutes(minutes: number): void;
  setGoalHours(hours: number): void;
  setShowTime(on: boolean): void;
  setMusic(service: MusicService): void;
  addTask(text: string): void;
  toggleTask(id: string): void;
  removeTask(id: string): void;
}

export function useFocus(): Focus {
  const [data, setData] = useState<FocusData>(loadFocus);
  const [now, setNow] = useState(wallNow);

  useEffect(() => {
    const sync = (): void => setData(loadFocus());
    window.addEventListener('storage', sync);
    window.addEventListener(CHANGED, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(CHANGED, sync);
    };
  }, []);

  // Tick only while running, four times a second so the seconds never skip.
  useEffect(() => {
    if (!data.timer.running) return undefined;
    const id = window.setInterval(() => setNow(wallNow()), 250);
    return () => window.clearInterval(id);
  }, [data.timer.running]);

  const leftMs = leftOf(data.timer, now);

  // Reaching zero stops it and credits the run — once, whichever window sees it first.
  useEffect(() => {
    if (!data.timer.running || leftMs > 0) return;
    const d = loadFocus();
    if (!d.timer.running) return;
    saveFocus(
      credit(
        { ...d, timer: { ...d.timer, running: false, endsAt: null, leftMs: 0 } },
        d.timer.leftMs,
        wallNow(),
      ),
    );
  }, [data.timer.running, leftMs]);

  const start = useCallback(() => {
    update((d) => {
      const left = d.timer.leftMs > 0 ? d.timer.leftMs : d.timer.durationMs;
      return {
        ...d,
        timer: {
          ...d.timer,
          running: true,
          started: true,
          endsAt: wallNow() + left,
          leftMs: left,
        },
      };
    });
  }, []);
  const pause = useCallback(() => {
    update((d) => {
      if (!d.timer.running) return d;
      const t = wallNow();
      const left = leftOf(d.timer, t);
      return credit(
        { ...d, timer: { ...d.timer, running: false, endsAt: null, leftMs: left } },
        d.timer.leftMs - left,
        t,
      );
    });
  }, []);
  const reset = useCallback(() => {
    update((d) => {
      const t = wallNow();
      const ran = d.timer.running ? d.timer.leftMs - leftOf(d.timer, t) : 0;
      return credit(
        { ...d, timer: freshTimer(Math.round(d.timer.durationMs / 60_000)) },
        ran,
        t,
      );
    });
  }, []);
  const setMinutes = useCallback((minutes: number) => {
    const m = Math.min(MAX_MINUTES, Math.max(MIN_MINUTES, Math.round(minutes)));
    update((d) => (d.timer.started ? d : { ...d, timer: freshTimer(m) }));
  }, []);
  const setGoalHours = useCallback((hours: number) => {
    update((d) => ({ ...d, goalHours: Math.min(12, Math.max(1, Math.round(hours))) }));
  }, []);
  const setShowTime = useCallback((on: boolean) => {
    update((d) => ({ ...d, showTime: on }));
  }, []);
  const setMusic = useCallback((service: MusicService) => {
    update((d) => ({ ...d, music: service }));
  }, []);
  const addTask = useCallback((text: string) => {
    const clean = text.trim().slice(0, 200);
    if (clean === '') return;
    update((d) => ({
      ...d,
      tasks: [
        ...d.tasks,
        {
          id: `${String(wallNow())}-${String(d.tasks.length)}`,
          text: clean,
          done: false,
        },
      ],
    }));
  }, []);
  const toggleTask = useCallback((id: string) => {
    update((d) => ({
      ...d,
      tasks: d.tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
    }));
  }, []);
  const removeTask = useCallback((id: string) => {
    update((d) => ({ ...d, tasks: d.tasks.filter((t) => t.id !== id) }));
  }, []);

  const status: FocusStatus = data.timer.running
    ? 'Focusing'
    : !data.timer.started
      ? 'Ready'
      : leftMs <= 0
        ? 'Done'
        : 'Paused';

  // Today's total includes the run in progress, so the ring moves while you focus.
  const live = data.timer.running ? data.timer.leftMs - leftMs : 0;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  return {
    data,
    leftMs,
    fraction: data.timer.durationMs === 0 ? 0 : leftMs / data.timer.durationMs,
    status,
    todayMs: (data.daily[dateKey(now)] ?? 0) + live,
    yesterdayMs: data.daily[dateKey(yesterday.getTime())] ?? 0,
    streak: streakOf(data, now),
    start,
    pause,
    resume: start,
    reset,
    setMinutes,
    setGoalHours,
    setShowTime,
    setMusic,
    addTask,
    toggleTask,
    removeTask,
  };
}
