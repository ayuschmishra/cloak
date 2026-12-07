import type { JSX } from 'react';

const TICKS = 30;

/** "50 min", "4 hr", "45 sec" — the unit Windows Clock would show. */
export function dialReading(ms: number): { num: string; unit: string } {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return { num: String(s), unit: 'sec' };
  const m = Math.ceil(s / 60);
  if (m < 120) return { num: String(m), unit: 'min' };
  const h = m / 60;
  return { num: Number.isInteger(h) ? String(h) : h.toFixed(1), unit: 'hr' };
}

/**
 * A Windows Clock style dial: thirty ticks, the ones for the time still left lit
 * in the ring colour, counting clockwise from the top.
 *
 * `fraction` is how much of the session is LEFT, 0..1. Idle passes null, which
 * lights only the top tick, as the Clock app does before you start.
 */
export function FocusDial({
  fraction,
  remainingMs,
  sub,
  label,
}: {
  fraction: number | null;
  remainingMs: number;
  sub: string;
  label: string;
}): JSX.Element {
  const lit =
    fraction === null ? 1 : Math.round(Math.min(1, Math.max(0, fraction)) * TICKS);
  const { num, unit } =
    fraction === null && remainingMs <= 0
      ? { num: '—', unit: '' }
      : dialReading(remainingMs);
  return (
    <div className="dial" role="img" aria-label={label}>
      {Array.from({ length: TICKS }, (_, i) => (
        <div
          key={i}
          className={i < lit ? 'dial-tick lit' : 'dial-tick'}
          style={{ transform: `rotate(${String(i * (360 / TICKS))}deg)` }}
        >
          <span />
        </div>
      ))}
      <div className="dial-face">
        <span>
          <span className="dial-num">{num}</span>
          <span className="dial-unit">{unit}</span>
        </span>
        <span className="dial-sub">{sub}</span>
      </div>
    </div>
  );
}

/** The Windows Clock "keep on top" glyph. */
export function KeepOnTopGlyph(): JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.5 7.5v-4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-4" />
      <path d="M9 2.5v5h4.5" />
      <path d="M2.5 13.5L7 9" />
      <path d="M4.2 9H7v2.8" />
    </svg>
  );
}

/** Windows Clock's "back to full view": the same tile, the arrow pointing out. */
export function BackToFullGlyph(): JSX.Element {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.5 7.5v-4a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-4" />
      <path d="M9 2.5v5h4.5" />
      <path d="M7 9L2.7 13.3" />
      <path d="M2.5 10.5v3h3" />
    </svg>
  );
}
