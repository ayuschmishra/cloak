import { useMemo, useState, type JSX } from 'react';
import type {
  BlockedAttempt,
  CoreState,
  FirstDayOfWeek,
  HistoryEntry,
  Profile,
  ScheduleRule,
  WeeklyStats,
} from '@cloak/shared';
import { Banner, Segmented } from '../components/primitives.js';
import { InfoLine, SectionTitle } from '../components/ct.js';
import { BreakCard } from '../components/BreakCard.js';
import { DayGrid, buildDayBlocks } from '../components/DayGrid.js';
import { TimelineChart, WeekChart } from '../components/TimelineChart.js';
import { Icon } from '../components/Icon.js';
import { Mascot } from '../components/Mascot.js';
import { TimerCard, type NextBlock } from '../components/TimerCard.js';
import {
  clockDuration,
  humanDuration,
  minuteOfDayLabel,
  timeOfDay,
} from '../core/format.js';
import { todayIndex, weekdayLabels } from '../core/ranges.js';
import { buildToday } from '../core/today.js';
import type { Hint } from '../core/hints.js';
import type { HintId } from '../core/preferences.js';

const GOAL_MS = 4 * 60 * 60_000;

function outcomeText(h: HistoryEntry): string {
  if (h.outcome === 'completed') return 'Completed';
  if (h.outcome === 'failed') return 'Failed';
  return 'Ended early';
}

/**
 * Dashboard — Cold Turkey's three sections (active blocks, today's upcoming
 * blocks, a summary of today's blocks), then Cloak's focused-today grid and
 * chart underneath.
 */
