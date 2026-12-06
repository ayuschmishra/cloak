import type { JSX } from 'react';
import { Bar, type Tone } from './primitives.js';

export interface Metric {
  readonly label: string;
  readonly value: string;
  readonly fraction: number;
  readonly tone: Tone;
  /** Overrides the tone with an identity colour (a profile's own). */
  readonly color?: string | undefined;
  /** Small square shown before the label, matching the bar. */
  readonly swatch?: boolean | undefined;
}

/**
 * Name · bar · value.
 *
 * The bar carries the tone, so a list of these reads as a small chart rather
 * than a table: the eye picks up which rows are focus (green), which are
 * attention (amber) and which are simply duration (blue) before reading a word.
 */
export function MetricRows({ metrics }: { metrics: readonly Metric[] }): JSX.Element {
  return (
    <div>
      {metrics.map((m) => (
        <div className="metric-row" key={m.label}>
          <span className="row truncate" style={{ gap: 8 }} title={m.label}>
            {m.color !== undefined && (
              <span
                className="swatch"
                style={{ background: m.color }}
                aria-hidden="true"
              />
            )}
            <span className="truncate">{m.label}</span>
          </span>
          <Bar fraction={m.fraction} tone={m.tone} color={m.color} label={m.label} />
          <span className="value">{m.value}</span>
        </div>
      ))}
    </div>
  );
}
