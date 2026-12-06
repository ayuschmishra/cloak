import { useState, type JSX } from 'react';
import type {
  AppSettingsPatch,
  NotificationSettings,
  ShellState,
} from '../../shell/app-settings.js';
import { formatMinutesList, parseMinutesList } from '../../shell/app-settings.js';
import type { HintId, HintPreferences } from '../core/preferences.js';
import { Card } from './primitives.js';
import { Toggle } from './editors.js';
import { Icon } from './Icon.js';

/**
 * The app's own settings: how Cloak starts, closes and tells you things.
 *
 * None of this can change what is blocked, so unlike the stop code beside it,
 * all of it stays editable during a session.
 */

export function StartupCard({
  shell,
  onChange,
}: {
  shell: ShellState;
  onChange: (patch: AppSettingsPatch) => void;
}): JSX.Element {
  const { settings, launchAtSignIn, launchAtSignInAvailable } = shell;
  return (
    <Card title="Startup and window" icon="window">
      <div className="col" style={{ gap: 10 }}>
        <Toggle
          label="Open Cloak when I sign in to Windows"
          checked={launchAtSignIn}
          disabled={!launchAtSignInAvailable}
          onChange={(on) => onChange({ launchAtSignIn: on })}
          hint={
            launchAtSignInAvailable
              ? 'Your blocks start with Windows either way. This brings back the window, the tray icon and notifications.'
              : 'Available in the installed app. Your blocks start with Windows either way.'
          }
        />
        <Toggle
          label="Start in the notification area"
          checked={settings.startInTray}
          disabled={!launchAtSignIn}
          onChange={(on) => onChange({ startInTray: on })}
          hint="When opened at sign-in, show only the tray icon. Needs the setting above."
        />
        <Toggle
          label="Keep Cloak in the notification area when I close the window"
          checked={settings.closeToTray}
          onChange={(on) => onChange({ closeToTray: on })}
          hint="Off: closing the window quits the interface. Your session keeps running either way, but notifications stop until you open Cloak again."
        />
      </div>
    </Card>
  );
}

type Flag = {
  [K in keyof NotificationSettings]: NotificationSettings[K] extends boolean ? K : never;
}[keyof NotificationSettings];

const GROUPS: readonly {
  readonly label: string;
  readonly rows: readonly { readonly key: Flag; readonly label: string }[];
}[] = [
  {
    label: 'Sessions',
    rows: [
      {
        key: 'scheduledStart',
        label: 'When a session starts by itself — a schedule, sign-in or wake',
      },
      { key: 'sessionEnded', label: 'When a session ends' },
      { key: 'scheduleWarning', label: 'Before a scheduled session starts' },
    ],
  },
  {
    label: 'Breaks',
    rows: [
      { key: 'breakAvailable', label: 'When a break becomes available' },
      { key: 'breakStartEnd', label: 'When a break starts and ends' },
      { key: 'breakEndingWarning', label: 'Before a break ends' },
    ],
  },
  {
    label: 'Blocks and locks',
    rows: [
      { key: 'appBlocked', label: 'When Cloak closes a blocked app' },
      {
        key: 'lockWindow',
        label: 'When a time-window lock opens or closes your stop code',
      },
      { key: 'resetFinished', label: 'When the 48-hour reset finishes' },
    ],
  },
];