export function Overview({
  state,
  stats,
  profiles,
  history,
  schedules,
  blocked,
  firstDayOfWeek,
  hints,
  onDismissHint,
  onHintAction,
  onOpenBlocks,
  onStopCode,
  onMasterReset,
  onStartBreak,
  onEndBreak,
}: {
  state: CoreState;
  stats: WeeklyStats;
  profiles: readonly Profile[];
  history: readonly HistoryEntry[];
  schedules: readonly ScheduleRule[];
  blocked: readonly BlockedAttempt[];
  firstDayOfWeek: FirstDayOfWeek;
  hints: readonly Hint[];
  onDismissHint: (id: HintId) => void;
  onHintAction: (hint: Hint) => void;
  onOpenBlocks: () => void;
  onStopCode: () => void;
  onMasterReset: () => void;
  onStartBreak: (durationMs: number) => void;
  onEndBreak: () => void;
}): JSX.Element {
  const [range, setRange] = useState<'day' | 'week'>('day');
  const locked = state.sessionState === 'locked';
  const today = useMemo(
    () => buildToday(state.nowWallClock, history, state, schedules),
    [state, history, schedules],
  );
  const dayBlocks = useMemo(() => {
    const blockedMinutes = blocked.map((b) => {
      const d = new Date(b.atWallClock);
      return d.getHours() * 60 + d.getMinutes();
    });
    return buildDayBlocks(
      today.sessions,
      blockedMinutes,
      today.upcoming.map((u) => ({ startMinute: u.startMinute, endMinute: u.endMinute })),
    );
  }, [today, blocked]);
  const timeline = useMemo(() => {
    const counts = new Map<number, number>();
    for (const b of blocked) {
      const h = new Date(b.atWallClock).getHours();
      counts.set(h, (counts.get(h) ?? 0) + 1);
    }
    return Array.from({ length: 24 }, (_, hour) => ({
      hour,
      focusedMs: today.focusedByHour[hour] ?? 0,
      scheduledMs: today.scheduledByHour[hour] ?? 0,
      blockedAttempts: counts.get(hour) ?? 0,
    }));
  }, [today, blocked]);
  const dayIdx = todayIndex(state.nowWallClock, firstDayOfWeek);
  const labels = weekdayLabels(firstDayOfWeek);
  const nameOf = (id: string): string =>
    profiles.find((p) => p.id === id)?.name ?? 'Block';

  const { snapshot, progress } = state;

  const nextUp = today.upcoming.find((u) => u.startMinute > today.nowMinute) ?? null;
  const next: NextBlock | null =
    nextUp === null
      ? null
      : {
          name: nameOf(nextUp.rule.profileId),
          startLabel: minuteOfDayLabel(nextUp.startMinute),
          durationMs: (nextUp.endMinute - nextUp.startMinute) * 60_000,
          accent: profiles.find((p) => p.id === nextUp.rule.profileId)?.accent ?? null,
        };
  const runningAccent =
    snapshot === null
      ? null
      : (profiles.find((p) => p.id === snapshot.profileId)?.accent ?? null);
  // The pause button opens the break panel; the panel itself says what is earned.
  const canBreak = locked && snapshot !== null && snapshot.policy.breaks.enabled;
  const [breaksOpen, setBreaksOpen] = useState(false);
  const showBreaks = canBreak && (breaksOpen || state.breaks.active);

  return (
    <div className="ct-page">
      {state.protection !== 'healthy' && (
        <Banner tone={state.protection === 'degraded' ? 'attention' : 'danger'}>
          <strong>Protection is {state.protection}.</strong>{' '}
          {state.protectionDetail ??
            'Cloak is re-applying your restrictions. They remain in force in the meantime.'}
        </Banner>
      )}
      {locked && state.youtubeFilter.detail !== null && (
        <Banner tone={state.youtubeFilter.blockOutright ? 'attention' : 'danger'}>
          {state.youtubeFilter.detail}{' '}
          {state.youtubeFilter.blockOutright
            ? 'Turning the Cloak extension back on in your browser restores it.'
            : 'This block allows an unfiltered YouTube rather than none.'}
        </Banner>
      )}
      {hints.map((h) => (
        <div className={`ct-hint tone-${h.tone}`} key={h.id} role="status">
          <Icon name="alert" size={14} />
          <span className="grow">
            <strong>{h.title}.</strong> {h.body}
          </span>
          {h.action !== null && (
            <button type="button" className="btn sm" onClick={() => onHintAction(h)}>
              {h.action.label}
            </button>
          )}
          {h.dismissible && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => onDismissHint(h.id)}
            >
              Don’t show again
            </button>
          )}
        </div>
      ))}

      <div className="mine-hero">
        <div className="mine-hello">
          <Mascot />
          <div className="mine-hello-text">
            {locked && snapshot !== null ? (
              <>
                <h2>Locked in</h2>
                <p>
                  <span
                    className="mine-dot"
                    style={{
                      background:
                        runningAccent === null
                          ? 'var(--mine-accent)'
                          : `var(--cat-${runningAccent})`,
                    }}
                  />
                  {snapshot.profileName} until{' '}
                  {timeOfDay(snapshot.plannedEndWallClock + state.breaks.usedMs)}.{' '}
                  {state.blockedAttempts} blocked.
                </p>
              </>
            ) : (
              <>
                <h2>All clear</h2>
                <p>
                  {next === null
                    ? 'Nothing scheduled today.'
                    : `${next.name} starts at ${next.startLabel}.`}
                </p>
              </>
            )}
          </div>
        </div>
        <TimerCard
          state={state}
          profiles={profiles}
          next={next}
          canBreak={canBreak}
          onBreak={() => setBreaksOpen((o) => !o)}
          onStop={state.stopCode.configured ? onStopCode : onMasterReset}
          onStart={onOpenBlocks}
          breaksOpen={showBreaks}
        >
          {showBreaks && (
            <div className="mine-breaks">
              <BreakCard
                breaks={state.breaks}
                onStart={onStartBreak}
                onEnd={onEndBreak}
              />
            </div>
          )}
        </TimerCard>
      </div>

      <section>
        <SectionTitle>Active blocks</SectionTitle>
        {locked && snapshot !== null && progress !== null ? (
          <>
            <div className="ct-block running ct-active">
              <div className="ct-block-top">
                <span className="ct-block-name static">{snapshot.profileName}</span>
                <span className="ct-active-time">
                  <span className="countdown">{clockDuration(progress.remainingMs)}</span>{' '}
                  left
                </span>
                <span className="grow" />
                {state.stopCode.configured && (
                  <button type="button" className="btn" onClick={onStopCode}>
                    <Icon name="lock" size={13} /> End with your{' '}
                    {state.stopCode.kind === 'pin' ? 'PIN' : 'passphrase'}
                  </button>
                )}
                <button type="button" className="btn danger" onClick={onMasterReset}>
                  {state.reset.kind === 'running' ? (
                    <>
                      Reset in progress ·{' '}
                      <span className="countdown">
                        {clockDuration(state.reset.progress.remainingMs)}
                      </span>{' '}
                      left
                    </>
                  ) : state.reset.kind === 'complete' ? (
                    'Finish the 48-hour reset'
                  ) : (
                    '48-hour reset'
                  )}
                </button>
              </div>
              {/* Draws what is LEFT, like the countdown beside it. */}
              <div
                className="ct-progress"
                role="img"
                aria-label={`${String(Math.round((1 - progress.fraction) * 100))}% of the session remaining`}
              >
                <i
                  style={{
                    width: `${String(Math.round((1 - progress.fraction) * 100))}%`,
                  }}
                />
              </div>
              <div className="ct-block-links static">
                <span>
                  Started {timeOfDay(snapshot.startedAtWallClock)} · ends{' '}
                  {timeOfDay(snapshot.plannedEndWallClock + state.breaks.usedMs)}
                  {state.breaks.usedMs > 0 &&
                    ` (+${humanDuration(state.breaks.usedMs)} of breaks)`}
                </span>
                <span>{snapshot.policy.lockdown} lockdown</span>
                <span>{humanDuration(progress.elapsedMs)} focused</span>
                <span>Locked</span>
              </div>
            </div>
            <p className="ct-help">
              Closing this window won&rsquo;t end the session, and neither will
              restarting.
              {!state.stopCode.configured &&
                ' No stop code is set, so the 48-hour reset is its only exit.'}
            </p>
          </>
        ) : (
          <InfoLine>
            No active blocks right now.{' '}
            <button type="button" className="ct-link" onClick={onOpenBlocks}>
              Start a new block
            </button>
            .
          </InfoLine>
        )}
        {!locked && state.reset.kind !== 'not-started' && (
          <InfoLine>
            A 48-hour reset is{' '}
            {state.reset.kind === 'running'
              ? `running — ${clockDuration(state.reset.progress.remainingMs)} left`
              : 'ready to finish'}
            .{' '}
            <button type="button" className="ct-link" onClick={onMasterReset}>
              Open it
            </button>
          </InfoLine>
        )}
      </section>

      <section>
        <SectionTitle>Today&rsquo;s upcoming blocks</SectionTitle>
        {today.upcoming.length === 0 ? (
          <InfoLine>
            No upcoming blocks for today.{' '}
            <button type="button" className="ct-link" onClick={onOpenBlocks}>
              Schedule a block
            </button>
            .
          </InfoLine>
        ) : (
          <div className="ct-table">
            {today.upcoming.map((u) => (
              <div className="ct-table-row" key={u.rule.id}>
                <strong>{nameOf(u.rule.profileId)}</strong>
                <span>
                  {minuteOfDayLabel(u.startMinute)} –{' '}
                  {minuteOfDayLabel(u.endMinute % 1440)}
                </span>
                <span className="dim">
                  {u.startMinute <= today.nowMinute ? 'Now' : u.rule.label}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionTitle>Summary of today&rsquo;s blocks</SectionTitle>
        {today.finished.length === 0 && !locked ? (
          <InfoLine>No blocks have run today.</InfoLine>
        ) : (
          <div className="ct-table">
            {locked && snapshot !== null && (
              <div className="ct-table-row">
                <strong>{snapshot.profileName}</strong>
                <span>{timeOfDay(snapshot.startedAtWallClock)} – now</span>
                <span>{humanDuration(progress?.elapsedMs ?? 0)} focused</span>
                <span className="dim">{state.blockedAttempts} blocked</span>
                <span className="tone-focus">Running</span>
              </div>
            )}
            {today.finished.map((h) => (
              <div
                className="ct-table-row"
                key={h.sessionId || String(h.startedAtWallClock)}
              >
                <strong>{h.profileName}</strong>
                <span>
                  {timeOfDay(h.startedAtWallClock)} – {timeOfDay(h.endedAtWallClock)}
                </span>
                <span>{humanDuration(h.focusedMs)} focused</span>
                <span className="dim">{h.blockedAttempts} blocked</span>
                <span
                  className={h.outcome === 'completed' ? 'tone-focus' : 'tone-attention'}
                >
                  {outcomeText(h)}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <SectionTitle
          extra={
            <Segmented
              label="Range"
              value={range}
              onChange={setRange}
              options={[
                { value: 'day', label: 'Today' },
                { value: 'week', label: 'This week' },
              ]}
            />
          }
        >
          Focused today
        </SectionTitle>
        <div className="ct-focus-row">
          <div className="ct-panel">
            <DayGrid
              blocks={dayBlocks}
              nowMinute={today.nowMinute}
              focusedMs={today.focusedMs}
              goalMs={GOAL_MS}
            />
          </div>
          <div className="ct-panel grow">
            {range === 'day' ? (
              <TimelineChart bars={timeline} />
            ) : (
              <WeekChart
                days={stats.byDay.map((ms, i) => ({
                  label: labels[i] ?? '',
                  focusedMs: i === dayIdx ? Math.max(ms, today.focusedMs) : ms,
                  today: i === dayIdx,
                }))}
                goalMs={GOAL_MS}
              />
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
