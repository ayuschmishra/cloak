import type { JSX } from 'react';
import type { BreakGate, BreakPolicy, BreakSpec } from '@cloak/shared';
import {
  BREAK_GATE_DELAY_MAX_MS,
  BREAK_GATE_DELAY_MIN_MS,
  BREAK_GATE_TEXT_MAX_LENGTH,
  BREAK_GATE_TEXT_MIN_LENGTH,
  BREAK_HARD_MAX_MS,
  DEFAULT_ACCRUAL_SPEC,
} from '@cloak/shared';
import { Segmented } from './primitives.js';
import { Slider, Toggle } from './editors.js';

/**
 * The break type, its numbers, the start gate and relief for one profile.
 *
 * Every control here edits the policy that is frozen at commit, so all of them
 * are read-only while a session runs — a break that could be lengthened or
 * re-typed mid-session would be a bypass with a friendly name (parity plan
 * phase 12). Switching type resets that type's numbers to a sensible starting
 * point; the numbers shared by every type (longest break, work between breaks)
 * stay where Profiles puts them.
 */

type Kind = BreakSpec['kind'];

const KIND_LABELS: readonly { value: Kind; label: string }[] = [
  { value: 'accrual', label: 'Earned' },
  { value: 'pomodoro', label: 'Pomodoro' },
  { value: 'allowance', label: 'Allowance' },
  { value: 'reward', label: 'Reward' },
  { value: 'sessions', label: 'Sessions' },
];

const KIND_BLURB: Record<Kind, string> = {
  accrual: 'Break time builds up as you work and is spent from one running total.',
  pomodoro:
    'Fixed cycles: work for a set time, then a break becomes available. Every few cycles the break is longer.',
  allowance:
    'A flat amount of break time that you do not have to earn. Either for the whole session, or refilling over a rolling window.',
  reward:
    'Like Earned, but unspent reward expires — a pool you leave alone fades instead of piling up.',
  sessions: 'A fixed number of breaks, each of a fixed length.',
};

/** The starting numbers for a type, used when someone switches to it. */
export function defaultSpecFor(kind: Kind): BreakSpec {
  switch (kind) {
    case 'accrual':
      return DEFAULT_ACCRUAL_SPEC;
    case 'pomodoro':
      return {
        kind,
        workMs: 25 * 60_000,
        breakMs: 5 * 60_000,
        longBreakMs: 15 * 60_000,
        cyclesBeforeLongBreak: 4,
      };
    case 'allowance':
      return { kind, allowanceMs: 30 * 60_000, period: { kind: 'block' } };
    case 'reward':
      return { kind, earnRatio: 0.2, expiresAfterMs: 4 * 60 * 60_000 };
    case 'sessions':
      return { kind, allowedUses: 3, useMs: 10 * 60_000 };
  }
}

const min = (ms: number): number => Math.round(ms / 60_000);
const ms = (m: number): number => m * 60_000;

