import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { BackToFullGlyph, KeepOnTopGlyph, dialReading } from '../components/FocusDial.js';
import { timerWindow } from '../core/timer-window.js';
import {
  MAX_MINUTES,
  MIN_MINUTES,
  useFocus,
  type Focus,
  type MusicService,
} from '../core/focus.js';

/* ── glyphs ──────────────────────────────────────────────────────────────── */

const stroke = {
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

function PlayGlyph(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M4.5 2.8v10.4a.8.8 0 0 0 1.2.7l8.4-5.2a.8.8 0 0 0 0-1.4L5.7 2.1a.8.8 0 0 0-1.2.7z"
        fill="currentColor"
      />
    </svg>
  );
}
function PauseGlyph(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="3.5" y="2.5" width="3" height="11" rx="1" fill="currentColor" />
      <rect x="9.5" y="2.5" width="3" height="11" rx="1" fill="currentColor" />
    </svg>
  );
}
function ResetGlyph(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M3.5 7.5a4.5 4.5 0 1 0 1.4-3.3" />
      <path d="M3.2 2.2v2.6h2.6" />
    </svg>
  );
}
function MoreGlyph(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.2" fill="currentColor" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.2" fill="currentColor" />
    </svg>
  );
}
function CloseGlyph(): JSX.Element {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" {...stroke}>
      <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" />
    </svg>
  );
}
function PencilGlyph(): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M11 2.5l2.5 2.5L5.5 13H3v-2.5z" />
      <path d="M9.5 4l2.5 2.5" />
    </svg>
  );
}
function PlusGlyph(): JSX.Element {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" {...stroke}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}
function TasksGlyph(): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2 8.5l3.2 3.2L14 3"
        fill="none"
        stroke="var(--mine-accent)"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
function ChevronGlyph({ up }: { up: boolean }): JSX.Element {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" {...stroke}>
      <path d={up ? 'M2 6.5l3-3 3 3' : 'M2 3.5l3 3 3-3'} />
    </svg>
  );
}

/**
 * A potted plant for the dial when the time is hidden — the Clock app's idea,
 * drawn for Cloak: six leaves on a stem in a round bowl.
 */
function PlantMark({ size }: { size: number }): JSX.Element {
  const leaves: readonly [number, number, number][] = [
    [33, 30, -8],
    [55, 24, 6],
    [24, 47, -4],
    [62, 44, 8],
    [30, 63, -6],
    [56, 61, 4],
  ];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 96 112"
      aria-hidden="true"
      className="plant-mark"
    >
      <defs>
        <linearGradient id="plant-leaf" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#7be3b0" />
          <stop offset="1" stopColor="#1fb57d" />
        </linearGradient>
        <linearGradient id="plant-pot" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7d93f0" />
          <stop offset="1" stopColor="#4d63c9" />
        </linearGradient>
      </defs>
      <path
        d="M47 80 C46 64 47 46 49 22"
        fill="none"
        stroke="#1c8a62"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M48 52 L33 63 M48 40 L60 44 M48 46 L26 47 M49 30 L57 25 M48 34 L36 30"
        stroke="#1c8a62"
        strokeWidth="2"
        strokeLinecap="round"
      />
      {leaves.map(([x, y, r]) => (
        <rect
          key={`${String(x)}-${String(y)}`}
          x={x - 9}
          y={y - 8}
          width="18"
          height="16"
          rx="5"
          fill="url(#plant-leaf)"
          transform={`rotate(${String(r)} ${String(x)} ${String(y)})`}
        />
      ))}
      <path d="M22 78 H74 A26 24 0 0 1 22 78 Z" fill="url(#plant-pot)" />
      <rect x="18" y="74" width="60" height="7" rx="3.5" fill="#94a6f5" />
      <ellipse cx="48" cy="77.5" rx="24" ry="2.2" fill="#6b3f2a" opacity="0.85" />
    </svg>
  );
}

