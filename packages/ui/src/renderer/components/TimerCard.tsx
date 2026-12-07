import { useEffect, useState, type JSX, type ReactNode } from 'react';
import type { CoreEvent, CoreState, Profile } from '@cloak/shared';
import { BackToFullGlyph, FocusDial, KeepOnTopGlyph } from './FocusDial.js';
import { timeOfDay } from '../core/format.js';
import { timerWindow } from '../core/timer-window.js';
import type { CoreClient } from '../core/CoreClient.js';

export interface NextBlock {
  readonly name: string;
  readonly startLabel: string;
  readonly durationMs: number;
  readonly accent: string | null;
}

/** What the dial shows, worked out once for both the card and the floating window. */
export function timerView(
  state: CoreState,
  profiles: readonly Profile[],
  next: NextBlock | null,
): {
  title: string;
  accent: string | null;
  fraction: number | null;
  remainingMs: number;
  sub: string;
  aria: string;
  running: boolean;
} {
  const { snapshot, progress } = state;
  if (state.sessionState === 'locked' && snapshot !== null && progress !== null) {
    const accent = profiles.find((p) => p.id === snapshot.profileId)?.accent ?? null;
    const left = 1 - progress.fraction;
    return {
      title: snapshot.profileName,
      accent,
      fraction: left,
      remainingMs: progress.remainingMs,
      sub: `Ends ${timeOfDay(snapshot.plannedEndWallClock + state.breaks.usedMs)}`,
      aria: `${snapshot.profileName}: ${String(Math.ceil(progress.remainingMs / 60_000))} minutes left`,
      running: true,
    };
  }
  if (next !== null) {
    return {
      title: `Next: ${next.name}`,
      accent: next.accent,
      fraction: null,
      remainingMs: next.durationMs,
      sub: `Starts ${next.startLabel}`,
      aria: `${next.name} starts at ${next.startLabel}`,
      running: false,
    };
  }
  return {
    title: 'Nothing running',
    accent: null,
    fraction: null,
    remainingMs: 0,
    sub: 'No block scheduled',
    aria: 'Nothing is running',
    running: false,
  };
}

function dotStyle(accent: string | null): { background: string } {
  return { background: accent === null ? 'var(--mine-accent)' : `var(--cat-${accent})` };
}

function PauseGlyph(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3" y="2" width="3.4" height="12" rx="1" fill="currentColor" />
      <rect x="9.6" y="2" width="3.4" height="12" rx="1" fill="currentColor" />
    </svg>
  );
}
function StopGlyph(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect x="1" y="1" width="12" height="12" rx="2" fill="currentColor" />
    </svg>
  );
}
function PlayGlyph(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M4 2.5v11a1 1 0 0 0 1.5.86l9-5.5a1 1 0 0 0 0-1.72l-9-5.5A1 1 0 0 0 4 2.5z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * The dashboard's timer card. The pause button takes a break where the block
 * allows one, the stop button opens the stop-code screen, and play opens Blocks.
 * Every one of those is the same action the rest of the dashboard offers — the
 * card adds no new way to end a session.
 */
export function TimerCard({
  state,
  profiles,
  next,
  canBreak,
  onBreak,
  onStop,
  onStart,
  breaksOpen,
  children,
}: {
  state: CoreState;
  profiles: readonly Profile[];
  next: NextBlock | null;
  canBreak: boolean;
  onBreak: () => void;
  onStop: () => void;
  onStart: () => void;
  /** Whether the break panel under the dial is showing. */
  breaksOpen: boolean;
  /** The break panel, shown under the buttons when open. */
  children?: ReactNode;
}): JSX.Element {
  const v = timerView(state, profiles, next);
  return (
    <section className="mine-timer" aria-label="Timer">
      <div className="mine-timer-head">
        <span>{v.title}</span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Keep on top"
          title="Keep on top"
          onClick={() => void timerWindow().keepOnTop()}
        >
          <KeepOnTopGlyph />
        </button>
      </div>
      <FocusDial
        fraction={v.fraction}
        remainingMs={v.remainingMs}
        sub={v.sub}
        label={v.aria}
      />
      <div className="round-btns">
        {v.running ? (
          <>
            <button
              type="button"
              className="round-btn main"
              aria-label="Breaks"
              aria-expanded={breaksOpen}
              title={canBreak ? 'Breaks' : 'This block has no breaks'}
              disabled={!canBreak}
              onClick={onBreak}
            >
              <PauseGlyph />
            </button>
            <button
              type="button"
              className="round-btn"
              aria-label="End early"
              title="End early"
              onClick={onStop}
            >
              <StopGlyph />
            </button>
          </>
        ) : (
          <button
            type="button"
            className="round-btn main"
            aria-label="Start a block"
            title="Start a block"
            onClick={onStart}
          >
            <PlayGlyph />
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

/**
 * The floating window's whole interface. It reads the same state the main
 * window does and has no buttons that touch a session: back to the full view,
 * or close.
 */
export function MiniTimer({ core }: { core: CoreClient }): JSX.Element {
  const [state, setState] = useState<CoreState | null>(null);
  const [profiles, setProfiles] = useState<readonly Profile[]>([]);

  useEffect(() => {
    document.body.classList.add('mini-body');
    document.title = 'Cloak timer';
    void core.request('state.get', undefined).then(setState);
    void core.request('profiles.list', undefined).then(setProfiles);
    return core.subscribe((e: CoreEvent) => {
      if (e.type === 'state') setState(e.state);
    });
  }, [core]);

  const v = state === null ? null : timerView(state, profiles, null);
  const win = timerWindow();
  return (
    <div className="mini" role="dialog" aria-label="Timer, kept on top">
      <div className="mini-bar">
        <span className="mini-title">
          <span className="mine-dot" style={dotStyle(v?.accent ?? null)} />
          {v?.title ?? 'Cloak'}
        </span>
        <span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Back to full view"
            title="Back to full view"
            onClick={() => void win.backToFull()}
          >
            <BackToFullGlyph />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            title="Close"
            onClick={() => void win.close()}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path
                d="M2.5 2.5l7 7M9.5 2.5l-7 7"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </span>
      </div>
      <div className="mini-body-inner">
        {v !== null && (
          <FocusDial
            fraction={v.fraction}
            remainingMs={v.remainingMs}
            sub={v.sub}
            label={v.aria}
          />
        )}
      </div>
    </div>
  );
}
