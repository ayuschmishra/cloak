import type { CoreState, Profile, ScheduleRule } from '@cloak/shared';
import { localStampOf, nextFireAt } from '@cloak/shared';
import type { ScreenId } from '../components/Sidebar.js';
import type { HintId, HintPreferences } from './preferences.js';

/**
 * The dashboard's hints — Cold Turkey's "extension error", "no locks set" and
 * "empty schedule", translated to what can actually go unnoticed in Cloak.
 *
 * Pure, from the service's state, the schedules and the profiles, so each hint
 * is a tested condition rather than a guess made at render time.
 */

export interface Hint {
  readonly id: HintId;
  readonly tone: 'attention' | 'danger';
  readonly title: string;
  readonly body: string;
  readonly action: { readonly label: string; readonly screen: ScreenId } | null;
  /**
   * Whether "Don't show again" is offered. False for a protection warning about
   * the session running now — that is not a tip, and it goes away by itself
   * when the cause does.
   */
  readonly dismissible: boolean;
}

/** What the topbar says about the extension, or null when there is nothing to say yet. */
export type ExtensionStatus = 'connected' | 'not-heard' | 'gap' | null;

/**
 * Connected means heard from within this window. The extension's alarm fires
 * once a minute while its browser is open, so a few minutes of slack covers a
 * sleeping service worker without calling a closed browser "connected".
 */
export const EXTENSION_FRESH_MS = 3 * 60_000;

export function extensionStatus(state: CoreState): ExtensionStatus {
  const ext = state.extension;
  // An older service sends nothing: unknown, never "not connected".
  if (ext === undefined) return null;
  if (ext.gap !== null) return 'gap';
  if (ext.lastSeenAgoMs !== null && ext.lastSeenAgoMs <= EXTENSION_FRESH_MS) {
    return 'connected';
  }
  return 'not-heard';
}

const GAP_TEXT: Record<
  'unheard' | 'unsupported-browser' | 'incognito-not-covered',
  string
> = {
  unheard:
    'The Cloak browser extension has stopped answering, so this session is treating website filtering as off. Cloak blocks what it can for every app, and may close your browser. Turn the extension back on to get filtering back.',
  'unsupported-browser':
    'A browser Cloak cannot filter is open. Close it and use a browser with the Cloak extension — Cloak may close it for you.',
  'incognito-not-covered':
    'The Cloak extension is not allowed in incognito windows, so this session is treating website filtering as off and may close your browser. In your browser’s extension settings, open Cloak and turn on “Allow in Incognito”.',
};

/** Why an enabled schedule can never start, or null when it can. */
export function scheduleNeverFires(
  rule: ScheduleRule,
  profiles: readonly Pick<Profile, 'id'>[],
  nowWallClock: number,
): string | null {
  if (!rule.enabled) return null;
  if (!profiles.some((p) => p.id === rule.profileId)) return 'its profile was deleted';
  if (rule.daysOfWeek.length > 0) return null;
  // A one-shot. `nextFireAt` only looks a fortnight ahead, so a date further
  // out is judged by the date itself rather than by "no next start found".
  if (rule.date === null) return 'it has no date';
  const today = localStampOf(nowWallClock).date;
  if (rule.date > today) return null;
  if (rule.date < today) return 'its date has passed';
  return nextFireAt(rule, nowWallClock) === null ? 'it already ran today' : null;
}

export function dashboardHints(input: {
  readonly state: CoreState;
  readonly schedules: readonly ScheduleRule[];
  readonly profiles: readonly Profile[];
  readonly enabled: HintPreferences;
}): readonly Hint[] {
  const { state, schedules, profiles, enabled } = input;
  const out: Hint[] = [];
  const ext = state.extension;

  // A session that has lost its filter is told so whatever the hint settings
  // say: Cloak is blocking harder and may close the browser right now, and a
  // banner that could be switched off would leave that unexplained.
  if (ext?.gap != null) {
    out.push({
      id: 'extension',
      tone: 'danger',
      title: 'Website filtering is off for this session',
      body: GAP_TEXT[ext.gap],
      action: null,
      dismissible: false,
    });
  } else if (
    enabled.extension &&
    ext !== undefined &&
    ext.lastSeenAgoMs === null &&
    state.sessionState !== 'locked'
  ) {
    // Never heard from since the service started. A closed browser looks the
    // same, so the wording says what to check rather than declaring a fault.
    out.push({
      id: 'extension',
      tone: 'attention',
      title: 'Cloak has not heard from its browser extension',
      body: 'Page, search and exception rules, and YouTube filtering, need it — and a Strict session treats a missing extension as a reason to block harder. If your browser is open, the extension is not installed or is switched off.',
      // No button: nothing in the app installs a browser extension, and a
      // button that leads nowhere useful is worse than none.
      action: null,
      dismissible: true,
    });
  }

  const now = state.nowWallClock;
  const dead = schedules
    .map((rule) => ({ rule, why: scheduleNeverFires(rule, profiles, now) }))
    .filter((d): d is { rule: ScheduleRule; why: string } => d.why !== null);

  if (enabled.deadSchedules && dead.length > 0) {
    const names = dead.map(
      ({ rule, why }) => `${rule.label === '' ? 'A schedule' : rule.label} (${why})`,
    );
    out.push({
      id: 'deadSchedules',
      tone: 'attention',
      title:
        dead.length === 1
          ? 'A schedule is on but will never start'
          : `${String(dead.length)} schedules are on but will never start`,
      body: `${names.join(', ')}. Edit or remove ${dead.length === 1 ? 'it' : 'them'} so the schedule says what will really happen.`,
      action: { label: 'Open blocks', screen: 'blocks' },
      dismissible: true,
    });
  }

  const deadIds = new Set(dead.map((d) => d.rule.id));
  const live = schedules.filter((r) => r.enabled && !deadIds.has(r.id));
  const levels = live.map(
    (r) => profiles.find((p) => p.id === r.profileId)?.policy.lockdown,
  );
  if (enabled.lightSchedules && live.length > 0 && levels.every((l) => l === 'light')) {
    out.push({
      id: 'lightSchedules',
      tone: 'attention',
      title: 'Your scheduled sessions run at Light lockdown',
      body: 'Light blocks the sites you list and leaves the rest of the web open. It does not close apps, or block Task Manager and the clock settings — Strict does. Either way, a running session cannot be edited or uninstalled.',
      action: { label: 'Open blocks', screen: 'blocks' },
      dismissible: true,
    });
  }

  return out;
}