function NoteGlyph(): JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M6 12.2V3.6l7-1.4v8.2"
        fill="none"
        stroke="var(--mine-accent)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <ellipse cx="4.4" cy="12.3" rx="1.9" ry="1.5" fill="var(--mine-accent)" />
      <ellipse cx="11.4" cy="10.6" rx="1.9" ry="1.5" fill="var(--mine-accent)" />
    </svg>
  );
}

/* ── pieces ──────────────────────────────────────────────────────────────── */

/** A small menu that closes on Escape or a click outside it. */
function Popover({
  open,
  onClose,
  children,
  label,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  label: string;
}): JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e: MouseEvent): void => {
      const el = ref.current;
      if (el !== null && e.target instanceof Node && !el.contains(e.target)) onClose();
    };
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    // Next tick, so the click that opened it doesn't close it.
    const id = window.setTimeout(() => document.addEventListener('mousedown', away), 0);
    document.addEventListener('keydown', key);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div ref={ref} className="fs-popover" role="menu" aria-label={label}>
      {children}
    </div>
  );
}

/** The Clock app's dial: thirty ticks, the ones for the time left lit. */
function Dial({ f, size }: { f: Focus; size: 'big' | 'mini' }): JSX.Element {
  const TICKS = size === 'big' ? 30 : 60;
  const lit = Math.round(Math.min(1, Math.max(0, f.fraction)) * TICKS);
  const { num, unit } = dialReading(f.leftMs);
  return (
    <div
      className={`fs-dial ${size === 'big' ? 'lg' : 'sm'}`}
      role="img"
      aria-label={`${num} ${unit} left${f.status === 'Paused' ? ', paused' : ''}`}
    >
      <svg viewBox="0 0 200 200" aria-hidden="true">
        <circle cx="100" cy="100" r="98" className="fs-dial-face" />
        {Array.from({ length: TICKS }, (_, i) => {
          const deg = (i / TICKS) * 360;
          return size === 'big' ? (
            <line
              key={i}
              x1="100"
              y1="16"
              x2="100"
              y2="34"
              transform={`rotate(${String(deg)} 100 100)`}
              className={i < lit ? 'fs-tick lit' : 'fs-tick'}
            />
          ) : (
            <circle
              key={i}
              cx="100"
              cy="18"
              r="3"
              transform={`rotate(${String(deg)} 100 100)`}
              className={i < lit ? 'fs-dot lit' : 'fs-dot'}
            />
          );
        })}
      </svg>
      <div className="fs-dial-face-content">
        {f.data.showTime || size === 'mini' ? (
          <span className="fs-reading">
            <span className="fs-num">{num}</span>
            <span className="fs-unit">{unit}</span>
          </span>
        ) : (
          <PlantMark size={size === 'big' ? 150 : 60} />
        )}
      </div>
    </div>
  );
}

/** Play/pause, reset, and the menu with "Show time remaining". */
function Controls({ f, compact }: { f: Focus; compact: boolean }): JSX.Element {
  const [menu, setMenu] = useState(false);
  return (
    <div className="fs-controls">
      {f.data.timer.running ? (
        <button
          type="button"
          className="fs-btn go"
          aria-label="Pause"
          title="Pause"
          onClick={() => f.pause()}
        >
          <PauseGlyph />
        </button>
      ) : (
        <button
          type="button"
          className="fs-btn go"
          aria-label={f.status === 'Done' ? 'Start again' : 'Resume'}
          title={f.status === 'Done' ? 'Start again' : 'Resume'}
          onClick={() => (f.status === 'Done' ? (f.reset(), f.start()) : f.resume())}
        >
          <PlayGlyph />
        </button>
      )}
      <button
        type="button"
        className="fs-btn"
        aria-label="Reset"
        title="Reset"
        onClick={() => f.reset()}
      >
        <ResetGlyph />
      </button>
      {compact && <MiniMusicButton f={f} />}
      {!compact && (
        <span className="fs-more">
          <button
            type="button"
            className="fs-btn"
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={menu}
            title="More options"
            onClick={() => setMenu((m) => !m)}
          >
            <MoreGlyph />
          </button>
          <Popover
            open={menu}
            onClose={() => setMenu(false)}
            label="Focus session options"
          >
            <label
              className="fs-check"
              role="menuitemcheckbox"
              aria-checked={f.data.showTime}
            >
              <input
                type="checkbox"
                checked={f.data.showTime}
                onChange={(e) => f.setShowTime(e.target.checked)}
              />
              Show time remaining
            </label>
          </Popover>
        </span>
      )}
    </div>
  );
}

