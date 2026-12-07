import { useEffect, useMemo, useState, type JSX } from 'react';
import type {
  FirstDayOfWeek,
  HistoryEntry,
  Profile,
  RangeTotals,
  SessionState,
  TargetTotal,
} from '@cloak/shared';
import {
  Bar,
  Banner,
  Card,
  Dot,
  Donut,
  Empty,
  Segmented,
} from '../components/primitives.js';
import { MetricRows, type Metric } from '../components/MetricRows.js';
import { Icon } from '../components/Icon.js';
import { accentVar } from '../core/accents.js';
import type { CoreClient } from '../core/CoreClient.js';
import { compactNumber, dayLabel, humanDuration, timeOfDay } from '../core/format.js';
import { activityCsv, activityInRange, downloadText, historyCsv } from '../core/csv.js';
import {
  RANGE_PRESETS,
  WEEKDAY_SHORT,
  localDateOf,
  rangeFor,
  type RangePreset,
} from '../core/ranges.js';

/** The service's own caps — asked for in full, so a range is never silently short. */
export type StatsTab = 'blocks' | 'websites' | 'apps';

const HISTORY_LIMIT = 500;
const ACTIVITY_LIMIT = 500;

interface RangeData {
  readonly totals: RangeTotals;
  readonly history: readonly HistoryEntry[];
  readonly sites: readonly TargetTotal[];
  readonly apps: readonly TargetTotal[];
}

/**
 * What happened, in the user's own words rather than a verdict on them.
 *
 * Blueprint §22 is the constraint that shaped this screen, and it is easier to
 * state as a list of things not on it: no streaks, no targets, no percentage
 * scored against a goal the user never set, no red for a short week. A focus
 * tool that grades you gives you a second thing to fail at.
 *
 * So the numbers are counts and durations and the language is past tense and
 * factual. Nothing here is compared against anything: there is no target to fall
 * short of and no previous week to have done worse than.
 *
 * Every figure is for one date range — Cold Turkey's This week, Last week, This
 * month, Last month, Last 7 days, Last 30 days or two dates — and every one is
 * the service's answer for that range (`stats.range`, `history.list`,
 * `activity.topTargets`), never a total re-derived here from a partial list.
 */