export function NotificationsCard({
  shell,
  onChange,
}: {
  shell: ShellState;
  onChange: (patch: AppSettingsPatch) => void;
}): JSX.Element {
  const n = shell.settings.notifications;
  const set = (patch: Partial<NotificationSettings>): void =>
    onChange({ notifications: patch });

  return (
    <Card title="Notifications" icon="alarm">
      <div className="col" style={{ gap: 14 }}>
        {GROUPS.map((group) => (
          <div className="col" key={group.label} style={{ gap: 7 }}>
            <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
              {group.label.toUpperCase()}
            </span>
            {group.rows.map((row) => (
              <div className="col" key={row.key} style={{ gap: 6 }}>
                <Toggle
                  label={row.label}
                  checked={n[row.key]}
                  onChange={(on) => set({ [row.key]: on })}
                />
                {row.key === 'scheduleWarning' && n.scheduleWarning && (
                  <MinutesField
                    label="Minutes before the session"
                    value={n.scheduleWarningMinutes}
                    onChange={(scheduleWarningMinutes) => set({ scheduleWarningMinutes })}
                  />
                )}
                {row.key === 'breakEndingWarning' && n.breakEndingWarning && (
                  <MinutesField
                    label="Minutes before the break ends"
                    value={n.breakEndingWarningMinutes}
                    onChange={(breakEndingWarningMinutes) =>
                      set({ breakEndingWarningMinutes })
                    }
                  />
                )}
              </div>
            ))}
          </div>
        ))}

        <div className="col" style={{ gap: 7 }}>
          <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
            STYLE
          </span>
          <Toggle
            label="Bring the Cloak window forward for break starts and warnings"
            checked={n.popupWindow}
            onChange={(popupWindow) => set({ popupWindow })}
            hint="As well as the notification, so it is hard to miss."
          />
        </div>

        <p className="dim" style={{ margin: 0, fontSize: 12, lineHeight: 1.55 }}>
          Notifications come from the Cloak window, so they stop while it is closed. Not
          seeing them? In Windows Settings › System › Notifications, check that Cloak is
          allowed and that Do not disturb is off.
        </p>
      </div>
    </Card>
  );
}

/** Comma-separated minutes, checked when the field is left, not on every key. */
function MinutesField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: readonly number[];
  onChange: (next: readonly number[]) => void;
}): JSX.Element {
  const [draft, setDraft] = useState(formatMinutesList(value));
  const [error, setError] = useState<string | null>(null);

  const commit = (): void => {
    const parsed = parseMinutesList(draft);
    if (parsed !== null && parsed.length === 0) {
      setError('Enter at least one, or switch this warning off above.');
      return;
    }
    if (parsed === null) {
      setError('Whole minutes from 1 to 720, separated by commas — up to five of them.');
      return;
    }
    setError(null);
    setDraft(formatMinutesList(parsed));
    onChange(parsed);
  };

  return (
    <div className="col" style={{ gap: 4, paddingLeft: 30 }}>
      <label className="row" style={{ gap: 8, fontSize: 12 }}>
        <span className="dim" style={{ minWidth: 180 }}>
          {label}
        </span>
        <input
          className="field mono"
          style={{ maxWidth: 140 }}
          value={draft}
          aria-label={label}
          inputMode="numeric"
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commit();
          }}
        />
      </label>
      {error !== null && (
        <span
          className="row"
          style={{ gap: 6, color: 'var(--tone-danger)', fontSize: 11.5 }}
        >
          <Icon name="alert" size={12} /> {error}
        </span>
      )}
    </div>
  );
}

const HINT_ROWS: readonly { readonly id: HintId; readonly label: string }[] = [
  { id: 'extension', label: 'When the browser extension is not connected' },
  { id: 'lightSchedules', label: 'When every scheduled session runs at Light lockdown' },
  { id: 'deadSchedules', label: 'When a schedule is switched on but can never start' },
];

export function HintsCard({
  hints,
  onChange,
}: {
  hints: HintPreferences;
  onChange: (next: HintPreferences) => void;
}): JSX.Element {
  return (
    <Card title="Dashboard hints" icon="alert">
      <div className="col" style={{ gap: 10 }}>
        {HINT_ROWS.map((row) => (
          <Toggle
            key={row.id}
            label={row.label}
            checked={hints[row.id]}
            onChange={(on) => onChange({ ...hints, [row.id]: on })}
          />
        ))}
        <p className="dim" style={{ margin: 0, fontSize: 12 }}>
          A hint you dismiss with “Don’t show again” is switched off here, and can be
          switched back on.
        </p>
      </div>
    </Card>
  );
}
