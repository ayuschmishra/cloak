import { isFirstDayOfWeek, type FirstDayOfWeek } from '@cloak/shared';

/**
 * Interface preferences — how Cloak looks and reads, never how it enforces.
 *
 * Kept in the renderer's own storage on purpose. Nothing here can weaken or
 * strengthen a session, so none of it belongs in the sealed service store, and
 * it stays editable while a session is locked (design rule R5 concerns policy,
 * not presentation).
 */

export type ThemePreference = 'system' | 'light' | 'dark';

/** Which dashboard hints may be shown — Cold Turkey's "Ease of use & hints". */
export interface HintPreferences {
  /** The browser extension is not connected, or a session has lost it. */
  readonly extension: boolean;
  /** Every scheduled session runs at Light lockdown. */
  readonly lightSchedules: boolean;
  /** A schedule is switched on but can never start. */
  readonly deadSchedules: boolean;
}

export type HintId = keyof HintPreferences;

export interface Preferences {
  readonly theme: ThemePreference;
  /** `14:30` rather than `2:30 PM`. */
  readonly use24Hour: boolean;
  readonly hints: HintPreferences;
  /**
   * Where a week begins — Saturday, Sunday or Monday — for every week the app
   * shows: the dashboard, the statistics ranges, the order of days in a picker.
   * Sent to the service with each weekly request, since a Sunday-first week is
   * a different seven days, not the same ones relabelled.
   */
  readonly firstDayOfWeek: FirstDayOfWeek;
}

export const DEFAULT_PREFERENCES: Preferences = {
  theme: 'system',
  use24Hour: true,
  hints: { extension: true, lightSchedules: true, deadSchedules: true },
  firstDayOfWeek: 1,
};

const STORAGE_KEY = 'cloak.preferences.v1';

/** Reads a stored value defensively; anything unrecognised falls back to the default. */
export function parsePreferences(raw: unknown): Preferences {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_PREFERENCES;
  const r = raw as Record<string, unknown>;
  const theme =
    r['theme'] === 'light' || r['theme'] === 'dark' || r['theme'] === 'system'
      ? r['theme']
      : DEFAULT_PREFERENCES.theme;
  const use24Hour =
    typeof r['use24Hour'] === 'boolean' ? r['use24Hour'] : DEFAULT_PREFERENCES.use24Hour;
  const h =
    typeof r['hints'] === 'object' && r['hints'] !== null
      ? (r['hints'] as Record<string, unknown>)
      : {};
  const d = DEFAULT_PREFERENCES.hints;
  const flag = (k: HintId): boolean => (typeof h[k] === 'boolean' ? h[k] : d[k]);
  return {
    theme,
    use24Hour,
    firstDayOfWeek: isFirstDayOfWeek(r['firstDayOfWeek'])
      ? r['firstDayOfWeek']
      : DEFAULT_PREFERENCES.firstDayOfWeek,
    hints: {
      extension: flag('extension'),
      lightSchedules: flag('lightSchedules'),
      deadSchedules: flag('deadSchedules'),
    },
  };
}

export function loadPreferences(): Preferences {
  try {
    const text = globalThis.localStorage?.getItem(STORAGE_KEY);
    return text == null ? DEFAULT_PREFERENCES : parsePreferences(JSON.parse(text));
  } catch {
    // Private windows and blocked storage throw; the defaults are a fine answer.
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(p: Preferences): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(p));
  } catch {
    // Not persisting is acceptable; the choice still applies for this run.
  }
}

/** The theme actually drawn, given the preference and what the system prefers. */
export function resolveTheme(
  pref: ThemePreference,
  systemPrefersDark: boolean,
): 'light' | 'dark' {
  if (pref === 'system') return systemPrefersDark ? 'dark' : 'light';
  return pref;
}

/*
 * The value the pure formatters read. A module-level setting rather than a
 * parameter threaded through every call site: `timeOfDay` is called from five
 * screens, and App re-renders the whole tree when a preference changes.
 */
let active: Preferences = DEFAULT_PREFERENCES;

export function setActivePreferences(p: Preferences): void {
  active = p;
}

export function activePreferences(): Preferences {
  return active;
}
