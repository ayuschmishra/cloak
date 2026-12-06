import { useState, type JSX } from 'react';
import type { Profile, ScheduleRule } from '@cloak/shared';
import { validateSchedule, windowLengthMs } from '@cloak/shared';
import { Banner, Segmented } from './primitives.js';
import { Toggle } from './editors.js';
import { Icon } from './Icon.js';
import { humanDuration, minuteOfDayLabel } from '../core/format.js';
import { WEEKDAY_SHORT, localDateOf } from '../core/ranges.js';

/**
 * One time slot of a block's schedule: which days, from when to when, or one
 * date. Opened from the weekly grid in a block's Schedule dialog.
 */
export function RuleEditor({
  rule,
  profiles,
  order,
  nowWallClock,
  onSave,
  onCancel,
  onDelete,
}: {
  rule: ScheduleRule;
  profiles: readonly Profile[];
  order: readonly number[];
  nowWallClock: number;
  onSave: (rule: ScheduleRule) => void;
  onCancel: () => void;
  onDelete: () => void;
}): JSX.Element {
  const [draft, setDraft] = useState(rule);
  // A one-time block is a rule with no weekdays and a date — the engine has
  // always supported it (`appliesOn`), the editor just never offered it.
  const oneTime = draft.daysOfWeek.length === 0;
  // Kept while switching back and forth, so trying "One time" and returning
  // does not cost the days already picked.
  const [lastDays, setLastDays] = useState(
    rule.daysOfWeek.length === 0 ? [1, 2, 3, 4, 5] : rule.daysOfWeek,
  );
  const issues = validateSchedule(draft);
  const lengthMs = windowLengthMs(draft);

  const patch = (next: Partial<ScheduleRule>): void => {
    setDraft((d) => ({ ...d, ...next }));
  };
  const toggleDay = (day: number): void => {
    patch({
      daysOfWeek: draft.daysOfWeek.includes(day)
        ? draft.daysOfWeek.filter((d) => d !== day)
        : [...draft.daysOfWeek, day].sort((a, b) => a - b),
    });
  };

  return (
    <div className="ct-slot-editor">
      <div className="col" style={{ gap: 13 }}>
        <input
          className="field"
          value={draft.label}
          aria-label="Slot name"
          placeholder="Morning study"
          onChange={(e) => patch({ label: e.target.value })}
        />

        <div className="col" style={{ gap: 5 }}>
          <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
            BLOCK
          </span>
          <div className="row wrap" style={{ gap: 5 }}>
            {profiles.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`btn sm${p.id === draft.profileId ? ' primary' : ''}`}
                aria-pressed={p.id === draft.profileId}
                onClick={() => patch({ profileId: p.id })}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>

        <div className="col" style={{ gap: 6 }}>
          <span className="dim" style={{ fontSize: 11.5, fontWeight: 600 }}>
            REPEATS
          </span>
          <Segmented
            label="Repeats"
            value={oneTime ? 'once' : 'weekly'}
            onChange={(v) => {
              if (v === 'once' && !oneTime) {
                setLastDays(draft.daysOfWeek);
                patch({
                  daysOfWeek: [],
                  date: draft.date ?? localDateOf(nowWallClock),
                });
              } else if (v === 'weekly' && oneTime) {
                patch({ daysOfWeek: lastDays, date: null });
              }
            }}
            options={[
              { value: 'weekly', label: 'Every week' },
              { value: 'once', label: 'One time' },
            ]}
          />
          {oneTime ? (
            <input
              className="field"
              type="date"
              aria-label="Date"
              style={{ maxWidth: 190 }}
              value={draft.date ?? ''}
              onChange={(e) =>
                patch({ date: e.target.value === '' ? null : e.target.value })
              }
            />
          ) : (
            <div className="row wrap" style={{ gap: 5 }}>
              {order.map((i) => {
                const d = WEEKDAY_SHORT[i] ?? '';
                return (
                  <button
                    key={d}
                    type="button"
                    className={`btn sm${draft.daysOfWeek.includes(i) ? ' primary' : ''}`}
                    aria-pressed={draft.daysOfWeek.includes(i)}
                    onClick={() => toggleDay(i)}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="row" style={{ gap: 10 }}>
          <TimeField
            label="Starts"
            minute={draft.startMinuteOfDay}
            onChange={(startMinuteOfDay) => patch({ startMinuteOfDay })}
          />
          <TimeField
            label="Ends"
            minute={draft.endMinuteOfDay}
            onChange={(endMinuteOfDay) => patch({ endMinuteOfDay })}
          />
        </div>

        <span className="dim" style={{ fontSize: 12 }}>
          {lengthMs > 0 ? humanDuration(lengthMs) : 'empty block'}
          {draft.endMinuteOfDay <= draft.startMinuteOfDay && lengthMs > 0 && (
            <> · runs past midnight</>
          )}
        </span>

        <Toggle
          label="Active"
          checked={draft.enabled}
          onChange={(enabled) => patch({ enabled })}
          hint="A paused block keeps its settings and never fires."
        />

        {issues.length > 0 && (
          <Banner tone="danger">{issues.map((i) => i.message).join(' ')}</Banner>
        )}

        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className="btn primary grow"
            disabled={issues.length > 0}
            onClick={() => onSave(draft)}
          >
            <Icon name="check" size={14} /> Save slot
          </button>
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn danger" onClick={onDelete}>
            <Icon name="x" size={13} />
          </button>
        </div>
      </div>
    </div>
  );
}

function TimeField({
  label,
  minute,
  onChange,
}: {
  label: string;
  minute: number;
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
        onChange={(e) => {
          const [h, m] = e.target.value.split(':');
          if (h === undefined || m === undefined) return;
          onChange(Number(h) * 60 + Number(m));
        }}
      />
    </label>
  );
}
