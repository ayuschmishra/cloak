/**
 * How the Cloak window behaves — at sign-in, on close, and when it tells you
 * something. Never how Cloak enforces: nothing here reaches the service, so all
 * of it stays editable during a session (R5 is about policy, not presentation).
 *
 * Shared by the main process, which owns and stores it, and the window, which
 * edits it. Pure, with no Electron or filesystem import, so the preview build
 * and the tests use the same defaults and the same parser the app does.
 */

export interface NotificationSettings {
  /** Cloak closed an application the session does not allow. */
  readonly appBlocked: boolean;
  /**
   * A session began on its own — a schedule, a sign-in or a wake. The name is
   * from before sign-in and wake existed, and is kept so a stored choice keeps.
   */
  readonly scheduledStart: boolean;
  /** Any session ended, however it ended. */
  readonly sessionEnded: boolean;
  /** Warn before a scheduled session starts. */
  readonly scheduleWarning: boolean;
  /** Minutes ahead to warn, largest first. */
  readonly scheduleWarningMinutes: readonly number[];
  /** A break can be started now — the Pomodoro moment. */
  readonly breakAvailable: boolean;
  readonly breakStartEnd: boolean;
  /** Warn before a running break ends. */
  readonly breakEndingWarning: boolean;
  readonly breakEndingWarningMinutes: readonly number[];
  /**
   * A time-range or schedule lock opened or closed the stop code — Cold
   * Turkey's "time range lock starts and ends".
   */
  readonly lockWindow: boolean;
  readonly resetFinished: boolean;
  /** Bring the window forward for break starts and warnings, not only a toast. */
  readonly popupWindow: boolean;
}

export interface AppSettings {
  /** Closing the window leaves Cloak in the notification area instead of quitting. */
  readonly closeToTray: boolean;
  /** When opened at sign-in, open to the tray rather than a window. */
  readonly startInTray: boolean;
  /**
   * `14:30` rather than `2:30 PM` in notifications. A mirror of the window's own
   * display preference (`core/preferences.ts`), which the window sends whenever
   * it differs, so a toast never reads differently from the app.
   */
  readonly use24Hour: boolean;
  readonly notifications: NotificationSettings;
}

export const DEFAULT_NOTIFICATIONS: NotificationSettings = Object.freeze({
  appBlocked: true,
  scheduledStart: true,
  sessionEnded: true,
  scheduleWarning: true,
  scheduleWarningMinutes: Object.freeze([5]),
  breakAvailable: true,
  breakStartEnd: true,
  breakEndingWarning: true,
  breakEndingWarningMinutes: Object.freeze([1]),
  lockWindow: true,
  resetFinished: true,
  popupWindow: false,
});

export const DEFAULT_APP_SETTINGS: AppSettings = Object.freeze({
  // True is what Cloak has always done: the tray is the app's home.
  closeToTray: true,
  startInTray: false,
  // The same default as the window's display preference.
  use24Hour: true,
  notifications: DEFAULT_NOTIFICATIONS,
});

/** No warning is worth more than half a day's notice, and five of them is plenty. */
export const MAX_WARNING_MINUTES = 720;
export const MAX_WARNINGS = 5;

/**
 * Reads "5, 15, 60" as minutes, largest first. Null when any part is not a
 * whole number from 1 to {@link MAX_WARNING_MINUTES}, or there are too many.
 * An empty string is a valid empty list.
 */
export function parseMinutesList(text: string): readonly number[] | null {
  const parts = text
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p !== '');
  const out = new Set<number>();
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 1 || n > MAX_WARNING_MINUTES) return null;
    out.add(n);
  }
  if (out.size > MAX_WARNINGS) return null;
  return [...out].sort((a, b) => b - a);
}

export function formatMinutesList(minutes: readonly number[]): string {
  return minutes.join(', ');
}

const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === 'boolean' ? v : fallback;

function minutes(v: unknown, fallback: readonly number[]): readonly number[] {
  if (!Array.isArray(v)) return fallback;
  if (!v.every((n) => typeof n === 'number')) return fallback;
  return parseMinutesList(v.join(',')) ?? fallback;
}

/** Reads a stored value defensively; anything unrecognised falls back to the default. */
export function parseAppSettings(raw: unknown): AppSettings {
  const r =
    typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const n =
    typeof r['notifications'] === 'object' && r['notifications'] !== null
      ? (r['notifications'] as Record<string, unknown>)
      : {};
  const d = DEFAULT_NOTIFICATIONS;
  return {
    closeToTray: bool(r['closeToTray'], DEFAULT_APP_SETTINGS.closeToTray),
    startInTray: bool(r['startInTray'], DEFAULT_APP_SETTINGS.startInTray),
    use24Hour: bool(r['use24Hour'], DEFAULT_APP_SETTINGS.use24Hour),
    notifications: {
      appBlocked: bool(n['appBlocked'], d.appBlocked),
      scheduledStart: bool(n['scheduledStart'], d.scheduledStart),
      sessionEnded: bool(n['sessionEnded'], d.sessionEnded),
      scheduleWarning: bool(n['scheduleWarning'], d.scheduleWarning),
      scheduleWarningMinutes: minutes(
        n['scheduleWarningMinutes'],
        d.scheduleWarningMinutes,
      ),
      breakAvailable: bool(n['breakAvailable'], d.breakAvailable),
      breakStartEnd: bool(n['breakStartEnd'], d.breakStartEnd),
      breakEndingWarning: bool(n['breakEndingWarning'], d.breakEndingWarning),
      breakEndingWarningMinutes: minutes(
        n['breakEndingWarningMinutes'],
        d.breakEndingWarningMinutes,
      ),
      lockWindow: bool(n['lockWindow'], d.lockWindow),
      resetFinished: bool(n['resetFinished'], d.resetFinished),
      popupWindow: bool(n['popupWindow'], d.popupWindow),
    },
  };
}

/** A change from the window. `launchAtSignIn` is not stored here — Windows holds it. */
export interface AppSettingsPatch {
  readonly closeToTray?: boolean;
  readonly startInTray?: boolean;
  readonly use24Hour?: boolean;
  readonly notifications?: Partial<NotificationSettings>;
  readonly launchAtSignIn?: boolean;
}

/** Applies a patch, re-validated as a whole so a bad field cannot slip in. */
export function applyAppSettingsPatch(
  current: AppSettings,
  patch: AppSettingsPatch,
): AppSettings {
  return parseAppSettings({
    ...current,
    ...(patch.closeToTray === undefined ? {} : { closeToTray: patch.closeToTray }),
    ...(patch.startInTray === undefined ? {} : { startInTray: patch.startInTray }),
    ...(patch.use24Hour === undefined ? {} : { use24Hour: patch.use24Hour }),
    notifications: { ...current.notifications, ...patch.notifications },
  });
}

/** Everything the Settings screen shows about the app itself. */
export interface ShellState {
  readonly settings: AppSettings;
  /** Whether a Cloak sign-in task is registered with Windows right now. */
  readonly launchAtSignIn: boolean;
  /**
   * Only an installed build can register itself: a development run would point
   * Windows at a copy of Electron that is not Cloak.
   */
  readonly launchAtSignInAvailable: boolean;
}

/** The command-line flag a sign-in launch carries, so it can open to the tray. */
export const START_IN_TRAY_FLAG = '--start-in-tray';
