import { useId, type JSX, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon.js';

export function Card({
  title,
  icon,
  extra,
  children,
  className = '',
  bodyClass = '',
}: {
  title?: ReactNode;
  icon?: IconName;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClass?: string;
}): JSX.Element {
  return (
    <section className={`card ${className}`}>
      {title !== undefined && (
        <header className="card-head">
          <span className="card-title">
            {icon !== undefined && <Icon name={icon} size={15} />}
            {title}
          </span>
          {extra !== undefined && <span className="card-head-extra">{extra}</span>}
        </header>
      )}
      <div className={`card-body ${bodyClass}`}>{children}</div>
    </section>
  );
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  label,
  disabled = false,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** Still shows which option is selected — it just cannot be changed. */
  disabled?: boolean;
}): JSX.Element {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Semantic tones. Components name the *meaning*, never the colour, so the whole
 * palette can be remapped from tokens.css without touching a component.
 */
export type Tone = 'time' | 'focus' | 'attention' | 'danger';

export function Bar({
  fraction,
  tone = 'focus',
  color,
  label,
}: {
  fraction: number;
  tone?: Tone;
  /** An identity colour that overrides the tone gradient. */
  color?: string | undefined;
  label?: string;
}): JSX.Element {
  const pct = Math.max(0, Math.min(1, fraction)) * 100;
  return (
    <div
      className="bar"
      role="progressbar"
      aria-valuenow={Math.round(pct)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={label}
    >
      <i
        style={{
          width: `${String(pct)}%`,
          background:
            color ??
            `linear-gradient(90deg, var(--tone-${tone}-grad-from), var(--tone-${tone}-grad-to))`,
        }}
      />
    </div>
  );
}

/**
 * A ring gauge.
 *
 * `fraction` is how much of the ring is *drawn*, so a countdown passes the share
 * of time remaining and the ring empties as the clock runs down. Passing elapsed
 * instead made the ring fill while the number beside it counted down — two
 * opposite motions on one widget, which reads as broken rather than as progress.
 *
 * Drawn by hand in SVG rather than pulled from a charting library: it is one
 * stroked circle with a dash offset, and shipping a chart runtime to draw a
 * circle would be absurd.
 */
export function Donut({
  fraction,
  size = 76,
  thickness = 8,
  tone = 'focus',
  track = true,
  marker = false,
  children,
  label,
}: {
  fraction: number;
  size?: number;
  thickness?: number;
  tone?: Tone;
  track?: boolean;
  /**
   * Draws a dot at the leading edge of the arc.
   *
   * A countdown ring on a two-hour session moves about half a pixel a minute —
   * mathematically shrinking, visually frozen, and impossible to tell apart from
   * one that is filling. The dot gives the arc a definite position, so the
   * direction is readable at a glance and small movement is actually visible.
   */
  marker?: boolean;
  children?: ReactNode;
  label?: string;
}): JSX.Element {
  const clamped = Math.max(0, Math.min(1, fraction));
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  // Unique per instance: two donuts sharing a gradient id would be duplicate
  // element ids in the document, and SVG resolves the reference to whichever
  // came first.
  const gradientId = `donut-${useId().replace(/:/g, '')}`;
  const from = `var(--tone-${tone}-grad-from)`;
  const to = `var(--tone-${tone}-grad-to)`;

  // Leading edge of the arc, measured from twelve o'clock going clockwise.
  const angle = (clamped * 360 - 90) * (Math.PI / 180);
  const markerX = size / 2 + r * Math.cos(angle);
  const markerY = size / 2 + r * Math.sin(angle);

  return (
    <div style={{ position: 'relative', width: size, height: size, flex: 'none' }}>
      <svg
        width={size}
        height={size}
        role={label === undefined ? undefined : 'img'}
        aria-hidden={label === undefined ? true : undefined}
        aria-label={label}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={from} />
            <stop offset="100%" stopColor={to} />
          </linearGradient>
        </defs>
        {track && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--surface-sunken)"
            strokeWidth={thickness}
          />
        )}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth={thickness}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - clamped)}
          transform={`rotate(-90 ${String(size / 2)} ${String(size / 2)})`}
          style={{ transition: 'stroke-dashoffset 0.6s var(--ease)' }}
        />
        {marker && clamped > 0 && clamped < 1 && (
          <circle
            cx={markerX}
            cy={markerY}
            r={thickness * 0.42}
            fill="var(--card)"
            stroke={`var(--tone-${tone}-grad-to)`}
            strokeWidth={Math.max(1.5, thickness * 0.28)}
            style={{ transition: 'cx 0.6s var(--ease), cy 0.6s var(--ease)' }}
          />
        )}
      </svg>
      {children !== undefined && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'grid',
            placeItems: 'center',
            textAlign: 'center',
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function Chip({
  tone = 'neutral',
  children,
}: {
  tone?: Tone | 'neutral';
  children: ReactNode;
}): JSX.Element {
  return (
    <span className={`chip ${tone === 'neutral' ? '' : `tone-${tone}`}`}>{children}</span>
  );
}

export function Dot({
  tone,
  pulse = false,
}: {
  tone: Tone | 'neutral';
  pulse?: boolean;
}): JSX.Element {
  return (
    <span className={`dot tone-${tone}${pulse ? ' pulse' : ''}`} aria-hidden="true" />
  );
}

export function Empty({ children }: { children: ReactNode }): JSX.Element {
  return <p className="empty">{children}</p>;
}

export function Banner({
  tone,
  icon = 'alert',
  children,
}: {
  tone: 'attention' | 'danger' | 'focus';
  icon?: IconName;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className={`banner tone-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>
      <Icon name={icon} size={16} />
      <span>{children}</span>
    </div>
  );
}
