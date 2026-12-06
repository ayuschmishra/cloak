import type { JSX } from 'react';
import { humanDuration } from '../core/format.js';

export interface TimelineBar {
  /** Hour of day, 0-23. */
  readonly hour: number;
  readonly focusedMs: number;
  readonly blockedAttempts: number;
  /** Time inside a scheduled block that was not actually spent focused. */
  readonly scheduledMs?: number;
}

/**
 * The day's focus, hour by hour.
 *
 * Three tones, each meaning something different: green for time actually spent
 * focused, blue for time that was scheduled but unused, and an amber cap on the
 * hours where something was blocked. Reading it top-down tells you where the
 * plan and the day diverged.
 */
export function TimelineChart({
  bars,
  maxMs = 60 * 60_000,
}: {
  bars: readonly TimelineBar[];
  maxMs?: number;
}): JSX.Element {
  return (
    <div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${String(bars.length)}, minmax(0, 1fr))`,
          gap: 3,
          alignItems: 'end',
          height: 112,
        }}
      >
        {bars.map((b) => {
          const focus = Math.max(0, Math.min(1, b.focusedMs / maxMs));
          const scheduled = Math.max(
            0,
            Math.min(1 - focus, (b.scheduledMs ?? 0) / maxMs),
          );
          const isEmpty = b.focusedMs === 0 && scheduled === 0;
          return (
            <div
              key={b.hour}
              title={`${String(b.hour).padStart(2, '0')}:00 — ${humanDuration(b.focusedMs)} focused${
                b.blockedAttempts > 0 ? `, ${String(b.blockedAttempts)} blocked` : ''
              }`}
              style={{
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'flex-end',
                gap: 3,
              }}
            >
              {b.blockedAttempts > 0 && (
                <span
                  style={{
                    height: 4,
                    borderRadius: 2,
                    background: 'var(--tone-attention-bright)',
                    opacity: Math.min(1, 0.4 + b.blockedAttempts / 10),
                  }}
                />
              )}
              {scheduled > 0 && (
                <span
                  style={{
                    height: `${String(scheduled * 100)}%`,
                    borderRadius: '4px 4px 0 0',
                    background: 'var(--tone-time-vivid)',
                    transition: 'height 0.5s var(--ease)',
                  }}
                />
              )}
              <span
                style={{
                  height: `${String(Math.max(focus * 100, isEmpty ? 3 : 8))}%`,
                  borderRadius: scheduled > 0 ? '0 0 4px 4px' : 4,
                  background: isEmpty
                    ? 'var(--surface-sunken)'
                    : 'linear-gradient(180deg, var(--tone-focus-bright), var(--tone-focus))',
                  transition: 'height 0.5s var(--ease)',
                }}
              />
            </div>
          );
        })}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${String(bars.length)}, minmax(0, 1fr))`,
          gap: 3,
          marginTop: 7,
          fontSize: 10,
          color: 'var(--text-3)',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        {bars.map((b, i) => (
          <span key={b.hour} style={{ textAlign: 'center' }}>
            {i % 3 === 0 ? `${String(b.hour).padStart(2, '0')}` : ''}
          </span>
        ))}
      </div>
    </div>
  );
}

/** The week strip: seven columns, one per day, with today picked out. */
export function WeekChart({
  days,
  goalMs,
}: {
  days: readonly { label: string; focusedMs: number; today: boolean }[];
  goalMs: number;
}): JSX.Element {
  const max = Math.max(goalMs, ...days.map((d) => d.focusedMs)) || 1;
  const goalFraction = goalMs / max;

  return (
    <div style={{ position: 'relative' }}>
      {/* The goal line is a time reference, not an achievement, so it reads blue. */}
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: `${String(22 + goalFraction * 110)}px`,
          borderTop: '1px dashed var(--tone-time-border)',
          pointerEvents: 'none',
        }}
        aria-hidden="true"
      />
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', height: 132 }}>
        {days.map((d) => {
          const fraction = d.focusedMs / max;
          const met = d.focusedMs >= goalMs;
          return (
            <div
              key={d.label}
              className="col"
              style={{ flex: 1, alignItems: 'center', gap: 7, height: '100%' }}
            >
              <div
                className="col"
                style={{ flex: 1, width: '100%', justifyContent: 'flex-end' }}
              >
                <span
                  title={`${d.label}: ${humanDuration(d.focusedMs)}`}
                  style={{
                    height: `${String(Math.max(fraction * 100, 4))}%`,
                    borderRadius: 6,
                    background: d.today
                      ? 'linear-gradient(180deg, var(--tone-time-grad-to), var(--tone-time-grad-from))'
                      : met
                        ? 'linear-gradient(180deg, var(--tone-focus-bright), var(--tone-focus))'
                        : d.focusedMs > 0
                          ? 'var(--tone-focus-border)'
                          : 'var(--surface-sunken)',
                    transition: 'height 0.5s var(--ease)',
                  }}
                />
              </div>
              <span
                style={{
                  fontSize: 11,
                  color: d.today ? 'var(--tone-time)' : 'var(--text-3)',
                  fontWeight: d.today ? 650 : 500,
                }}
              >
                {d.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
