import type { JSX } from 'react';

/**
 * Inline icon set.
 *
 * Hand-drawn rather than pulled from a library: the app ships offline and must
 * not depend on a CDN, and a bundled icon font would be far larger than the
 * two dozen glyphs actually used.
 */
export type IconName =
  | 'shield'
  | 'gauge'
  | 'target'
  | 'lock'
  | 'clock'
  | 'calendar'
  | 'globe'
  | 'app'
  | 'play'
  | 'video'
  | 'chart'
  | 'settings'
  | 'user'
  | 'search'
  | 'plus'
  | 'check'
  | 'x'
  | 'alert'
  | 'moon'
  | 'sun'
  | 'chevron-right'
  | 'terminal'
  | 'brain'
  | 'graduation'
  | 'sliders'
  | 'ban'
  | 'zap'
  | 'history'
  | 'grid'
  | 'sessions'
  | 'list'
  | 'activity'
  | 'alarm'
  | 'tag'
  | 'focus'
  | 'window'
  | 'edit'
  | 'copy'
  | 'trash'
  | 'upload'
  | 'download'
  | 'menu'
  | 'lock-open'
  | 'pie'
  | 'chevron-down'
  | 'info';

const PATHS: Record<IconName, JSX.Element> = {
  shield: (
    <path d="M12 2.5 4.5 5.6v5.7c0 4.5 3.1 8.7 7.5 10.2 4.4-1.5 7.5-5.7 7.5-10.2V5.6L12 2.5Z" />
  ),
  gauge: (
    <>
      <path d="M4 18a8 8 0 1 1 16 0" />
      <path d="m12 18 4.2-5.4" />
    </>
  ),
  target: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="12" cy="12" r="0.6" fill="currentColor" />
    </>
  ),
  lock: (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" />
      <path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.2V12l3.2 2" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.5" y="5" width="17" height="15.5" rx="2.5" />
      <path d="M3.5 9.6h17M8.3 3v4M15.7 3v4" />
    </>
  ),
  globe: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.6 12h16.8M12 3.5c2.2 2.4 3.3 5.4 3.3 8.5s-1.1 6.1-3.3 8.5c-2.2-2.4-3.3-5.4-3.3-8.5s1.1-6.1 3.3-8.5Z" />
    </>
  ),
  app: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
    </>
  ),
  play: <path d="M8.5 5.6v12.8L19 12 8.5 5.6Z" />,
  video: (
    <>
      <rect x="2.6" y="5.5" width="14" height="13" rx="3" />
      <path d="m16.6 10.4 4.8-2.8v8.8l-4.8-2.8" />
    </>
  ),
  chart: (
    <>
      <path d="M4 20V9.5M10 20V4.5M16 20v-7M22 20H2" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 14.5a1.6 1.6 0 0 0 .32 1.77l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.6 1.6 0 0 0-1.77-.32 1.6 1.6 0 0 0-1 1.47V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1.05-1.47 1.6 1.6 0 0 0-1.77.32l-.06.06A2 2 0 1 1 4.4 16.9l.06-.06a1.6 1.6 0 0 0 .32-1.77 1.6 1.6 0 0 0-1.47-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.47-1.05 1.6 1.6 0 0 0-.32-1.77l-.06-.06A2 2 0 1 1 7.02 4.4l.06.06a1.6 1.6 0 0 0 1.77.32H9a1.6 1.6 0 0 0 1-1.47V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.47 1.6 1.6 0 0 0 1.77-.32l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.6 1.6 0 0 0-.32 1.77V9a1.6 1.6 0 0 0 1.47 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.47 1Z" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8" r="3.8" />
      <path d="M4.8 20.2a7.2 7.2 0 0 1 14.4 0" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.4-4.4" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  check: <path d="m5 12.8 4.4 4.4L19 7.6" />,
  x: <path d="M6 6l12 12M18 6 6 18" />,
  alert: (
    <>
      <path d="M12 3.8 2.6 20.2h18.8L12 3.8Z" />
      <path d="M12 10v4.2M12 17.4h.01" />
    </>
  ),
  moon: <path d="M20 14.4A8.5 8.5 0 1 1 9.6 4a6.8 6.8 0 0 0 10.4 10.4Z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2.2M12 19.8V22M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2 12h2.2M19.8 12H22M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
    </>
  ),
  'chevron-right': <path d="m9.5 5.5 6.5 6.5-6.5 6.5" />,
  terminal: (
    <>
      <rect x="2.6" y="4" width="18.8" height="16" rx="3" />
      <path d="m7 9.5 3 2.5-3 2.5M12.8 15.2h4.4" />
    </>
  ),
  brain: (
    <>
      <path d="M9.5 4.2A3 3 0 0 0 6.6 7a2.8 2.8 0 0 0-2 4.4 2.9 2.9 0 0 0 .5 4.2A3 3 0 0 0 8 20.2a2.6 2.6 0 0 0 4-.6V5.6a2.6 2.6 0 0 0-2.5-1.4Z" />
      <path d="M14.5 4.2A3 3 0 0 1 17.4 7a2.8 2.8 0 0 1 2 4.4 2.9 2.9 0 0 1-.5 4.2A3 3 0 0 1 16 20.2a2.6 2.6 0 0 1-4-.6" />
    </>
  ),
  graduation: (
    <>
      <path d="M12 4 2.5 8.8 12 13.6l9.5-4.8L12 4Z" />
      <path d="M6.4 11v5c0 1.6 2.5 2.9 5.6 2.9s5.6-1.3 5.6-2.9v-5" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 7h11M19 7h1M4 17h3M11 17h9" />
      <circle cx="17" cy="7" r="2.2" />
      <circle cx="9" cy="17" r="2.2" />
    </>
  ),
  ban: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="m6 6 12 12" />
    </>
  ),
  zap: <path d="M13.2 2.5 4.8 13.4h5.6l-.6 8.1 8.4-10.9h-5.6l.6-8.1Z" />,
  history: (
    <>
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1" />
      <path d="M3.2 4.2v4.2h4.2M12 7.6V12l3 1.8" />
    </>
  ),

  /* Four rounded squares — the dashboard mark. */
  grid: (
    <>
      <rect x="3.4" y="3.4" width="7.6" height="7.6" rx="2.2" />
      <rect x="13" y="3.4" width="7.6" height="7.6" rx="2.2" />
      <rect x="3.4" y="13" width="7.6" height="7.6" rx="2.2" />
      <rect x="13" y="13" width="7.6" height="7.6" rx="2.2" />
    </>
  ),

  /* An arrow entering a bracket: a session being logged. */
  sessions: (
    <>
      <path d="M14.5 3.5h4a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-4" />
      <path d="M3.5 12h9.5M9.6 8.4 13.2 12l-3.6 3.6" />
    </>
  ),

  /* Ranked list — used where rows carry a magnitude. */
  list: (
    <>
      <path d="M3.6 6.5h16.8M3.6 12h12.4M3.6 17.5h8" />
    </>
  ),

  /* A pulse line: something happening over time. */
  activity: <path d="M2.6 12h4.1l2.6-6.6 4 13.2 2.7-6.6h5.4" />,

  /* Clock with bells — a countdown rather than the time of day. */
  alarm: (
    <>
      <circle cx="12" cy="13.3" r="7.3" />
      <path d="M12 9.8v3.5l2.3 1.5" />
      <path d="M4.6 4.1 2.3 6.4M19.4 4.1l2.3 2.3" />
    </>
  ),

  tag: (
    <>
      <path d="M20.2 12.8 12.9 20a2 2 0 0 1-2.8 0l-6.3-6.3a2 2 0 0 1-.6-1.5l.3-6a2 2 0 0 1 1.9-1.9l6-.3a2 2 0 0 1 1.5.6l6.3 6.3a2 2 0 0 1 0 2.8Z" />
      <circle cx="8.4" cy="8.4" r="1.3" />
    </>
  ),

  /* Target with an orbit break — the reference's Focus Mode mark. */
  focus: (
    <>
      <path d="M20.4 12a8.4 8.4 0 1 1-4.6-7.5" />
      <circle cx="12" cy="12" r="3.6" />
      <path d="M21 4.4 12 12" />
    </>
  ),

  window: (
    <>
      <rect x="2.8" y="4.2" width="18.4" height="15.6" rx="3" />
      <path d="M2.8 9h18.4M6.4 6.6h.01M9.3 6.6h.01" />
    </>
  ),
  edit: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16v4Z" />
      <path d="m13.5 6.5 4 4" />
    </>
  ),
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16M10 11v6M14 11v6" />
      <path d="M6 7l1 13h10l1-13M9 7V4h6v3" />
    </>
  ),
  upload: (
    <>
      <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" />
      <path d="M4 15v5h16v-5" />
    </>
  ),
  download: (
    <>
      <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" />
      <path d="M4 15v5h16v-5" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h16" />,
  'lock-open': (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 7.6-1.7" />
    </>
  ),
  pie: (
    <>
      <path d="M12 3v9h9a9 9 0 1 1-9-9Z" />
      <path d="M15 3.5A9 9 0 0 1 20.5 9H15V3.5Z" />
    </>
  ),
  'chevron-down': <path d="m6 9.5 6 6 6-6" />,
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v6M12 7.5v.5" />
    </>
  ),
};

export function Icon({
  name,
  size = 16,
  strokeWidth = 1.7,
  className,
  filled = false,
}: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
  filled?: boolean;
}): JSX.Element {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
