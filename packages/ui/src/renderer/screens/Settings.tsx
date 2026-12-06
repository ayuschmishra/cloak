import { useState, type JSX } from 'react';
import type { StopCodeKind, StopCodeStatus } from '@cloak/shared';
import { validateStopCode } from '@cloak/shared';
import { Banner, Card, Chip, Segmented } from '../components/primitives.js';
import { Icon } from '../components/Icon.js';
import { SettingSwitch } from '../components/ct.js';
import { dayLabel } from '../core/format.js';
import type { Preferences } from '../core/preferences.js';
import type { AppSettingsPatch, ShellState } from '../../shell/app-settings.js';
import {
  HintsCard,
  NotificationsCard,
  StartupCard,
} from '../components/AppSettingsCards.js';

/**
 * Settings — currently the stop code, which is the only setting that changes how
 * a session can end.
 *
 * The framing of this screen is the feature. A stop code is not a security
 * measure and pretending otherwise would invite people to treat it as one; it is
 * a choice about how much friction you want between yourself and quitting.
 * Setting one makes leaving easy. Not setting one leaves the 48-hour reset as the
 * only door. Writing one down and leaving it in another room is the oldest trick
 * in this category of software and it works — so the screen says so, rather than
 * leaving people to work it out.
 *
 * It is refused while a session is locked (`settings.setStopCode` is in
 * `FROZEN_WHILE_LOCKED`), which is what stops the code being a mid-session
 * escape hatch rather than a commitment made in advance.
 */
export type SettingsTab = 'preferences' | 'notifications' | 'stop-code' | 'recovery';

