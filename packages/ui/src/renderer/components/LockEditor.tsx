import { type JSX } from 'react';
import type { LockSpec, LockWindow } from '@cloak/shared';
import { LEAD_MAX_MS, validateLockSpec } from '@cloak/shared';
import { Banner, Segmented } from './primitives.js';
import { Slider } from './editors.js';
import { humanDuration, minuteOfDayLabel } from '../core/format.js';
import { WEEKDAY_SHORT, weekdayOrder } from '../core/ranges.js';

/**
 * Choosing how a running session lets you out — Cold Turkey's "Add Lock", mapped
 * onto the five lock kinds the engine already enforces (see `shared/types/lock`).
 *
 * The one thing this editor must never let a user do is choose a lock that has no
 * way out, so the 48-hour reset banner is not decoration: it is the promise that
 * makes every other choice here safe to make. `canAttemptStop` in the engine is
 * what actually honours each kind; this is only the picker for it.
 */

const LOCK_KINDS: readonly {
  readonly value: LockSpec['kind'];
  readonly label: string;
}[] = [
  { value: 'password', label: 'Stop code' },
  { value: 'timer', label: 'Timer' },
  { value: 'delay', label: 'Delay' },
  { value: 'timeRange', label: 'Time window' },
  { value: 'schedule', label: 'Protected block' },
];

const DESCRIPTION: Record<LockSpec['kind'], string> = {
  password: 'The everyday lock: your stop code ends the session the moment you type it.',
  timer:
    'No code ends it early — the session runs until its time is up. The 48-hour reset is the only door before then.',
  delay:
    'The stop code still works, but only after a wait you set first — a cooling-off period against a moment of weakness.',
  timeRange:
    'The stop code works only during the hours you choose, and is refused the rest of the day.',
  schedule:
    'The stop code is refused during a block you set — and for a lead time before it opens, so you cannot slip out just beforehand.',
};

/** 9am–5pm, weekdays — a sensible first window so the editor is never empty. */
const DEFAULT_WINDOW: LockWindow = Object.freeze({
  daysOfWeek: [1, 2, 3, 4, 5],
  startMinuteOfDay: 9 * 60,
  endMinuteOfDay: 17 * 60,
});

/** Five minutes — long enough to matter, short enough not to be a punishment. */
const DEFAULT_DELAY_MS = 5 * 60_000;

/**
 * Switch to a new lock kind, carrying across what still applies: a window is
 * kept when moving between the two window locks, so renaming the polarity does
 * not silently throw away the days and times the user just set.
 */
function withKind(prev: LockSpec, kind: LockSpec['kind']): LockSpec {
  const window: LockWindow =
    prev.kind === 'timeRange' || prev.kind === 'schedule'
      ? {
          daysOfWeek: prev.daysOfWeek,
          startMinuteOfDay: prev.startMinuteOfDay,
          endMinuteOfDay: prev.endMinuteOfDay,
        }
      : DEFAULT_WINDOW;
  switch (kind) {
    case 'password':
      return { kind: 'password' };
    case 'timer':
      return { kind: 'timer' };
    case 'delay':
      return {
        kind: 'delay',
        delayMs: prev.kind === 'delay' ? prev.delayMs : DEFAULT_DELAY_MS,
      };
    case 'timeRange':
      return { kind: 'timeRange', ...window };
    case 'schedule':
      return {
        kind: 'schedule',
        ...window,
        leadMs: prev.kind === 'schedule' ? prev.leadMs : LEAD_MAX_MS,
      };
  }
}