/** Before a session: pick a length and start. */
function GetReady({ f }: { f: Focus }): JSX.Element {
  const minutes = Math.round(f.data.timer.durationMs / 60_000);
  const step = minutes < 15 ? 5 : 15;
  return (
    <div className="fs-ready">
      <h3>Get ready to focus</h3>
      <p>
        Pick how long, then start. This is only a timer — it doesn&rsquo;t lock anything.
      </p>
      <div className="fs-spin" role="group" aria-label="Session length">
        <input
          type="number"
          aria-label="Minutes"
          min={MIN_MINUTES}
          max={MAX_MINUTES}
          value={minutes}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) f.setMinutes(v);
          }}
        />
        <span className="fs-spin-unit">mins</span>
        <span className="fs-spin-arrows">
          <button
            type="button"
            aria-label="More minutes"
            disabled={minutes >= MAX_MINUTES}
            onClick={() => f.setMinutes(minutes + step)}
          >
            <ChevronGlyph up />
          </button>
          <button
            type="button"
            aria-label="Fewer minutes"
            disabled={minutes <= MIN_MINUTES}
            onClick={() => f.setMinutes(minutes - (minutes <= 15 ? 5 : 15))}
          >
            <ChevronGlyph up={false} />
          </button>
        </span>
      </div>
      <button type="button" className="btn primary fs-start" onClick={() => f.start()}>
        <PlayGlyph /> Start focus session
      </button>
    </div>
  );
}

function FocusCard({ f }: { f: Focus }): JSX.Element {
  return (
    <section className="fs-card fs-session" aria-label="Focus session">
      <header className="fs-card-head">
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
      </header>
      {f.status === 'Ready' ? (
        <GetReady f={f} />
      ) : (
        <div className="fs-running">
          <Dial f={f} size="big" />
          <Controls f={f} compact={false} />
          <span className="fs-status" aria-live="polite">
            {f.status === 'Paused'
              ? 'Paused'
              : f.status === 'Done'
                ? 'Done. Nice work.'
                : ''}
          </span>
        </div>
      )}
    </section>
  );
}

const minutesOf = (ms: number): number => Math.floor(ms / 60_000);

