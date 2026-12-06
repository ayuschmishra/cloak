import { useRef, useState, type JSX } from 'react';
import type { FirstDayOfWeek, Profile, ScheduleRule } from '@cloak/shared';
import { MINUTES_PER_DAY, nextFireAt } from '@cloak/shared';
import { Dialog } from './ct.js';
import { RuleEditor } from './RuleEditor.js';
import { SignInAutostartCard } from './SignInAutostartCard.js';
import type { CoreClient } from '../core/CoreClient.js';
import { dayLabel, minuteOfDayLabel, timeOfDay } from '../core/format.js';
import { WEEKDAY_SHORT, parseLocalDate, weekdayOrder } from '../core/ranges.js';

/** Height of one hour on the grid, in pixels. */
const HOUR_PX = 18;
const STEP = 15;

interface Piece {
  readonly rule: ScheduleRule;
  readonly day: number;
  readonly start: number;
  readonly end: number;
}

/** A recurring rule as boxes on the week, split where it crosses midnight. */
function piecesOf(rule: ScheduleRule): Piece[] {
  if (rule.daysOfWeek.length === 0) return [];
  const out: Piece[] = [];
  for (const day of rule.daysOfWeek) {
    if (rule.endMinuteOfDay > rule.startMinuteOfDay) {
      out.push({ rule, day, start: rule.startMinuteOfDay, end: rule.endMinuteOfDay });
    } else {
      out.push({ rule, day, start: rule.startMinuteOfDay, end: MINUTES_PER_DAY });
      if (rule.endMinuteOfDay > 0) {
        out.push({ rule, day: (day + 1) % 7, start: 0, end: rule.endMinuteOfDay });
      }
    }
  }
  return out;
}

/**
 * A block's schedule — Cold Turkey's weekly grid.
 *
 * Drag on an empty part of a day to add a time slot; click a slot to change
 * its times or days. Other blocks' slots are shown in grey. One-time slots,
 * which have a date rather than weekdays, are listed under the grid.
 */
