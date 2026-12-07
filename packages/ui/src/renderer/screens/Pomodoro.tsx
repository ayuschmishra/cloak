import { useEffect, type JSX } from 'react';
import {
  BackToFullGlyph,
  FocusDial,
  KeepOnTopGlyph,
  dialReading,
} from '../components/FocusDial.js';
import { timerWindow } from '../core/timer-window.js';
import { usePomodoro, type Pomodoro as PomodoroTimer } from '../core/pomodoro.js';

const PRESETS = [15, 25, 45, 60] as const;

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
function PauseGlyph(): JSX.Element {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3" y="2" width="3.4" height="12" rx="1" fill="currentColor" />
      <rect x="9.6" y="2" width="3.4" height="12" rx="1" fill="currentColor" />
    </svg>
  );
}
function ResetGlyph(): JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3.5 7.5a4.5 4.5 0 1 0 1.4-3.3" />
      <path d="M3.2 2.2v2.6h2.6" />
    </svg>
  );
}
function CloseGlyph(): JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      <path
        d="M2.5 2.5l7 7M9.5 2.5l-7 7"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** Play / pause and reset, the same pair in both windows. */
function Controls({ p }: { p: PomodoroTimer }): JSX.Element {
  return (
    <div className="round-btns">
      {p.state.running ? (
        <button
          type="button"
          className="round-btn main"
          aria-label="Pause"
          title="Pause"
          onClick={() => p.pause()}
        >
          <PauseGlyph />
        </button>
      ) : (
        <button
          type="button"
          className="round-btn main"
          aria-label={p.status === 'Paused' ? 'Resume' : 'Start'}
          title={p.status === 'Paused' ? 'Resume' : 'Start'}
          onClick={() => p.start()}
        >
          <PlayGlyph />
        </button>
      )}
      <button
        type="button"
        className="round-btn"
        aria-label="Reset"
        title="Reset"
        onClick={() => p.reset()}
        disabled={p.status === 'Ready'}
      >
        <ResetGlyph />
      </button>
    </div>
  );
}

/**
 * The Pomodoro tab: a Windows Clock style focus timer. It is only a countdown —
 * it starts no Cloak session and blocks nothing — so it can be paused, reset and
 * changed freely. The corner button floats it in a small always-on-top window.
 */
export function Pomodoro(): JSX.Element {
  const p = usePomodoro();
  const minutes = Math.round(p.state.durationMs / 60_000);
  const editable = p.status === 'Ready' || p.status === 'Done';
  return (
    <div className="ct-page pomo-page">
      <section className="pomo-card" aria-label="Focus session">
        <div className="pomo-head">
          <h2>Focus session</h2>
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
        <div className="pomo-dial">
          <FocusDial
            fraction={p.fraction}
            remainingMs={p.leftMs}
            sub={p.status}
            label={`Focus session, ${dialReading(p.leftMs).num} ${dialReading(p.leftMs).unit} left, ${p.status.toLowerCase()}`}
          />
        </div>
        <Controls p={p} />
        <div className="pomo-length" aria-label="Session length">
          <button
            type="button"
            className="round-btn"
            aria-label="One minute less"
            disabled={!editable || minutes <= 1}
            onClick={() => p.setMinutes(minutes - 1)}
          >
            −
          </button>
          <span className="pomo-minutes">{minutes} min</span>
          <button
            type="button"
            className="round-btn"
            aria-label="One minute more"
            disabled={!editable || minutes >= 240}
            onClick={() => p.setMinutes(minutes + 1)}
          >
            +
          </button>
        </div>
        <div className="pomo-presets">
          {PRESETS.map((m) => (
            <button
              key={m}
              type="button"
              className={m === minutes ? 'btn sm on' : 'btn sm'}
              disabled={!editable}
              aria-pressed={m === minutes}
              onClick={() => p.setMinutes(m)}
            >
              {m}m
            </button>
          ))}
        </div>
        <p className="pomo-note">
          A plain timer. It doesn&rsquo;t start a block or lock anything.
        </p>
      </section>
    </div>
  );
}

/** The compact dial: a ring of 60 dots, the ones for the time left lit. */
function MiniDial({
  fraction,
  remainingMs,
}: {
  fraction: number;
  remainingMs: number;
}): JSX.Element {
  const DOTS = 60;
  const lit = Math.round(Math.min(1, Math.max(0, fraction)) * DOTS);
  const { num, unit } = dialReading(remainingMs);
  return (
    <div className="mini-dial" role="img" aria-label={`${num} ${unit} left`}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="49" className="mini-dial-face" />
        {Array.from({ length: DOTS }, (_, i) => {
          const a = (i / DOTS) * Math.PI * 2 - Math.PI / 2;
          return (
            <circle
              key={i}
              cx={50 + 41 * Math.cos(a)}
              cy={50 + 41 * Math.sin(a)}
              r={1.5}
              className={i < lit ? 'mini-dot lit' : 'mini-dot'}
            />
          );
        })}
      </svg>
      <span className="mini-reading">
        <span className="mini-num">{num}</span>
        <span className="mini-unit">{unit}</span>
      </span>
    </div>
  );
}

/**
 * The keep-on-top window: the Windows Clock compact view of the Pomodoro timer.
 * Exit (back to the full window) on the left, the title, close on the right;
 * the dotted dial; play/pause and reset; the status.
 */
export function MiniPomodoro(): JSX.Element {
  const p = usePomodoro();
  const win = timerWindow();
  useEffect(() => {
    document.body.classList.add('mini-body');
    document.title = 'Focus session';
  }, []);
  return (
    <div className="mini" role="dialog" aria-label="Focus session, kept on top">
      <div className="mini-bar">
        <button
          type="button"
          className="icon-btn"
          aria-label="Back to full view"
          title="Back to full view"
          onClick={() => void win.backToFull()}
        >
          <BackToFullGlyph />
        </button>
        <span className="mini-title">Focus session</span>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close"
          title="Close"
          onClick={() => void win.close()}
        >
          <CloseGlyph />
        </button>
      </div>
      <div className="mini-body-inner">
        <MiniDial fraction={p.fraction} remainingMs={p.leftMs} />
        <Controls p={p} />
        <span className="mini-status">{p.status}</span>
      </div>
    </div>
  );
}