function DailyProgress({ f }: { f: Focus }): JSX.Element {
  const [editing, setEditing] = useState(false);
  const goalMs = f.data.goalHours * 3_600_000;
  const share = Math.min(1, f.todayMs / goalMs);
  const R = 56;
  const C = 2 * Math.PI * R;
  const hours = f.data.goalHours;
  return (
    <section className="fs-card fs-progress" aria-label="Daily progress">
      <header className="fs-card-head">
        <h2>Daily progress</h2>
        <span className="fs-more">
          <button
            type="button"
            className="icon-btn"
            aria-label="Edit daily goal"
            aria-haspopup="menu"
            aria-expanded={editing}
            title="Edit daily goal"
            onClick={() => setEditing((e) => !e)}
          >
            <PencilGlyph />
          </button>
          <Popover open={editing} onClose={() => setEditing(false)} label="Daily goal">
            <label className="fs-goal">
              Daily goal
              <select
                value={hours}
                onChange={(e) => {
                  f.setGoalHours(Number(e.target.value));
                  setEditing(false);
                }}
              >
                {Array.from({ length: 12 }, (_, i) => i + 1).map((h) => (
                  <option key={h} value={h}>
                    {h} hour{h === 1 ? '' : 's'}
                  </option>
                ))}
              </select>
            </label>
          </Popover>
        </span>
      </header>
      <div className="fs-progress-row">
        <div className="fs-figure">
          <span className="fs-figure-label">Yesterday</span>
          <span className="fs-figure-num">{minutesOf(f.yesterdayMs)}</span>
          <span className="fs-figure-unit">minutes</span>
        </div>
        <div
          className="fs-ring"
          role="img"
          aria-label={`Daily goal ${String(hours)} hour${hours === 1 ? '' : 's'}, ${String(Math.round(share * 100))}% done`}
        >
          <svg viewBox="0 0 140 140" aria-hidden="true">
            <circle cx="70" cy="70" r={R} className="fs-ring-track" />
            {share > 0 && (
              <circle
                cx="70"
                cy="70"
                r={R}
                className="fs-ring-fill"
                strokeDasharray={C}
                strokeDashoffset={C * (1 - share)}
                transform="rotate(-90 70 70)"
              />
            )}
          </svg>
          <div className="fs-ring-text">
            <span className="fs-figure-label">Daily goal</span>
            <span className="fs-figure-num">{hours}</span>
            <span className="fs-figure-unit">hour{hours === 1 ? '' : 's'}</span>
          </div>
        </div>
        <div className="fs-figure">
          <span className="fs-figure-label">Streak</span>
          <span className="fs-figure-num">{f.streak}</span>
          <span className="fs-figure-unit">day{f.streak === 1 ? '' : 's'}</span>
        </div>
      </div>
      <p className="fs-completed">Completed: {minutesOf(f.todayMs)} minutes</p>
    </section>
  );
}