export function Settings({
  status,
  locked,
  onSet,
  onClear,
  preferences,
  onPreferences,
  shell,
  onShellChange,
  tab = 'preferences',
  onMasterReset,
  resetLabel,
}: {
  /** Cold Turkey's Settings tabs, plus Cloak's stop code and recovery. */
  tab?: SettingsTab;
  /** Opens the 48-hour reset. */
  onMasterReset?: () => void;
  /** What the reset is doing now, e.g. "running · 47:12:03 left". */
  resetLabel?: string | null;
  status: StopCodeStatus;
  locked: boolean;
  preferences: Preferences;
  onPreferences: (next: Preferences) => void;
  /** The app's own settings, or null until the main process has answered. */
  shell: ShellState | null;
  onShellChange: (patch: AppSettingsPatch) => void;
  /** Resolves with an error message, or null on success. */
  onSet: (code: string, kind: StopCodeKind) => Promise<string | null>;
  onClear: (code: string) => Promise<string | null>;
}): JSX.Element {
  const [kind, setKind] = useState<StopCodeKind>(status.kind ?? 'pin');
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [current, setCurrent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  // The live hint while typing. Suppressed once the form has an error of its own,
  // so the same sentence is never shown twice under the same field.
  const localProblem =
    code === '' || error !== null ? null : validateStopCode(code, kind);

  const save = (): void => {
    const problem = validateStopCode(code, kind);
    if (problem !== null) return setError(problem);
    if (code !== confirm) return setError('The two entries do not match.');
    void onSet(code, kind).then((err) => {
      setError(err);
      if (err === null) {
        setCode('');
        setConfirm('');
        setNotice('Stop code saved. It applies to your next session.');
      }
    });
  };

  const remove = (): void => {
    void onClear(current).then((err) => {
      setError(err);
      if (err === null) {
        setCurrent('');
        setRemoving(false);
        setNotice('Stop code removed. The 48-hour reset is now the only way out.');
      }
    });
  };

  return (
    <div className="ct-page">
      {tab === 'preferences' && (
        <>
          <section className="ct-settings">
            <h2 className="ct-title">Display &amp; formatting</h2>
            <label className="ct-field-row">
              App theme
              <select
                className="field ct-select"
                aria-label="App theme"
                value={preferences.theme}
                onChange={(e) =>
                  onPreferences({
                    ...preferences,
                    theme: e.target.value as Preferences['theme'],
                  })
                }
              >
                <option value="system">System</option>
                <option value="dark">Dark</option>
                <option value="light">Light</option>
              </select>
            </label>
            <label className="ct-field-row">
              First day of the week
              <select
                className="field ct-select"
                aria-label="First day of the week"
                value={String(preferences.firstDayOfWeek)}
                onChange={(e) => {
                  const v = e.target.value;
                  onPreferences({
                    ...preferences,
                    firstDayOfWeek: v === '0' ? 0 : v === '6' ? 6 : 1,
                  });
                }}
              >
                <option value="1">Monday</option>
                <option value="0">Sunday</option>
                <option value="6">Saturday</option>
              </select>
            </label>
            <SettingSwitch
              label="Use 24-hour time"
              checked={preferences.use24Hour}
              onChange={(use24Hour) => onPreferences({ ...preferences, use24Hour })}
              onText="13:00"
              offText="1pm"
            />
          </section>
          {shell !== null && <StartupCard shell={shell} onChange={onShellChange} />}
          <HintsCard
            hints={preferences.hints}
            onChange={(hints) => onPreferences({ ...preferences, hints })}
          />
        </>
      )}
      {tab === 'notifications' &&
        (shell !== null ? (
          <NotificationsCard shell={shell} onChange={onShellChange} />
        ) : (
          <p className="ct-help">Notifications are set in the installed app.</p>
        ))}
      {tab === 'stop-code' && (
        <div className="grid cols-12">
          <div className="span-7">
            <Card
              title="Stop code"
              icon="lock"
              extra={
                status.configured ? (
                  <Chip tone="focus">
                    {status.kind === 'pin' ? 'PIN set' : 'Passphrase set'}
                  </Chip>
                ) : (
                  <Chip>Not set</Chip>
                )
              }
            >
              <div className="col" style={{ gap: 14 }}>
                {locked && (
                  <Banner tone="attention">
                    A session is running, so this cannot be changed until it ends. That is
                    the point of it.
                  </Banner>
                )}
                {notice !== null && (
                  <Banner tone="focus" icon="check">
                    {notice}
                  </Banner>
                )}

                <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>
                  A stop code is a short way out of a running session. Enter it and the
                  session ends — no reason, no hold. It is a deliberate trade: you choose
                  in advance how hard leaving should be.
                </p>
                <p className="dim" style={{ margin: 0, fontSize: 12.5, lineHeight: 1.6 }}>
                  With no code set, the 48-hour reset is the only door, and it takes two
                  days. With one set, leaving is quick. If you want both — quick when you
                  mean it, hard when you do not — set a long one, write it down, and keep
                  it somewhere you have to walk to.
                </p>

                {status.configured && !removing && (
                  <div
                    className="row"
                    style={{
                      gap: 8,
                      fontSize: 12.5,
                      padding: '9px 11px',
                      borderRadius: 9,
                      background: 'var(--tone-focus-soft)',
                      border: '1px solid var(--tone-focus-border)',
                    }}
                  >
                    <Icon name="check" size={14} />
                    <span className="grow">
                      Set{' '}
                      {status.setAtWallClock === null
                        ? ''
                        : dayLabel(status.setAtWallClock)}
                    </span>
                    <button
                      type="button"
                      className="btn sm"
                      disabled={locked}
                      onClick={() => {
                        setRemoving(true);
                        setNotice(null);
                        setError(null);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                )}

                {removing ? (
                  <div className="col" style={{ gap: 10 }}>
                    <span style={{ fontSize: 13, fontWeight: 550 }}>
                      Enter your current {status.kind === 'pin' ? 'PIN' : 'passphrase'} to
                      remove it
                    </span>
                    <p className="dim" style={{ margin: 0, fontSize: 12 }}>
                      Removing it needs the code, so nobody who wanders past your desk can
                      take away your way out.
                    </p>
                    <input
                      className="field"
                      type="password"
                      autoFocus
                      disabled={locked}
                      value={current}
                      autoComplete="off"
                      aria-label="Current stop code"
                      onChange={(e) => {
                        setCurrent(e.target.value);
                        setError(null);
                      }}
                    />
                    <div className="row" style={{ gap: 9 }}>
                      <button
                        type="button"
                        className="btn"
                        disabled={locked || current === ''}
                        onClick={remove}
                      >
                        Remove stop code
                      </button>
                      <button
                        type="button"
                        className="btn ghost"
                        onClick={() => {
                          setRemoving(false);
                          setCurrent('');
                          setError(null);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="col" style={{ gap: 11 }}>
                    <Segmented
                      label="Kind of stop code"
                      value={kind}
                      disabled={locked}
                      onChange={(k) => {
                        setKind(k);
                        setCode('');
                        setConfirm('');
                        setError(null);
                      }}
                      options={[
                        { value: 'pin', label: 'PIN' },
                        { value: 'passphrase', label: 'Passphrase' },
                      ]}
                    />
                    <input
                      className={`field${kind === 'pin' ? ' mono' : ''}`}
                      type="password"
                      inputMode={kind === 'pin' ? 'numeric' : 'text'}
                      disabled={locked}
                      value={code}
                      autoComplete="off"
                      placeholder={
                        locked
                          ? 'unchangeable while a session runs'
                          : kind === 'pin'
                            ? '4 to 12 digits'
                            : 'at least 8 characters'
                      }
                      aria-label={status.configured ? 'New stop code' : 'Stop code'}
                      onChange={(e) => {
                        setCode(e.target.value);
                        setError(null);
                        setNotice(null);
                      }}
                    />
                    <input
                      className={`field${kind === 'pin' ? ' mono' : ''}`}
                      type="password"
                      inputMode={kind === 'pin' ? 'numeric' : 'text'}
                      disabled={locked}
                      value={confirm}
                      autoComplete="off"
                      placeholder="enter it again"
                      aria-label="Confirm stop code"
                      onChange={(e) => {
                        setConfirm(e.target.value);
                        setError(null);
                      }}
                    />
                    {localProblem !== null && (
                      <span className="dim" style={{ fontSize: 11.5 }}>
                        {localProblem}
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn primary"
                      style={{ alignSelf: 'flex-start' }}
                      disabled={locked || code === '' || confirm === ''}
                      onClick={save}
                    >
                      <Icon name="check" size={14} />
                      {status.configured ? 'Replace stop code' : 'Set stop code'}
                    </button>
                  </div>
                )}

                {error !== null && (
                  <span
                    className="row"
                    style={{ gap: 7, color: 'var(--tone-danger)', fontSize: 12.5 }}
                  >
                    <Icon name="alert" size={13} /> {error}
                  </span>
                )}
              </div>
            </Card>
          </div>
          <div className="span-5">
            <Card title="The two ways out" icon="shield">
              <div className="col" style={{ gap: 12, fontSize: 12.5, lineHeight: 1.6 }}>
                <Door
                  icon="lock"
                  title="Your stop code"
                  body="Short. Only exists if you set one, and can only be set or changed between sessions. Wrong guesses cost a few seconds, never more than a minute."
                />
                <Door
                  icon="clock"
                  title="The 48-hour reset"
                  body="Always available, at every lockdown level, whether or not a stop code is set, and whether or not a session is running. Asks for nothing at all — no code, no password, no reason. It takes 48 hours, and the clock keeps running for up to 24 of them while your computer is off."
                />
                <p className="dim" style={{ margin: 0, fontSize: 12 }}>
                  Cloak will never lock you out of your own computer. Both doors stay open
                  for the whole session — one of them is simply slower on purpose.
                  Cancelling a reset part-way starts it again from zero, so it is worth
                  starting as soon as you know you want it.
                </p>
              </div>
            </Card>
          </div>
        </div>
      )}
      {tab === 'recovery' && (
        <section className="ct-settings">
          <h2 className="ct-title">The 48-hour reset</h2>
          <p className="ct-help">
            The way out when your stop code is forgotten or refused. It asks for nothing —
            no code, no password, no reason — and ends any running block after 48 hours.
            The clock keeps running for up to 24 of those hours while your computer is
            off. Cancelling part-way starts it again from zero.
          </p>
          {resetLabel !== null && resetLabel !== undefined && (
            <p className="ct-note">
              <Icon name="clock" size={12} /> Reset {resetLabel}
            </p>
          )}
          {onMasterReset !== undefined && (
            <button
              type="button"
              className="btn danger"
              style={{ alignSelf: 'flex-start' }}
              onClick={onMasterReset}
            >
              <Icon name="alert" size={13} /> Open the 48-hour reset
            </button>
          )}
          <h2 className="ct-title" style={{ marginTop: 18 }}>
            If something goes wrong
          </h2>
          <p className="ct-help">
            Cloak never runs in Windows Safe Mode, and <code>cloak-recover.exe</code> in
            the install folder undoes everything Cloak changed. The steps are in
            RECOVERY.md.
          </p>
        </section>
      )}
    </div>
  );
}

function Door({
  icon,
  title,
  body,
}: {
  icon: 'lock' | 'clock';
  title: string;
  body: string;
}): JSX.Element {
  return (
    <div className="col" style={{ gap: 4 }}>
      <span className="row" style={{ gap: 7, fontWeight: 600 }}>
        <Icon name={icon} size={14} /> {title}
      </span>
      <span className="dim">{body}</span>
    </div>
  );
}
