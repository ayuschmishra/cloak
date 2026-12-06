/**
 * Starting a session when you sign in to Windows, or when the computer wakes —
 * Cold Turkey's "autostart on sign-in or when coming out of sleep mode".
 *
 * Time-based autostart is a `ScheduleRule` (`types/schedule.ts`), weekly or one
 * time. This is the other kind: triggered by an event rather than the clock, so
 * it has a duration of its own instead of a window to end at.
 *
 * The service watches for the event and starts the session itself
 * (`core/src/session/autostart-watcher.ts`), so it works with the Cloak window
 * closed — design rule R8. Changing this setting is refused while a session is
 * locked, the same as editing a schedule.
 */

/** Why a session started without anyone pressing Start. */
export type AutostartTrigger = 'schedule' | 'sign-in' | 'wake';

export interface SignInAutostart {
  readonly enabled: boolean;
  readonly profileId: string;
  readonly durationMs: number;
  /** 0 = Sunday. Sign-ins on other days start nothing. */
  readonly daysOfWeek: readonly number[];
  /** Also start one when the computer wakes from sleep, not only at sign-in. */
  readonly onWake: boolean;
}

/** Five minutes: anything shorter is over before it is noticed. */
export const AUTOSTART_MIN_MS = 5 * 60_000;
/** Twelve hours — a working day. Longer is what a schedule window is for. */
export const AUTOSTART_MAX_MS = 12 * 60 * 60_000;

export const DEFAULT_SIGN_IN_AUTOSTART: SignInAutostart = Object.freeze({
  enabled: false,
  profileId: '',
  durationMs: 60 * 60_000,
  daysOfWeek: Object.freeze([0, 1, 2, 3, 4, 5, 6]),
  onWake: false,
});

export interface AutostartIssue {
  readonly field: string;
  readonly message: string;
}

/** Checks a setting before it can be saved. A switched-off one is always fine. */
export function validateSignInAutostart(a: SignInAutostart): readonly AutostartIssue[] {
  if (!a.enabled) return [];
  const issues: AutostartIssue[] = [];
  if (a.profileId.trim() === '') {
    issues.push({ field: 'profileId', message: 'Pick a profile to start.' });
  }
  if (
    !Number.isFinite(a.durationMs) ||
    a.durationMs < AUTOSTART_MIN_MS ||
    a.durationMs > AUTOSTART_MAX_MS
  ) {
    issues.push({
      field: 'durationMs',
      message: 'A session started at sign-in lasts from 5 minutes to 12 hours.',
    });
  }
  if (a.daysOfWeek.length === 0) {
    issues.push({ field: 'daysOfWeek', message: 'Pick at least one day of the week.' });
  } else if (a.daysOfWeek.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    issues.push({
      field: 'daysOfWeek',
      message: 'Days of the week must be 0 (Sunday) through 6 (Saturday).',
    });
  }
  return issues;
}

/**
 * Reads an unknown value — a stored file, or a request from the window — back
 * into a setting, or null when it is not one. Shape only; `validate…` judges it.
 */
export function parseSignInAutostart(raw: unknown): SignInAutostart | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const days = o['daysOfWeek'];
  if (
    typeof o['enabled'] !== 'boolean' ||
    typeof o['profileId'] !== 'string' ||
    typeof o['durationMs'] !== 'number' ||
    !Array.isArray(days) ||
    !days.every((d) => typeof d === 'number') ||
    typeof o['onWake'] !== 'boolean'
  ) {
    return null;
  }
  return {
    enabled: o['enabled'],
    profileId: o['profileId'],
    durationMs: o['durationMs'],
    daysOfWeek: [...new Set(days)].sort((a, b) => a - b),
    onWake: o['onWake'],
  };
}
