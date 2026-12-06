import type { JSX } from 'react';
import { humanDuration } from '../core/format.js';

/**
 * The day in fifteen-minute blocks.
 *
 * Sixteen columns of four, one row per waking hour, so a whole day fits in a
 * card. The shape of a good day — solid green runs broken by amber flecks — is
 * readable before any number is.
 */
export type BlockState = 'idle' | 'focused' | 'blocked' | 'scheduled';

export interface DayBlock {
  /** Minutes from midnight at which this block starts. */
  readonly startMinute: number;
  readonly state: BlockState;
}

const CLASS: Record<BlockState, string> = {
  idle: '',
  focused: 'focused',
  blocked: 'blocked',
  scheduled: 'scheduled',
};

const LABEL: Record<BlockState, string> = {
  idle: 'no session',
  focused: 'focused',
  blocked: 'focused — something was blocked',
  scheduled: 'scheduled session',
};

function label(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function DayGrid({
  blocks,
  nowMinute,
  focusedMs,
  goalMs,
}: {
  blocks: readonly DayBlock[];
  nowMinute: number;
  focusedMs: number;
  goalMs: number;
}): JSX.Element {
  const pct = goalMs === 0 ? 0 : Math.round((focusedMs / goalMs) * 100);

  return (
    <div className="col" style={{ gap: 13 }}>
      <div className="row between" style={{ alignItems: 'flex-end' }}>
        <div className="col" style={{ gap: 1 }}>
          <span className="stat-value">{humanDuration(focusedMs)}</span>
          <span className="stat-label">focused today</span>
        </div>
        <div className="col" style={{ gap: 1, alignItems: 'flex-end' }}>
          <span
            style={{
              fontWeight: 650,
              fontSize: 15,
              color: pct >= 100 ? 'var(--tone-focus)' : 'var(--tone-time)',
            }}
          >
            {pct}%
          </span>
          <span className="stat-label">of {humanDuration(goalMs)} goal</span>
        </div>
      </div>

      <div className="day-grid">
        {blocks.map((b) => {
          const isNow = nowMinute >= b.startMinute && nowMinute < b.startMinute + 15;
          return (
            <span
              key={b.startMinute}
              className={`day-cell ${CLASS[b.state]}${isNow ? ' now' : ''}`}
              title={`${label(b.startMinute)} — ${LABEL[b.state]}`}
            />
          );
        })}
      </div>

      <div className="legend">
        <span>
          <i style={{ background: 'var(--tone-focus-bright)' }} /> Focused
        </span>
        <span>
          <i
            style={{
              background: 'var(--tone-focus-bright)',
              boxShadow: 'inset 0 0 0 2px var(--tone-attention-bright)',
            }}
          />{' '}
          Blocked something
        </span>
        <span>
          <i style={{ background: 'var(--tone-time-vivid)' }} /> Scheduled
        </span>
        <span>
          <i style={{ background: 'var(--surface-sunken)' }} /> Idle
        </span>
      </div>
    </div>
  );
}

/** Builds the day's blocks from session windows and blocked-attempt timestamps. */
export function buildDayBlocks(
  sessionWindows: readonly { startMinute: number; endMinute: number }[],
  blockedMinutes: readonly number[],
  scheduledWindows: readonly { startMinute: number; endMinute: number }[] = [],
  firstHour = 6,
  hours = 17,
): DayBlock[] {
  const blocked = new Set(blockedMinutes.map((m) => Math.floor(m / 15) * 15));
  const out: DayBlock[] = [];

  // A cell counts if the window *overlaps* it, not if the cell happens to start
  // inside the window. Testing the start point alone silently dropped the first
  // block of every session that began mid-cell — including the running one, whose
  // "now" marker then sat on an idle square.
  const overlaps = (
    w: { startMinute: number; endMinute: number },
    cellStart: number,
  ): boolean => w.startMinute < cellStart + 15 && w.endMinute > cellStart;

  for (let i = 0; i < hours * 4; i++) {
    const startMinute = firstHour * 60 + i * 15;
    let state: BlockState = 'idle';
    if (scheduledWindows.some((w) => overlaps(w, startMinute))) {
      state = 'scheduled';
    }
    const inSession = sessionWindows.some((w) => overlaps(w, startMinute));
    if (inSession) state = 'focused';
    // Blocking only happens inside a session — outside one nothing is enforced,
    // so an amber cell always means "you were focused here and something was
    // stopped", which is the most interesting cell on the grid.
    if (inSession && blocked.has(startMinute)) state = 'blocked';
    out.push({ startMinute, state });
  }
  return out;
}