export function LockEditor({
  lock,
  locked,
  onChange,
}: {
  lock: LockSpec;
  locked: boolean;
  onChange: (lock: LockSpec) => void;
}): JSX.Element {
  const issues = validateLockSpec(lock);
  return (
    <div className="col" style={{ gap: 12 }}>
      <Segmented
        label="Lock type"
        value={lock.kind}
        disabled={locked}
        onChange={(kind) => onChange(withKind(lock, kind))}
        options={LOCK_KINDS}
      />
      <p className="dim" style={{ margin: 0, fontSize: 12.2, lineHeight: 1.55 }}>
        {DESCRIPTION[lock.kind]}
      </p>

      {lock.kind === 'delay' && (
        <div className="col" style={{ gap: 6 }}>
          <Slider
            label="Wait before the code works"
            value={lock.delayMs / 60_000}
            min={1}
            max={720}
            suffix="min"
            disabled={locked}
            onChange={(m) => onChange({ kind: 'delay', delayMs: m * 60_000 })}
          />
          <span className="dim" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
            Cooling-off of {humanDuration(lock.delayMs)}. Anything longer and the 48-hour
            reset is the shorter wait anyway.
          </span>
        </div>
      )}

      {(lock.kind === 'timeRange' || lock.kind === 'schedule') && (
        <LockWindowEditor
          window={lock}
          locked={locked}
          onChange={(window) =>
            onChange(
              lock.kind === 'schedule'
                ? { kind: 'schedule', ...window, leadMs: lock.leadMs }
                : { kind: 'timeRange', ...window },
            )
          }
        />
      )}

      {lock.kind === 'schedule' && (
        <div className="col" style={{ gap: 6 }}>
          <Slider
            label="Lock this long before the block"
            value={lock.leadMs / 60_000}
            min={15}
            max={1440}
            suffix="min"
            disabled={locked}
            onChange={(m) => onChange({ ...lock, leadMs: m * 60_000 })}
          />
          <span className="dim" style={{ fontSize: 11.5, lineHeight: 1.5 }}>
            The door closes {humanDuration(lock.leadMs)} before the block starts, so you
            can’t slip out just beforehand.
          </span>
        </div>
      )}

      {issues.length > 0 && (
        <Banner tone="danger">{issues.map((i) => i.message).join(' ')}</Banner>
      )}

      <Banner tone="focus" icon="lock">
        However you lock it, the <strong>48-hour reset</strong> always works — you can
        never lock yourself out for good.
      </Banner>
    </div>
  );
}

function LockWindowEditor({
  window,
  locked,
  onChange,
}: {
  window: LockWindow;
  locked: boolean;
  onChange: (window: LockWindow) => void;
}): JSX.Element {
  const order = weekdayOrder(1);
  const toggleDay = (d: number): void =>
    onChange({
      ...window,
      daysOfWeek: window.daysOfWeek.includes(d)
        ? window.daysOfWeek.filter((x) => x !== d)
        : [...window.daysOfWeek, d].sort((a, b) => a - b),
    });
  const wraps = window.endMinuteOfDay <= window.startMinuteOfDay;
  return (
    <div className="col" style={{ gap: 9 }}>
      <div
        className="row wrap"
        style={{ gap: 5 }}
        role="group"
        aria-label="Days of the week"
      >
        {order.map((i) => (
          <button
            key={i}
            type="button"
            className={`btn sm${window.daysOfWeek.includes(i) ? ' primary' : ''}`}
            aria-pressed={window.daysOfWeek.includes(i)}
            disabled={locked}
            onClick={() => toggleDay(i)}
          >
            {WEEKDAY_SHORT[i]}
          </button>
        ))}
      </div>
      <div className="row" style={{ gap: 10 }}>
        <TimeField
          label="From"
          minute={window.startMinuteOfDay}
          disabled={locked}
          onChange={(startMinuteOfDay) => onChange({ ...window, startMinuteOfDay })}
        />
        <TimeField
          label="To"
          minute={window.endMinuteOfDay}
          disabled={locked}
          onChange={(endMinuteOfDay) => onChange({ ...window, endMinuteOfDay })}
        />
      </div>
      {wraps && (
        <span className="dim" style={{ fontSize: 12 }}>
          Runs past midnight.
        </span>
      )}
    </div>
  );
}

function TimeField({
  label,
  minute,
  disabled,
  onChange,
}: {
  label: string;
  minute: number;
  disabled: boolean;
  onChange: (minute: number) => void;
}): JSX.Element {
  return (
    <label className="col grow" style={{ gap: 5 }}>
      <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
        {label.toUpperCase()}
      </span>
      <input
        className="field mono"
        type="time"
        value={minuteOfDayLabel(minute)}
        aria-label={label}
        disabled={disabled}
        onChange={(e) => {
          const [h, m] = e.target.value.split(':');
          if (h === undefined || m === undefined) return;
          onChange(Number(h) * 60 + Number(m));
        }}
      />
    </label>
  );
}