function Tasks({ f }: { f: Focus }): JSX.Element {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [menu, setMenu] = useState(false);
  const tasks = f.data.tasks;
  const submit = (): void => {
    f.addTask(text);
    setText('');
    setAdding(false);
  };
  return (
    <section className="fs-card fs-tasks" aria-label="Tasks">
      <header className="fs-card-head">
        <h2 className="fs-tasks-title">
          <TasksGlyph /> Tasks
        </h2>
        <span className="fs-head-actions">
          <button
            type="button"
            className="icon-btn boxed"
            aria-label="Add a task"
            title="Add a task"
            onClick={() => setAdding(true)}
          >
            <PlusGlyph />
          </button>
          <span className="fs-more">
            <button
              type="button"
              className="icon-btn"
              aria-label="Task options"
              aria-haspopup="menu"
              aria-expanded={menu}
              onClick={() => setMenu((m) => !m)}
            >
              <MoreGlyph />
            </button>
            <Popover open={menu} onClose={() => setMenu(false)} label="Task options">
              <button
                type="button"
                role="menuitem"
                className="fs-menu-item"
                disabled={!tasks.some((t) => t.done)}
                onClick={() => {
                  tasks.filter((t) => t.done).forEach((t) => f.removeTask(t.id));
                  setMenu(false);
                }}
              >
                Clear completed
              </button>
            </Popover>
          </span>
        </span>
      </header>
      {adding && (
        <form
          className="fs-add"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            autoFocus
            aria-label="New task"
            placeholder="What will you work on?"
            value={text}
            maxLength={200}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setAdding(false);
            }}
          />
          <button type="submit" className="btn primary sm" disabled={text.trim() === ''}>
            Add
          </button>
        </form>
      )}
      {tasks.length === 0 && !adding ? (
        <div className="fs-empty">
          <h3>Stay on track</h3>
          <p>Add tasks and work through them in your focus sessions.</p>
          <button
            type="button"
            className="btn fs-add-btn"
            onClick={() => setAdding(true)}
          >
            <PlusGlyph /> Add a task
          </button>
        </div>
      ) : (
        <ul className="fs-task-list">
          {tasks.map((t) => (
            <li key={t.id} className={t.done ? 'done' : ''}>
              <label>
                <input
                  type="checkbox"
                  checked={t.done}
                  onChange={() => f.toggleTask(t.id)}
                />
                <span>{t.text}</span>
              </label>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Delete ${t.text}`}
                onClick={() => f.removeTask(t.id)}
              >
                <CloseGlyph />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const MUSIC: Record<
  MusicService,
  { name: string; blurb: string; app: { label: string; url: string } | null; web: string }
> = {
  spotify: {
    name: 'Spotify',
    blurb: 'Play your focus playlists and podcasts while the timer runs.',
    app: { label: 'Open Spotify', url: 'spotify:' },
    web: 'https://open.spotify.com/',
  },
  'youtube-music': {
    name: 'YouTube Music',
    blurb: 'Play your focus mixes from YouTube Music while the timer runs.',
    app: null,
    web: 'https://music.youtube.com/',
  },
};

/** Opens a link outside Cloak: the app shell hands window.open to the system. */
function openOutside(url: string): void {
  window.open(url, '_blank', 'noopener');
}

/** The floating window's music shortcut: opens the service picked on the music card. */
function MiniMusicButton({ f }: { f: Focus }): JSX.Element {
  const m = MUSIC[f.data.music];
  const label = `Open ${m.name}`;
  return (
    <button
      type="button"
      className="fs-btn"
      aria-label={label}
      title={label}
      onClick={() => openOutside(m.app?.url ?? m.web)}
    >
      <NoteGlyph />
    </button>
  );
}

/**
 * The music card. Cloak doesn't play anything itself — it opens the service you
 * pick, in its app or your browser. If a block is running and that site is on
 * its list, the block still wins.
 */
function Music({ f }: { f: Focus }): JSX.Element {
  const service = f.data.music;
  const m = MUSIC[service];
  return (
    <section className="fs-card fs-music" aria-label="Music">
      <header className="fs-card-head">
        <h2 className="fs-tasks-title">
          <NoteGlyph /> {m.name}
        </h2>
        <div className="fs-seg" role="radiogroup" aria-label="Music service">
          {(Object.keys(MUSIC) as MusicService[]).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={k === service}
              className={k === service ? 'on' : ''}
              onClick={() => f.setMusic(k)}
            >
              {MUSIC[k].name}
            </button>
          ))}
        </div>
      </header>
      <div className="fs-music-body">
        <p>{m.blurb}</p>
        <div className="fs-music-actions">
          {m.app !== null && (
            <button
              type="button"
              className="btn primary"
              onClick={() => openOutside(m.app?.url ?? m.web)}
            >
              {m.app.label}
            </button>
          )}
          <button
            type="button"
            className={m.app === null ? 'btn primary' : 'btn'}
            onClick={() => openOutside(m.web)}
          >
            {m.app === null ? `Open ${m.name}` : 'Open in browser'}
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * The Focus session tab: the Windows Clock "Focus sessions" page — the timer,
 * daily progress with a goal and streak, a task list and a music shortcut. Nothing here starts a
 * Cloak block or locks anything.
 */
export function FocusSession(): JSX.Element {
  const f = useFocus();
  return (
    <div className="ct-page fs-page">
      <div className="fs-col">
        <FocusCard f={f} />
        <Tasks f={f} />
      </div>
      <div className="fs-col">
        <DailyProgress f={f} />
        <Music f={f} />
      </div>
    </div>
  );
}

/**
 * The keep-on-top window: the Clock app's compact view. Exit on the left, the
 * title, close on the right; the dotted dial; play/pause and reset; the status.
 */
export function MiniFocus(): JSX.Element {
  const f = useFocus();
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
        {f.status === 'Ready' ? (
          <>
            <Dial f={f} size="mini" />
            <div className="fs-controls">
              <button
                type="button"
                className="fs-btn go"
                aria-label="Start"
                title="Start"
                onClick={() => f.start()}
              >
                <PlayGlyph />
              </button>
              <MiniMusicButton f={f} />
            </div>
            <span className="mini-status">Ready</span>
          </>
        ) : (
          <>
            <Dial f={f} size="mini" />
            <Controls f={f} compact />
            <span className="mini-status">
              {f.status === 'Focusing'
                ? 'Focusing'
                : f.status === 'Done'
                  ? 'Done'
                  : 'Paused'}
            </span>
          </>
        )}
      </div>
    </div>
  );
}