export function Stats({
  core,
  profiles,
  nowWallClock,
  firstDayOfWeek,
  sessionState,
  tab = 'blocks',
}: {
  /** Cold Turkey's three statistics tabs. */
  tab?: StatsTab;
  core: CoreClient;
  profiles: readonly Profile[];
  /** Passed in rather than read here — the renderer owns no clock. */
  nowWallClock: number;
  firstDayOfWeek: FirstDayOfWeek;
  /** A session ending changes every number here, so it is a reason to ask again. */
  sessionState: SessionState;
}): JSX.Element {
  const [preset, setPreset] = useState<RangePreset>('this-week');
  const [custom, setCustom] = useState(() => {
    const weekAgo = new Date(nowWallClock);
    weekAgo.setDate(weekAgo.getDate() - 6);
    return { from: localDateOf(weekAgo.getTime()), to: localDateOf(nowWallClock) };
  });
  const [data, setData] = useState<RangeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  const range = rangeFor(preset, nowWallClock, firstDayOfWeek, custom);
  const from = range?.fromWallClock ?? null;
  const until = range?.untilWallClock ?? null;

  useEffect(() => {
    if (from === null || until === null) return;
    let cancelled = false;
    const window = { sinceWallClock: from, untilWallClock: until };
    void Promise.all([
      core.request('stats.range', { fromWallClock: from, untilWallClock: until }),
      core.request('history.list', { ...window, limit: HISTORY_LIMIT }),
      core.request('activity.topTargets', {
        kind: 'site',
        ...window,
        limit: ACTIVITY_LIMIT,
      }),
      core.request('activity.topTargets', {
        kind: 'app',
        ...window,
        limit: ACTIVITY_LIMIT,
      }),
    ])
      .then(([totals, history, sites, apps]) => {
        if (cancelled) return;
        setData({ totals, history, sites, apps });
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [core, from, until, sessionState, reload]);

  const accentOf = useMemo(
    () => new Map(profiles.map((p) => [p.name, accentVar(p.accent)])),
    [profiles],
  );

  const title =
    preset === 'custom' && range !== null
      ? `${dayLabel(range.fromWallClock)} – ${dayLabel(range.untilWallClock - 1)}`
      : (RANGE_PRESETS.find((p) => p.value === preset)?.label ?? '');

  return (
    <div className="grid cols-12">
      <div className="span-12">
        <RangePicker
          preset={preset}
          onPreset={setPreset}
          custom={custom}
          onCustom={setCustom}
          valid={range !== null}
        />
      </div>

      {error !== null && (
        <div className="span-12">
          <Banner tone="danger">Could not read your statistics: {error}</Banner>
        </div>
      )}

      {data === null ? (
        <div className="span-12">
          <Empty>Reading your statistics…</Empty>
        </div>
      ) : (
        <RangeView
          tab={tab}
          data={data}
          title={title}
          nowWallClock={nowWallClock}
          accentOf={accentOf}
          onExportActivity={() => {
            if (from === null || until === null) return;
            void core
              .request('activity.export', undefined)
              .then(({ contents }) =>
                downloadText(
                  `cloak-websites-and-apps-${localDateOf(from)}-to-${localDateOf(until - 1)}.csv`,
                  activityCsv(activityInRange(contents, from, until)),
                ),
              );
          }}
          onExportSessions={() => {
            if (from === null || until === null) return;
            downloadText(
              `cloak-sessions-${localDateOf(from)}-to-${localDateOf(until - 1)}.csv`,
              historyCsv(data.history),
            );
          }}
          onDeleteActivity={() =>
            core
              .request('activity.clear', {})
              .then(() => setReload((n) => n + 1))
              .catch((err: unknown) =>
                setError(err instanceof Error ? err.message : String(err)),
              )
          }
        />
      )}
    </div>
  );
}

function RangePicker({
  preset,
  onPreset,
  custom,
  onCustom,
  valid,
}: {
  preset: RangePreset;
  onPreset: (p: RangePreset) => void;
  custom: { from: string; to: string };
  onCustom: (c: { from: string; to: string }) => void;
  valid: boolean;
}): JSX.Element {
  return (
    <div className="col" style={{ gap: 8 }}>
      {/* Buttons that wrap rather than one segmented control: seven of them do
          not fit a narrow window on one line, and the layout check forbids a
          sideways scroll. */}
      <div className="row wrap" style={{ gap: 8 }}>
        <select
          className="field ct-select"
          aria-label="Date range"
          value={preset}
          onChange={(e) => onPreset(e.target.value as RangePreset)}
        >
          {RANGE_PRESETS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
      {preset === 'custom' && (
        <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
          <input
            className="field"
            type="date"
            style={{ maxWidth: 170 }}
            aria-label="From"
            value={custom.from}
            onChange={(e) => onCustom({ ...custom, from: e.target.value })}
          />
          <span className="dim">to</span>
          <input
            className="field"
            type="date"
            style={{ maxWidth: 170 }}
            aria-label="To"
            value={custom.to}
            onChange={(e) => onCustom({ ...custom, to: e.target.value })}
          />
          {!valid && (
            <span className="dim" style={{ fontSize: 12 }}>
              Pick two dates, the second on or after the first.
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function RangeView({
  tab,
  data,
  title,
  nowWallClock,
  accentOf,
  onExportActivity,
  onExportSessions,
  onDeleteActivity,
}: {
  tab: StatsTab;
  data: RangeData;
  title: string;
  nowWallClock: number;
  accentOf: ReadonlyMap<string, string>;
  onExportActivity: () => void;
  onExportSessions: () => void;
  onDeleteActivity: () => Promise<void>;
}): JSX.Element {
  const { totals, history } = data;
  const completionFraction =
    totals.sessions === 0 ? 0 : totals.completed / totals.sessions;

  const byProfile: Metric[] = (() => {
    const max = totals.byProfile[0]?.focusedMs ?? 0;
    return totals.byProfile.map((p) => ({
      label: p.profileName,
      value: humanDuration(p.focusedMs),
      fraction: max === 0 ? 0 : p.focusedMs / max,
      tone: 'time' as const,
      color: accentOf.get(p.profileName),
      swatch: true,
    }));
  })();

  /*
   * Only two of these are coloured, and neither is amber.
   *
   * Amber means "look at this, something needs attention". Ending a session
   * early or being blocked a lot are neither of them problems — they are things
   * that happened. Painting them as warnings turns a record into a scorecard,
   * which is what §22 rules out. They get the ordinary text colour, the same as
   * any other number on the screen.
   */
  const NEUTRAL = 'var(--text-1)';
  const tiles: readonly [string, string, string][] = [
    ['Focused time', humanDuration(totals.focusedMs), 'var(--tone-time)'],
    ['Sessions', String(totals.sessions), NEUTRAL],
    ['Ran to the end', String(totals.completed), 'var(--tone-focus)'],
    ['Ended early', String(totals.endedEarly), NEUTRAL],
    /*
     * Shown only if it ever happened.
     *
     * No new session can end this way — the emergency unlock was retired in
     * parity plan step 8.4 — so for most ranges this is a tile permanently
     * reading zero, which is clutter that also invites the question "how do I
     * do that?" about a door that no longer exists. Deleting the counter
     * instead was the tempting move and the wrong one: ranges from before the
     * update have real unlocks in them, and a tile that cannot appear is a
     * quiet way of editing the user's history. So it appears when it is true.
     */
    ...(totals.emergencyUnlocks > 0
      ? [
          ['Emergency unlocks', String(totals.emergencyUnlocks), NEUTRAL] as [
            string,
            string,
            string,
          ],
        ]
      : []),
    ['Blocked attempts', compactNumber(totals.blockedAttempts), NEUTRAL],
  ];

  if (tab === 'websites' || tab === 'apps') {
    return (
      <>
        <div className="span-8">
          {tab === 'websites' ? (
            <ActivityCard
              title="Time spent using websites"
              icon="globe"
              rows={data.sites}
              searchLabel="Search websites"
              empty="No website time in this range. It is recorded during sessions, by the Cloak browser extension."
            />
          ) : (
            <ActivityCard
              title="Time spent using apps"
              icon="app"
              rows={data.apps}
              searchLabel="Search apps by file name"
              empty="No app time in this range. Cloak records which app is in front, during sessions only."
            />
          )}
        </div>
        <div className="span-4">
          <YourStatistics
            hasActivity={data.sites.length > 0 || data.apps.length > 0}
            onExport={onExportActivity}
            onDelete={onDeleteActivity}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <div className="span-12">
        <div className="grid cols-3">
          {tiles.map(([label, value, colour]) => (
            <Card key={label}>
              <span className="stat-label">{label}</span>
              <div className="stat-value" style={{ marginTop: 3, color: colour }}>
                {value}
              </div>
            </Card>
          ))}
        </div>
      </div>

      <div className="span-7">
        <Card title={`Time with active blocks · ${title}`} icon="chart">
          {totals.focusedMs === 0 ? (
            <Empty>Nothing recorded in this range yet.</Empty>
          ) : (
            <DayBars totals={totals} accentOf={accentOf} />
          )}
        </Card>
      </div>

      <div className="span-5">
        <Card title="How they ended" icon="focus">
          <div className="row" style={{ gap: 14 }}>
            <Donut
              fraction={completionFraction}
              size={92}
              label={`${String(totals.completed)} of ${String(totals.sessions)} ran to the end`}
            >
              <span className="col" style={{ gap: 0, alignItems: 'center' }}>
                <span style={{ fontWeight: 650, fontSize: 17 }}>{totals.sessions}</span>
                <span className="stat-label">sessions</span>
              </span>
            </Donut>
            <div className="grow">
              <MetricRows
                metrics={[
                  {
                    label: 'Ran to the end',
                    value: String(totals.completed),
                    fraction: completionFraction,
                    tone: 'focus',
                  },
                  {
                    label: 'Ended early',
                    value: String(totals.endedEarly),
                    fraction:
                      totals.sessions === 0 ? 0 : totals.endedEarly / totals.sessions,
                    tone: 'time',
                    color: 'var(--text-3)',
                  },
                ]}
              />
            </div>
          </div>
          {/*
            No praise and no reproach for either number. Ending a session early
            is a decision the user made with the information they had, and this
            screen's job is to show it back, not to rank it.
          */}
          <p className="dim" style={{ fontSize: 12, marginTop: 10 }}>
            Both are just counts. Ending early is a choice Cloak is built to allow.
          </p>
        </Card>
      </div>

      <div className="span-5">
        <div className="grid" style={{ gap: 'var(--gap)' }}>
          <Card title="Where the time went" icon="user">
            {byProfile.length === 0 ? (
              <Empty>No sessions in this range.</Empty>
            ) : (
              <MetricRows metrics={byProfile} />
            )}
          </Card>
        </div>
      </div>

      <div className="span-7">
        <Card
          title="Session history"
          icon="sessions"
          bodyClass="flush"
          extra={
            <button
              type="button"
              className="btn sm"
              disabled={history.length === 0}
              onClick={onExportSessions}
            >
              Export CSV
            </button>
          }
        >
          {history.length === 0 ? (
            <Empty>No sessions in this range.</Empty>
          ) : (
            <>
              {history.map((h) => (
                <div className="list-row" key={h.sessionId}>
                  <Dot tone={h.outcome === 'completed' ? 'focus' : 'neutral'} />
                  <span style={{ fontWeight: 550, minWidth: 96 }}>{h.profileName}</span>
                  <span className="dim" style={{ fontSize: 12.5 }}>
                    {outcomeLabel(h)}
                  </span>
                  <span className="grow" />
                  <span className="dim" style={{ fontSize: 12 }}>
                    {h.blockedAttempts} blocked
                  </span>
                  <span className="dim mono" style={{ fontSize: 11.5, minWidth: 88 }}>
                    {startLabel(h.startedAtWallClock, nowWallClock)}
                  </span>
                  <span className="mono" style={{ fontSize: 12, minWidth: 52 }}>
                    {humanDuration(h.focusedMs)}
                  </span>
                  {h.plannedMs > 0 && (
                    <span style={{ width: 54 }}>
                      <Bar
                        fraction={h.focusedMs / h.plannedMs}
                        tone="focus"
                        {...(h.outcome === 'completed' ? {} : { color: 'var(--text-3)' })}
                        label={`${humanDuration(h.focusedMs)} of ${humanDuration(h.plannedMs)}`}
                      />
                    </span>
                  )}
                </div>
              ))}
              {history.length >= HISTORY_LIMIT && (
                <p
                  className="dim"
                  style={{ fontSize: 12, padding: '10px 16px', margin: 0 }}
                >
                  Showing the {HISTORY_LIMIT} most recent sessions in this range. The
                  totals above count all of them.
                </p>
              )}
            </>
          )}
        </Card>
      </div>
    </>
  );
}

/**
 * One bar per day. Seven days or fewer read as weekdays, the way a week always
 * has; a month reads as dates, with only some labelled so they do not collide.
 */
function DayBars({
  totals,
  accentOf,
}: {
  totals: RangeTotals;
  accentOf: ReadonlyMap<string, string>;
}): JSX.Element {
  const days = totals.byDay;
  const peak = Math.max(1, ...days.map((d) => d.focusedMs));
  const asWeek = days.length <= 7;
  const every = asWeek ? 1 : Math.ceil(days.length / 10);
  // Stack the same profile in the same place every day: biggest overall at the bottom.
  const order = new Map(totals.byProfile.map((p, i) => [p.profileName, i]));
  return (
    <div className={`week-bars stacked${asWeek ? '' : ' dense'}`}>
      {days.map((d, i) => {
        const date = new Date(d.dayStartWallClock);
        const label = asWeek
          ? (WEEKDAY_SHORT[date.getDay()] ?? '')
          : String(date.getDate());
        const spoken = asWeek ? label : dayLabel(d.dayStartWallClock);
        const parts = d.byProfile
          .filter((p) => p.focusedMs > 0)
          .sort(
            (a, b) => (order.get(a.profileName) ?? 99) - (order.get(b.profileName) ?? 99),
          );
        const heightPx = Math.round((d.focusedMs / peak) * 132);
        const spokenParts = parts
          .map((p) => `${p.profileName} ${humanDuration(p.focusedMs)}`)
          .join(', ');
        return (
          <div className="week-bar" key={d.dayStartWallClock}>
            <span className="week-bar-value">
              {d.focusedMs === 0 ? '' : humanDuration(d.focusedMs)}
            </span>
            <div
              className="week-bar-track"
              title={`${spoken}: ${humanDuration(d.focusedMs)}`}
            >
              {
                <div
                  className="week-bar-stack"
                  role="img"
                  aria-label={`${spoken}: ${humanDuration(d.focusedMs)}${spokenParts === '' ? '' : ` (${spokenParts})`}`}
                >
                  {parts.map((p) => (
                    <div
                      className="week-bar-seg"
                      key={p.profileName}
                      title={`${p.profileName}: ${humanDuration(p.focusedMs)}`}
                      style={{
                        height: `${String(Math.max(3, Math.round((p.focusedMs / d.focusedMs) * heightPx)))}px`,
                        background:
                          accentOf.get(p.profileName) ?? 'var(--tone-time-vivid)',
                      }}
                    />
                  ))}
                </div>
              }
            </div>
            <span className="week-bar-day">{i % every === 0 ? label : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Time per website or app — Cold Turkey's Top 5 / Top 10 / show all, and its
 * search box. Durations and counts only, the same as the rest of the screen.
 */
function ActivityCard({
  title,
  icon,
  rows,
  searchLabel,
  empty,
}: {
  title: string;
  icon: 'globe' | 'app';
  rows: readonly TargetTotal[];
  searchLabel: string;
  empty: string;
}): JSX.Element {
  const [shown, setShown] = useState<'5' | '10' | 'all'>('5');
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();
  const matching =
    q === '' ? rows : rows.filter((r) => r.target.toLowerCase().includes(q));
  const visible = shown === 'all' ? matching : matching.slice(0, Number(shown));
  const max = matching[0]?.totalMs ?? 0;
  const hidden = matching.length - visible.length;

  return (
    <Card
      title={title}
      icon={icon}
      extra={
        <Segmented
          label={`${title} shown`}
          value={shown}
          onChange={setShown}
          options={[
            { value: '5', label: 'Top 5' },
            { value: '10', label: 'Top 10' },
            { value: 'all', label: 'All' },
          ]}
        />
      }
    >
      {rows.length === 0 ? (
        <Empty>{empty}</Empty>
      ) : (
        <div className="col" style={{ gap: 10 }}>
          <input
            className="field"
            value={query}
            placeholder={searchLabel}
            aria-label={searchLabel}
            onChange={(e) => setQuery(e.target.value)}
          />
          {matching.length === 0 ? (
            <Empty>Nothing matches “{query.trim()}”.</Empty>
          ) : (
            <MetricRows
              metrics={visible.map((r) => ({
                label: r.target,
                value: `${humanDuration(r.totalMs)} · ${String(r.visits)}×`,
                fraction: max === 0 ? 0 : r.totalMs / max,
                tone: 'time' as const,
              }))}
            />
          )}
          {hidden > 0 && (
            <button
              type="button"
              className="btn sm ghost"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => setShown('all')}
            >
              Show {hidden} more
            </button>
          )}
        </div>
      )}
    </Card>
  );
}

/** Export and delete — Cold Turkey's "Export to CSV" and "Delete statistics". */
function YourStatistics({
  hasActivity,
  onExport,
  onDelete,
}: {
  hasActivity: boolean;
  onExport: () => void;
  onDelete: () => Promise<void>;
}): JSX.Element {
  const [confirming, setConfirming] = useState(false);
  const [deleted, setDeleted] = useState(false);

  return (
    <Card title="Your statistics" icon="shield">
      <div className="col" style={{ gap: 10 }}>
        <p className="dim" style={{ margin: 0, fontSize: 12.2, lineHeight: 1.55 }}>
          Stored on this computer only. Cloak never sends your statistics anywhere.
        </p>
        <button
          type="button"
          className="btn sm"
          style={{ alignSelf: 'flex-start' }}
          disabled={!hasActivity}
          onClick={onExport}
        >
          <Icon name="list" size={12} /> Export websites and apps (CSV)
        </button>
        {deleted && !confirming && (
          <Banner tone="focus" icon="check">
            Website and app time deleted. Your session history is kept.
          </Banner>
        )}
        {confirming ? (
          <div className="col" style={{ gap: 8 }}>
            <span style={{ fontSize: 12.5 }}>
              Delete <strong>all</strong> website and app time, for every date? This
              cannot be undone. Your session history is kept.
            </span>
            <div className="row" style={{ gap: 8 }}>
              <button
                type="button"
                className="btn sm danger"
                onClick={() => {
                  void onDelete().then(() => {
                    setConfirming(false);
                    setDeleted(true);
                  });
                }}
              >
                Delete permanently
              </button>
              <button
                type="button"
                className="btn sm"
                onClick={() => setConfirming(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="btn sm ghost"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => {
              setDeleted(false);
              setConfirming(true);
            }}
          >
            <Icon name="x" size={12} /> Delete website and app time…
          </button>
        )}
      </div>
    </Card>
  );
}

/**
 * Past tense, no judgement.
 *
 * The retired `emergency-unlocked` in particular does not appear as itself: the
 * user knows they used that exit, and labelling the row with it turns a list
 * into a record of transgressions. It reads as "ended early" like the other
 * early exits, and the *count* is shown separately above when there is one.
 *
 * A session ended by the 48-hour reset lands here too, as `cancelled`, and so
 * also reads "ended early". That is the right answer for the same reason: a user
 * who waited two days to get out does not need the list to point at it.
 */
function outcomeLabel(h: HistoryEntry): string {
  switch (h.outcome) {
    case 'completed':
      return 'ran to the end';
    case 'failed':
      return 'interrupted by an error';
    default:
      return 'ended early';
  }
}

function startLabel(wallClock: number, nowWallClock: number): string {
  const d = new Date(wallClock);
  const today = new Date(nowWallClock);
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate();
  return sameDay
    ? timeOfDay(wallClock)
    : `${WEEKDAY_SHORT[d.getDay()] ?? ''} ${timeOfDay(wallClock)}`;
}
