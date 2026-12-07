import { useCallback, useEffect, useState } from 'react';

/**
 * The Pomodoro timer.
 *
 * Deliberately separate from Cloak's lock sessions: it blocks nothing, ends
 * nothing and asks nothing of the service. It is a plain countdown, like the
 * Windows Clock focus timer, that the Pomodoro tab and the keep-on-top window
 * both show.
 *
 * The two windows share it through localStorage. Both load the same page, so
 * they share an origin, and the `storage` event tells each one when the other
 * changed it. Nothing ticks in storage: a running timer stores only when it
 * ends, and each window works out the time left from that.
 */
export interface PomodoroState {
  readonly durationMs: number;
  readonly running: boolean;
  /** Wall-clock end while running, otherwise null. */
  readonly endsAt: number | null;
  /** Time left while paused or stopped. */
  readonly leftMs: number;
}

/*
 * The one place the renderer reads the wall clock. The rule against Date.now()
 * protects enforcement timing; this timer enforces nothing, and two windows can
 * only agree on when it ends through a wall-clock timestamp.
 */
// eslint-disable-next-line no-restricted-syntax -- UI-only timer shared across windows, see above
const wallNow = (): number => Date.now();

const KEY = 'cloak.pomodoro';
const CHANGED = 'cloak-pomodoro';
export const DEFAULT_MINUTES = 25;

const fresh = (minutes: number): PomodoroState => ({
  durationMs: minutes * 60_000,
  running: false,
  endsAt: null,
  leftMs: minutes * 60_000,
});

function load(): PomodoroState {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return fresh(DEFAULT_MINUTES);
    const v = JSON.parse(raw) as Partial<PomodoroState>;
    if (typeof v.durationMs !== 'number' || typeof v.leftMs !== 'number') {
      return fresh(DEFAULT_MINUTES);
    }
    return {
      durationMs: v.durationMs,
      running: v.running === true && typeof v.endsAt === 'number',
      endsAt: typeof v.endsAt === 'number' ? v.endsAt : null,
      leftMs: v.leftMs,
    };
  } catch {
    return fresh(DEFAULT_MINUTES);
  }
}

function save(s: PomodoroState): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage can be unavailable; the timer still works in this window.
  }
  window.dispatchEvent(new Event(CHANGED));
}

export function leftOf(s: PomodoroState, now: number): number {
  return s.running && s.endsAt !== null ? Math.max(0, s.endsAt - now) : s.leftMs;
}

export interface Pomodoro {
  readonly state: PomodoroState;
  readonly leftMs: number;
  /** 0..1 of the set time still left. */
  readonly fraction: number;
  readonly status: 'Ready' | 'Running' | 'Paused' | 'Done';
  start(): void;
  pause(): void;
  reset(): void;
  setMinutes(minutes: number): void;
}

export function usePomodoro(): Pomodoro {
  const [state, setState] = useState<PomodoroState>(load);
  const [now, setNow] = useState(wallNow);

  useEffect(() => {
    const sync = (): void => setState(load());
    window.addEventListener('storage', sync);
    window.addEventListener(CHANGED, sync);
    return () => {
      window.removeEventListener('storage', sync);
      window.removeEventListener(CHANGED, sync);
    };
  }, []);

  // Tick only while running, four times a second so the seconds never skip.
  useEffect(() => {
    if (!state.running) return undefined;
    const id = window.setInterval(() => setNow(wallNow()), 250);
    return () => window.clearInterval(id);
  }, [state.running]);

  const leftMs = leftOf(state, now);

  // Reaching zero stops it, once, in whichever window sees it first.
  useEffect(() => {
    if (state.running && leftMs <= 0) {
      save({ ...state, running: false, endsAt: null, leftMs: 0 });
    }
  }, [state, leftMs]);

  const start = useCallback(() => {
    const s = load();
    const left = s.leftMs > 0 ? s.leftMs : s.durationMs;
    save({ ...s, running: true, endsAt: wallNow() + left, leftMs: left });
  }, []);
  const pause = useCallback(() => {
    const s = load();
    save({ ...s, running: false, endsAt: null, leftMs: leftOf(s, wallNow()) });
  }, []);
  const reset = useCallback(() => {
    const s = load();
    save(fresh(Math.round(s.durationMs / 60_000)));
  }, []);
  const setMinutes = useCallback((minutes: number) => {
    const m = Math.min(240, Math.max(1, Math.round(minutes)));
    save(fresh(m));
  }, []);

  const status: Pomodoro['status'] = state.running
    ? 'Running'
    : leftMs <= 0
      ? 'Done'
      : leftMs < state.durationMs
        ? 'Paused'
        : 'Ready';

  return {
    state,
    leftMs,
    fraction: state.durationMs === 0 ? 0 : leftMs / state.durationMs,
    status,
    start,
    pause,
    reset,
    setMinutes,
  };
}
