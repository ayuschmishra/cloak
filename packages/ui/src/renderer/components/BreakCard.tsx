import { useState, type JSX } from 'react';
import type { BreakStatus } from '@cloak/shared';
import { BREAK_HARD_MAX_MS, BREAK_PRESET_MINUTES, BREAK_STEP_MS } from '@cloak/shared';
import { Card, Chip, Donut, Empty } from './primitives.js';
import { Icon } from './Icon.js';
import { humanDuration, shortDuration } from '../core/format.js';

/**
 * The break card.
 *
 * The ring is the break, not the session — the session already has its own
 * countdown two cards up, and two rings counting down different things would be
 * read as one broken thing. So this ring answers a single question and swaps
 * which one depending on what is happening:
 *
 *   working    how much break time is banked, out of a full break
 *   on a break how much of it is left
 *
 * Green throughout, because a break is a good state rather than a lapse.
 *
 * ## Choosing a length
 *
 * A slider, in whole minutes, up to whatever the policy allows. Presets alone
 * were the wrong shape: they answer "which of these five" when the question is
 * "how long do I need", and the honest answer to that is often eleven minutes.
 * The six quick picks stay beside it because dragging to exactly 15 is fiddlier
 * than pressing 15.
 *
 * The slider runs the **whole** range even when most of it has not been earned,
 * and the track shows where the earned part stops. Capping the slider at the
 * budget would have been tidier and would have hidden the thing worth knowing:
 * that longer breaks exist and are a few more minutes of work away.
 */
export function BreakCard({
  breaks,
  onStart,
  onEnd,
}: {
  breaks: BreakStatus;
  onStart: (durationMs: number) => void;
  onEnd: () => void;
}): JSX.Element {
  // Null until the user touches the control, at which point it holds their
  // choice. Defaulting to "everything earned" keeps the button meaningful before
  // anyone has decided anything.
  const [chosenMs, setChosenMs] = useState<number | null>(null);

  if (!breaks.enabled) {
    return (
      <Card title="Break timer" icon="clock">
        <Empty>Breaks are switched off for this session.</Empty>
      </Card>
    );
  }

  const ceilingMs = BREAK_HARD_MAX_MS;
  const availableMs = Math.min(breaks.availableMs, ceilingMs);
  const wantedMs = Math.min(chosenMs ?? availableMs, ceilingMs);
  const affordable = wantedMs > 0 && wantedMs <= availableMs;
  const canStart = !breaks.active && breaks.blockedReason === null && affordable;

  const fullBreakMs = Math.max(availableMs, breaks.plannedMs, BREAK_STEP_MS);
  const fraction = breaks.active
    ? breaks.plannedMs === 0
      ? 0
      : breaks.remainingMs / breaks.plannedMs
    : Math.min(1, availableMs / fullBreakMs);
  const dialMs = breaks.active ? breaks.remainingMs : availableMs;

  return (
    <Card
      title="Break timer"
      icon="clock"
      extra={
        <Chip tone={availableMs > 0 ? 'focus' : 'neutral'}>
          {humanDuration(availableMs)} banked
        </Chip>
      }
    >
      <div className="col" style={{ alignItems: 'center', gap: 13 }}>
        <Donut
          fraction={fraction}
          size={148}
          thickness={11}
          tone="focus"
          marker={breaks.active}
          label={
            breaks.active
              ? `${shortDuration(breaks.remainingMs)} of the break remaining`
              : `${humanDuration(availableMs)} of break time banked`
          }
        >
          <div className="col" style={{ gap: 4, alignItems: 'center' }}>
            <span
              className="countdown"
              style={{ fontSize: 27, color: 'var(--tone-focus)' }}
            >
              {shortDuration(dialMs)}
            </span>
            <span className="dim" style={{ fontSize: 11 }}>
              {breaks.active ? 'on a break' : 'banked'}
            </span>
          </div>
        </Donut>

        <div className="col" style={{ gap: 7, width: '100%' }}>
          <Row
            label="Time since last break"
            value={
              breaks.breaksTaken === 0
                ? 'no breaks yet'
                : humanDuration(breaks.sinceLastBreakMs)
            }
          />
          <Row
            label="Break vs work"
            value={`${humanDuration(breaks.usedMs)} / ${humanDuration(breaks.workedMs)}`}
          />
        </div>

        {breaks.active ? (
          <button type="button" className="btn primary block" onClick={onEnd}>
            <Icon name="play" size={14} /> Back to work
          </button>
        ) : (
          <>
            <div className="col" style={{ gap: 9, width: '100%' }}>
              <div className="row" style={{ gap: 10 }}>
                <span className="dim grow" style={{ fontSize: 12 }}>
                  Break length
                </span>
                <span
                  className="mono"
                  style={{
                    fontSize: 15,
                    fontWeight: 650,
                    color: affordable ? 'var(--tone-focus)' : 'var(--text-3)',
                  }}
                >
                  {Math.round(wantedMs / 60_000)} min
                </span>
              </div>

              <input
                className="break-slider"
                type="range"
                min={1}
                max={Math.round(ceilingMs / 60_000)}
                step={1}
                value={Math.max(1, Math.round(wantedMs / 60_000))}
                aria-label="Break length in minutes"
                aria-valuetext={`${String(Math.round(wantedMs / 60_000))} minutes`}
                // The earned share of the track is painted green and the rest
                // grey, so the budget is visible on the control being used to
                // spend it rather than only in a sentence underneath.
                style={
                  {
                    '--earned': `${String((availableMs / ceilingMs) * 100)}%`,
                  } as React.CSSProperties
                }
                onChange={(e) => setChosenMs(Number(e.target.value) * 60_000)}
              />

              <div className="row wrap" style={{ gap: 5 }}>
                {BREAK_PRESET_MINUTES.filter((m) => m * 60_000 <= ceilingMs).map((m) => {
                  const ms = m * 60_000;
                  return (
                    <button
                      key={m}
                      type="button"
                      className={`btn sm${Math.round(wantedMs / 60_000) === m ? ' primary' : ''}`}
                      disabled={ms > availableMs}
                      title={
                        ms > availableMs
                          ? `${humanDuration(ms - availableMs)} more of work earns this`
                          : undefined
                      }
                      onClick={() => setChosenMs(ms)}
                    >
                      {m}m
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="button"
              className="btn primary block"
              disabled={!canStart}
              title={breaks.blockedReason ?? undefined}
              onClick={() => onStart(wantedMs)}
            >
              <Icon name="clock" size={14} />
              {affordable
                ? `Take a ${String(Math.round(wantedMs / 60_000))} minute break`
                : `Only ${humanDuration(availableMs)} earned`}
            </button>
          </>
        )}

        <p
          className="dim"
          style={{ margin: 0, fontSize: 11.5, lineHeight: 1.5, textAlign: 'center' }}
        >
          {breaks.blockedReason ??
            (breaks.active
              ? 'The countdown is paused. Everything else stays blocked.'
              : 'A break pauses the countdown. Nothing is unblocked, and the session simply ends later.')}
        </p>

        {breaks.breaksTaken > 0 && (
          <Chip tone="focus">
            {breaks.breaksTaken} break{breaks.breaksTaken === 1 ? '' : 's'} taken
          </Chip>
        )}
      </div>
    </Card>
  );
}

function Row({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="row" style={{ gap: 8, fontSize: 12.5 }}>
      <span className="dim grow truncate">{label}</span>
      <span className="mono" style={{ fontWeight: 550 }}>
        {value}
      </span>
    </div>
  );
}
