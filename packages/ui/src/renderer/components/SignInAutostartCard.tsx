import { useEffect, useState, type JSX } from 'react';
import type { Profile, SignInAutostart } from '@cloak/shared';
import {
  AUTOSTART_MAX_MS,
  AUTOSTART_MIN_MS,
  DEFAULT_SIGN_IN_AUTOSTART,
  validateSignInAutostart,
} from '@cloak/shared';
import { Banner, Card, Chip } from './primitives.js';
import { Toggle } from './editors.js';
import { Icon } from './Icon.js';
import type { CoreClient } from '../core/CoreClient.js';
import { humanDuration } from '../core/format.js';
import { WEEKDAY_SHORT } from '../core/ranges.js';

/** Quick picks, in minutes. Any whole number of minutes in range can be typed. */
const LENGTHS = [30, 45, 60, 90, 120, 180, 240] as const;

/**
 * Starting a session when you sign in to Windows, or when the computer wakes —
 * Cold Turkey's sign-in autostart.
 *
 * Read and saved here rather than through the app shell, because nothing else
 * uses it. The service does the watching and the starting (R8), so it works
 * with this window closed; this card only edits what it will do. Read-only
 * while a session is locked — the service refuses `autostart.save` then, the
 * same as editing a schedule.
 */
export function SignInAutostartCard({
  core,
  profiles,
  locked,
  order,
}: {
  core: CoreClient;
  profiles: readonly Profile[];
  locked: boolean;
  /** Day numbers, 0 = Sunday, in the order the app lists a week. */
  order: readonly number[];
}): JSX.Element {
  const [saved, setSaved] = useState<SignInAutostart | null>(null);
  const [draft, setDraft] = useState<SignInAutostart>(DEFAULT_SIGN_IN_AUTOSTART);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void core
      .request('autostart.get', undefined)
      .then((a) => {
        if (cancelled) return;
        setSaved(a);
        setDraft(a.profileId === '' ? { ...a, profileId: profiles[0]?.id ?? '' } : a);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
    // Read once per service. Profiles only seed an empty choice, so a new
    // profile list arriving later must not reset an edit in progress.
  }, [core]);

  const patch = (next: Partial<SignInAutostart>): void => {
    setDraft((d) => ({ ...d, ...next }));
    setNotice(null);
    setError(null);
  };
  const toggleDay = (day: number): void =>
    patch({
      daysOfWeek: draft.daysOfWeek.includes(day)
        ? draft.daysOfWeek.filter((d) => d !== day)
        : [...draft.daysOfWeek, day].sort((a, b) => a - b),
    });

  const issues = validateSignInAutostart(draft);
  const changed = saved === null || JSON.stringify(saved) !== JSON.stringify(draft);
  const minutes = Math.round(draft.durationMs / 60_000);

  const save = (): void => {
    void core
      .request('autostart.save', { autostart: draft })
      .then(() => {
        setSaved(draft);
        setNotice(
          draft.enabled
            ? 'Saved. Cloak starts this session the next time you sign in on one of these days.'
            : 'Saved. Nothing starts at sign-in.',
        );
      })
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : String(err)),
      );
  };

  return (
    <Card
      title="When I sign in"
      icon="user"
      extra={saved?.enabled === true ? <Chip tone="focus">On</Chip> : <Chip>Off</Chip>}
    >
      <div className="col" style={{ gap: 12 }}>
        {locked && (
          <Banner tone="attention">
            A session is running, so this cannot be changed until it ends.
          </Banner>
        )}
        <Toggle
          label="Start a session when I sign in to Windows"
          checked={draft.enabled}
          disabled={locked}
          onChange={(enabled) => patch({ enabled })}
          hint="Started by the Cloak service, so it happens whether or not this window is open. If a session is already running, nothing new starts."
        />

        {draft.enabled && (
          <>
            <div className="col" style={{ gap: 5 }}>
              <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
                PROFILE
              </span>
              <div className="row wrap" style={{ gap: 5 }}>
                {profiles.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`btn sm${p.id === draft.profileId ? ' primary' : ''}`}
                    aria-pressed={p.id === draft.profileId}
                    disabled={locked}
                    onClick={() => patch({ profileId: p.id })}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="col" style={{ gap: 5 }}>
              <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
                FOR
              </span>
              <div className="row wrap" style={{ gap: 5, alignItems: 'center' }}>
                {LENGTHS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`btn sm${m === minutes ? ' primary' : ''}`}
                    aria-pressed={m === minutes}
                    disabled={locked}
                    onClick={() => patch({ durationMs: m * 60_000 })}
                  >
                    {humanDuration(m * 60_000)}
                  </button>
                ))}
                <input
                  className="field mono"
                  type="number"
                  min={AUTOSTART_MIN_MS / 60_000}
                  max={AUTOSTART_MAX_MS / 60_000}
                  step={1}
                  style={{ width: 90 }}
                  aria-label="Minutes"
                  disabled={locked}
                  value={minutes}
                  onChange={(e) => patch({ durationMs: Number(e.target.value) * 60_000 })}
                />
                <span className="dim" style={{ fontSize: 12 }}>
                  minutes
                </span>
              </div>
            </div>

            <div className="col" style={{ gap: 5 }}>
              <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
                ON
              </span>
              <div className="row wrap" style={{ gap: 5 }}>
                {order.map((day) => (
                  <button
                    key={day}
                    type="button"
                    className={`btn sm${draft.daysOfWeek.includes(day) ? ' primary' : ''}`}
                    aria-pressed={draft.daysOfWeek.includes(day)}
                    disabled={locked}
                    onClick={() => toggleDay(day)}
                  >
                    {WEEKDAY_SHORT[day]}
                  </button>
                ))}
              </div>
            </div>

            <Toggle
              label="Also when the computer wakes from sleep"
              checked={draft.onWake}
              disabled={locked}
              onChange={(onWake) => patch({ onWake })}
              hint="Waking is noticed from a gap in time, so moving the clock forward by hand counts as waking too."
            />
          </>
        )}

        {issues.length > 0 && (
          <span
            className="row"
            style={{ gap: 7, color: 'var(--tone-danger)', fontSize: 12.5 }}
          >
            <Icon name="alert" size={13} /> {issues.map((i) => i.message).join(' ')}
          </span>
        )}
        {error !== null && <Banner tone="danger">{error}</Banner>}
        {notice !== null && (
          <Banner tone="focus" icon="check">
            {notice}
          </Banner>
        )}

        {!locked && (
          <button
            type="button"
            className="btn primary"
            style={{ alignSelf: 'flex-start' }}
            disabled={!changed || issues.length > 0 || saved === null}
            onClick={save}
          >
            <Icon name="check" size={14} /> Save
          </button>
        )}
      </div>
    </Card>
  );
}