export function ScheduleDialog({
  profile,
  profiles,
  schedules,
  nowWallClock,
  locked,
  firstDayOfWeek,
  core,
  onSave,
  onDelete,
  onClose,
}: {
  profile: Profile;
  profiles: readonly Profile[];
  schedules: readonly ScheduleRule[];
  nowWallClock: number;
  locked: boolean;
  firstDayOfWeek: FirstDayOfWeek;
  core?: CoreClient | undefined;
  onSave: (rule: ScheduleRule) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}): JSX.Element {
  const order = weekdayOrder(firstDayOfWeek);
  const [showOthers, setShowOthers] = useState(true);
  const [editing, setEditing] = useState<ScheduleRule | null>(null);
  const [drag, setDrag] = useState<{ day: number; from: number; to: number } | null>(
    null,
  );
  const gridRef = useRef<HTMLDivElement>(null);

  const mine = schedules.filter((s) => s.profileId === profile.id);
  const others = schedules.filter((s) => s.profileId !== profile.id && s.enabled);
  const oneTime = mine.filter((s) => s.daysOfWeek.length === 0);

  const blank = (patch: Partial<ScheduleRule> = {}): ScheduleRule => ({
    id: `sch-${String(Math.floor(nowWallClock)).slice(-8)}-${Math.random().toString(36).slice(2, 7)}`,
    enabled: true,
    profileId: profile.id,
    daysOfWeek: [1, 2, 3, 4, 5],
    startMinuteOfDay: 9 * 60,
    endMinuteOfDay: 12 * 60,
    date: null,
    label: profile.name,
    ...patch,
  });

  const minuteAt = (clientY: number, col: HTMLElement): number => {
    const r = col.getBoundingClientRect();
    const m = ((clientY - r.top) / (HOUR_PX * 24)) * MINUTES_PER_DAY;
    return Math.max(0, Math.min(MINUTES_PER_DAY, Math.round(m / STEP) * STEP));
  };

  const finishDrag = (): void => {
    if (drag === null) return;
    const a = Math.min(drag.from, drag.to);
    const b = Math.max(drag.from, drag.to);
    setDrag(null);
    if (b - a < STEP) return;
    const rule = blank({
      daysOfWeek: [drag.day],
      startMinuteOfDay: a,
      endMinuteOfDay: b % MINUTES_PER_DAY,
    });
    onSave(rule);
    setEditing(rule);
  };

  return (
    <Dialog
      wide
      title={`When is '${profile.name}' blocked?`}
      onClose={onClose}
      footer={
        <button type="button" className="btn primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="ct-sched-top">
        <span className="ct-note" style={{ margin: 0 }}>
          {mine.length === 0
            ? 'Not scheduled — this block runs only when you switch it on.'
            : `${String(mine.length)} time slot${mine.length === 1 ? '' : 's'}. The block starts on its own at each one, even with Cloak closed.`}
        </span>
        <label className="ct-check">
          <input
            type="checkbox"
            checked={showOthers}
            onChange={(e) => setShowOthers(e.target.checked)}
          />
          Display other blocks
        </label>
        {!locked && (
          <button type="button" className="btn sm" onClick={() => setEditing(blank())}>
            + Add time slot
          </button>
        )}
      </div>

      <div className="ct-week" ref={gridRef} onMouseLeave={() => setDrag(null)}>
        <div className="ct-week-hours">
          {Array.from({ length: 24 }, (_, h) => (
            <span key={h} style={{ height: HOUR_PX }}>
              {h % 3 === 0 ? minuteOfDayLabel(h * 60) : ''}
            </span>
          ))}
        </div>
        {order.map((day) => (
          <div className="ct-week-day" key={day}>
            <span className="ct-week-head">{WEEKDAY_SHORT[day]}</span>
            <div
              className="ct-week-col"
              data-day={day}
              style={{ height: HOUR_PX * 24 }}
              onMouseDown={(e) => {
                if (locked || e.target !== e.currentTarget) return;
                const m = minuteAt(e.clientY, e.currentTarget);
                setDrag({ day, from: m, to: m + STEP });
              }}
              onMouseMove={(e) => {
                if (drag === null || drag.day !== day) return;
                setDrag({ ...drag, to: minuteAt(e.clientY, e.currentTarget) });
              }}
              onMouseUp={finishDrag}
            >
              {showOthers &&
                others
                  .flatMap(piecesOf)
                  .filter((p) => p.day === day)
                  .map((p) => (
                    <span
                      key={`o-${p.rule.id}-${String(p.start)}`}
                      className="ct-slot other"
                      style={{
                        top: (p.start / 60) * HOUR_PX,
                        height: ((p.end - p.start) / 60) * HOUR_PX,
                      }}
                      title={`${profiles.find((x) => x.id === p.rule.profileId)?.name ?? 'Another block'}: ${minuteOfDayLabel(p.rule.startMinuteOfDay)}–${minuteOfDayLabel(p.rule.endMinuteOfDay)}`}
                    />
                  ))}
              {mine
                .flatMap(piecesOf)
                .filter((p) => p.day === day)
                .map((p) => (
                  <button
                    type="button"
                    key={`m-${p.rule.id}-${String(p.start)}`}
                    className={`ct-slot${p.rule.enabled ? '' : ' paused'}`}
                    style={{
                      top: (p.start / 60) * HOUR_PX,
                      height: ((p.end - p.start) / 60) * HOUR_PX,
                    }}
                    aria-label={`${WEEKDAY_SHORT[day] ?? ''} ${minuteOfDayLabel(p.rule.startMinuteOfDay)} to ${minuteOfDayLabel(p.rule.endMinuteOfDay)}`}
                    onClick={() => setEditing(p.rule)}
                  >
                    {p.end - p.start >= 45 &&
                      `${minuteOfDayLabel(p.rule.startMinuteOfDay)}–${minuteOfDayLabel(p.rule.endMinuteOfDay)}`}
                  </button>
                ))}
              {drag?.day === day && (
                <span
                  className="ct-slot drafting"
                  style={{
                    top: (Math.min(drag.from, drag.to) / 60) * HOUR_PX,
                    height: (Math.abs(drag.to - drag.from) / 60) * HOUR_PX,
                  }}
                />
              )}
            </div>
          </div>
        ))}
      </div>

      {oneTime.length > 0 && (
        <div className="ct-once">
          <span className="ct-sub">One-time slots</span>
          {oneTime.map((r) => {
            const date = r.date === null ? null : parseLocalDate(r.date);
            return (
              <button
                key={r.id}
                type="button"
                className="ct-once-row"
                onClick={() => setEditing(r)}
              >
                {date === null ? 'one time' : dayLabel(date)} ·{' '}
                {minuteOfDayLabel(r.startMinuteOfDay)}–
                {minuteOfDayLabel(r.endMinuteOfDay)}
              </button>
            );
          })}
        </div>
      )}

      {mine.length > 0 && (
        <p className="ct-help">
          {(() => {
            const next = mine
              .filter((r) => r.enabled)
              .map((r) => nextFireAt(r, nowWallClock))
              .filter((n): n is number => n !== null)
              .sort((a, b) => a - b)[0];
            return next === undefined
              ? 'None of these slots will start again.'
              : `Next start: ${dayLabel(next)} at ${timeOfDay(next)}.`;
          })()}{' '}
          Times follow your computer&rsquo;s clock. A slot that comes due while another
          block is running is skipped.
        </p>
      )}

      {editing !== null && !locked && (
        <div className="ct-slot-panel">
          <RuleEditor
            key={editing.id}
            rule={editing}
            profiles={profiles}
            order={order}
            nowWallClock={nowWallClock}
            onCancel={() => setEditing(null)}
            onSave={(rule) => {
              onSave(rule);
              setEditing(null);
            }}
            onDelete={() => {
              onDelete(editing.id);
              setEditing(null);
            }}
          />
        </div>
      )}

      {core !== undefined && (
        <div className="ct-autostart">
          <SignInAutostartCard
            core={core}
            profiles={profiles}
            locked={locked}
            order={order}
          />
        </div>
      )}
    </Dialog>
  );
}
