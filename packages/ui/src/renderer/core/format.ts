import { activePreferences } from './preferences.js';

/** Presentation helpers. Pure apart from the 12/24-hour preference, so they are cheap to test. */

/** `1h 46m`, `46m`, `2h`. For durations a person reads at a glance. */
export function humanDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${String(m)}m`;
  if (m === 0) return `${String(h)}h`;
  return `${String(h)}h ${String(m)}m`;
}

/** `01:46:09` — the countdown format. Always fixed-width so it does not jitter. */
export function clockDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

/**
 * `30:00` — for durations where hours never apply, such as a break.
 *
 * Not for the 48-hour reset: that needs `clockDuration`, which keeps the hours
 * field. Formatting two days with this would read as `2880:00`.
 */
export function shortDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function timeOfDay(wallClock: number): string {
  return new Date(wallClock).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: !activePreferences().use24Hour,
  });
}

export function dayLabel(wallClock: number): string {
  return new Date(wallClock).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

export function minuteOfDayLabel(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** `27` → `27`; `1240` → `1.2k`. Keeps stat tiles from wrapping. */
export function compactNumber(n: number): string {
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
}