export function BreakEditor({
  breaks,
  locked,
  onChange,
}: {
  breaks: BreakPolicy;
  locked: boolean;
  onChange: (next: BreakPolicy) => void;
}): JSX.Element {
  const spec = breaks.spec;
  const setSpec = (next: BreakSpec): void => onChange({ ...breaks, spec: next });
  const maxMin = min(BREAK_HARD_MAX_MS);

  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="col" style={{ gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 550 }}>Break type</span>
        <Segmented
          label="Break type"
          value={spec.kind}
          disabled={locked}
          onChange={(kind) => setSpec(defaultSpecFor(kind))}
          options={KIND_LABELS}
        />
        <span className="dim" style={{ fontSize: 12, lineHeight: 1.5 }}>
          {KIND_BLURB[spec.kind]}
        </span>
      </div>

      {spec.kind === 'accrual' && (
        <Slider
          label="Break earned per hour worked"
          value={Math.round(spec.earnRatio * 60)}
          min={0}
          max={30}
          suffix="min"
          disabled={locked}
          onChange={(m) => setSpec({ ...spec, earnRatio: m / 60 })}
        />
      )}

      {spec.kind === 'pomodoro' && (
        <>
          <Slider
            label="Work period"
            value={min(spec.workMs)}
            min={1}
            max={120}
            suffix="min"
            disabled={locked}
            onChange={(m) => setSpec({ ...spec, workMs: ms(m) })}
          />
          <Slider
            label="Short break"
            value={min(spec.breakMs)}
            min={1}
            max={maxMin}
            suffix="min"
            disabled={locked}
            onChange={(m) => setSpec({ ...spec, breakMs: ms(m) })}
          />
          <Slider
            label="Long break"
            value={min(spec.longBreakMs)}
            min={0}
            max={maxMin}
            suffix="min"
            disabled={locked}
            onChange={(m) => setSpec({ ...spec, longBreakMs: ms(m) })}
          />
          <Slider
            label="Long break after every (0 = never)"
            value={spec.cyclesBeforeLongBreak}
            min={0}
            max={12}
            suffix="breaks"
            disabled={locked}
            onChange={(n) => setSpec({ ...spec, cyclesBeforeLongBreak: n })}
          />
        </>
      )}

      {spec.kind === 'allowance' && (
        <>
          <Slider
            label="Allowance"
            value={min(spec.allowanceMs)}
            min={1}
            max={240}
            suffix="min"
            disabled={locked}
            onChange={(m) => setSpec({ ...spec, allowanceMs: ms(m) })}
          />
          <div className="col" style={{ gap: 6 }}>
            <span style={{ fontSize: 13, fontWeight: 550 }}>Refills</span>
            <Segmented
              label="Allowance refills"
              value={spec.period.kind}
              disabled={locked}
              onChange={(k) =>
                setSpec({
                  ...spec,
                  period:
                    k === 'block'
                      ? { kind: 'block' }
                      : { kind: 'rolling', windowMs: ms(240) },
                })
              }
              options={[
                { value: 'block', label: 'Once per session' },
                { value: 'rolling', label: 'Rolling window' },
              ]}
            />
          </div>
          {spec.period.kind === 'rolling' && (
            <Slider
              label="Window length"
              value={min(spec.period.windowMs)}
              min={10}
              max={720}
              suffix="min"
              disabled={locked}
              onChange={(m) =>
                setSpec({ ...spec, period: { kind: 'rolling', windowMs: ms(m) } })
              }
            />
          )}
        </>
      )}

      {spec.kind === 'reward' && (
        <>
          <Slider
            label="Reward earned per hour worked"
            value={Math.round(spec.earnRatio * 60)}
            min={1}
            max={30}
            suffix="min"
            disabled={locked}
            onChange={(m) => setSpec({ ...spec, earnRatio: m / 60 })}
          />
          <Slider
            label="Unspent reward expires after"
            value={Math.round(spec.expiresAfterMs / 3_600_000)}
            min={1}
            max={24}
            suffix="hours"
            disabled={locked}
            onChange={(h) => setSpec({ ...spec, expiresAfterMs: h * 3_600_000 })}
          />
        </>
      )}

      {spec.kind === 'sessions' && (
        <>
          <Slider
            label="Number of breaks"
            value={spec.allowedUses}
            min={0}
            max={20}
            suffix="breaks"
            disabled={locked}
            onChange={(n) => setSpec({ ...spec, allowedUses: n })}
          />
          <Slider
            label="Length of each"
            value={min(spec.useMs)}
            min={1}
            max={maxMin}
            suffix="min"
            disabled={locked}
            onChange={(m) => setSpec({ ...spec, useMs: ms(m) })}
          />
        </>
      )}

      <div className="col" style={{ gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 550 }}>Before a break starts</span>
        <Segmented
          label="Break start gate"
          value={breaks.gate.kind}
          disabled={locked}
          onChange={(kind) => onChange({ ...breaks, gate: defaultGateFor(kind) })}
          options={[
            { value: 'none', label: 'Nothing' },
            { value: 'delay', label: 'Wait' },
            { value: 'randomText', label: 'Retype text' },
          ]}
        />
      </div>
      {breaks.gate.kind === 'delay' && (
        <Slider
          label="Wait before the break begins"
          value={Math.round(breaks.gate.delayMs / 1000)}
          min={BREAK_GATE_DELAY_MIN_MS / 1000}
          max={BREAK_GATE_DELAY_MAX_MS / 1000}
          suffix="sec"
          disabled={locked}
          onChange={(s) =>
            onChange({ ...breaks, gate: { kind: 'delay', delayMs: s * 1000 } })
          }
        />
      )}
      {breaks.gate.kind === 'randomText' && (
        <Slider
          label="Characters to retype"
          value={breaks.gate.length}
          min={BREAK_GATE_TEXT_MIN_LENGTH}
          max={BREAK_GATE_TEXT_MAX_LENGTH}
          suffix="chars"
          disabled={locked}
          onChange={(n) =>
            onChange({ ...breaks, gate: { kind: 'randomText', length: n } })
          }
        />
      )}

      <Toggle
        label="Unblock websites and apps during a break"
        checked={breaks.relief === 'full'}
        disabled={locked}
        onChange={(on) => onChange({ ...breaks, relief: on ? 'full' : 'none' })}
        hint="Off: a break only pauses the countdown. On: the content and network blocks lift for the break and return when it ends. Task Manager, uninstaller and time blocks stay on either way."
      />
    </div>
  );
}

function defaultGateFor(kind: BreakGate['kind']): BreakGate {
  switch (kind) {
    case 'none':
      return { kind: 'none' };
    case 'delay':
      return { kind: 'delay', delayMs: 60_000 };
    case 'randomText':
      return { kind: 'randomText', length: 16 };
  }
}
