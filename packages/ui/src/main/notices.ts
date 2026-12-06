import type { CoreEvent, CoreState, ScheduleRule, SessionRecord } from '@cloak/shared';
import { canAttemptStop, nextFireAt } from '@cloak/shared';
import type { NotificationSettings } from '../shell/app-settings.js';

/**
 * What Cloak tells you, and when — Cold Turkey's notification options, read
 * off the service's own state.
 *
 * Lives in the window's main process, not the service: a notification is
 * presentation, and design rule R8 keeps the service free of it. The cost is
 * the same one Cold Turkey's interface has — with Cloak fully closed nothing is
 * announced — and the Settings screen says so.
 *
 * Every decision here is a pure function of two states or one event, so each
 * notification option is a tested transition rather than a timer guessing.
 */

export interface Notice {
  /** Stable for one occurrence of one fact, so repeats are recognisable. */
  readonly key: string;
  readonly title: string;
  readonly body: string;
  /** A break starting, or an advance warning — the window comes forward when asked to. */
  readonly urgent: boolean;
}

/** `25 minutes`, `1 hour`, `1h 30m`. */
export function minutesText(ms: number): string {
  const total = Math.max(1, Math.round(ms / 60_000));
  if (total < 60) return `${String(total)} minute${total === 1 ? '' : 's'}`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m === 0
    ? `${String(h)} hour${h === 1 ? '' : 's'}`
    : `${String(h)}h ${String(m)}m`;
}

/**
 * Notices for one state change.
 *
 * Break notices only fire between two states of the *same* session: the first
 * state after a session starts, or after reconnecting, must not read as a break
 * having just begun or ended.
 */
export function stateNotices(
  prev: CoreState,
  next: CoreState,
  s: NotificationSettings,
  timeOfDay: (wallClock: number) => string,
): readonly Notice[] {
  const out: Notice[] = [];
  const snap = next.snapshot;

  // A session starting by itself is not read from here: every session the
  // service starts has an `instant` origin, the same as one started by hand, so
  // nothing in a state change can tell them apart. The service says so with an
  // `autostarted` event instead — see `autostartNotice`.

  const sameSession =
    snap !== null &&
    prev.snapshot?.id === snap.id &&
    prev.sessionState === 'locked' &&
    next.sessionState === 'locked';

  if (sameSession) {
    const was = prev.breaks;
    const now = next.breaks;
    const relief = snap.policy.breaks.relief === 'full';
    const breakEnds = timeOfDay(next.nowWallClock + now.remainingMs);

    if (s.breakStartEnd && !was.active && now.active) {
      out.push({
        key: `break-start:${snap.id}:${String(now.startedAtWallClock)}`,
        title: `Break started — ${minutesText(now.plannedMs)}`,
        body: relief
          ? `Your blocks are lifted until ${breakEnds}.`
          : `The countdown is paused until ${breakEnds}.`,
        urgent: true,
      });
    }
    if (s.breakStartEnd && was.active && !now.active) {
      // Cold Turkey's "allowance or reward runs out", said where it happens:
      // the break that spent the last of a finite pool.
      const finite = snap.policy.breaks.spec.kind !== 'pomodoro';
      const spent =
        finite && now.availableMs === 0 ? ' That was the last of your break time.' : '';
      out.push({
        key: `break-end:${snap.id}:${String(was.startedAtWallClock)}`,
        title: 'Break over',
        body: `${relief ? 'Your blocks are back on.' : 'The countdown is running again.'}${spent}`,
        urgent: false,
      });
    }
    if (
      s.breakAvailable &&
      was.blockedReason !== null &&
      now.blockedReason === null &&
      now.enabled &&
      !now.active &&
      now.pendingGate === null &&
      now.availableMs >= 60_000
    ) {
      out.push({
        key: `break-available:${snap.id}:${String(now.breaksTaken)}`,
        title: 'A break is available',
        body: `Up to ${minutesText(now.availableMs)} — start it from Cloak when you are ready.`,
        urgent: false,
      });
    }
    if (
      s.breakEndingWarning &&
      was.active &&
      now.active &&
      was.startedAtWallClock === now.startedAtWallClock
    ) {
      // The smallest threshold crossed by this step: one tick crossing two
      // thresholds should say the nearer one, once.
      const crossed = s.breakEndingWarningMinutes.filter(
        (m) => was.remainingMs > m * 60_000 && now.remainingMs <= m * 60_000,
      );
      const m = crossed.length === 0 ? null : Math.min(...crossed);
      if (m !== null) {
        out.push({
          key: `break-warning:${snap.id}:${String(now.startedAtWallClock)}:${String(m)}`,
          title: `Break ends in ${minutesText(m * 60_000)}`,
          body: relief
            ? `Your blocks come back at ${breakEnds}.`
            : `Back to it at ${breakEnds}.`,
          urgent: true,
        });
      }
    }

    // The stop code opening and closing under a time-range or schedule lock.
    // Read from the frozen lock and the service's own clock, so it agrees with
    // what `stop.submitCode` would answer at the same instant.
    const lock = snap.policy.lock;
    if (s.lockWindow && (lock.kind === 'timeRange' || lock.kind === 'schedule')) {
      const before = canAttemptStop(lock, prev.nowWallClock).allowed;
      const after = canAttemptStop(lock, next.nowWallClock);
      if (before !== after.allowed) {
        out.push(
          after.allowed
            ? {
                key: `lock-open:${snap.id}:${String(next.nowWallClock)}`,
                title: 'Your stop code works now',
                body: `${snap.profileName} can be ended with your stop code until its window closes.`,
                urgent: false,
              }
            : {
                key: `lock-closed:${snap.id}:${String(next.nowWallClock)}`,
                title: 'Your stop code is locked',
                body: after.reason,
                urgent: false,
              },
        );
      }
    }
  }

  // With a session running, finishing the reset ends it — and that is the
  // `session-ended` notice. Saying it twice would read as two things happening.
  if (
    s.resetFinished &&
    prev.reset.kind === 'running' &&
    next.reset.kind === 'complete' &&
    next.sessionState !== 'locked'
  ) {
    out.push({
      key: `reset-finished:${String(next.reset.progress.creditedMs)}`,
      title: 'The 48-hour reset has finished',
      body: 'Open Cloak to finish it.',
      urgent: false,
    });
  }

  return out;
}

/** A session the service started by itself — a schedule, a sign-in, a wake. */
export function autostartNotice(
  event: Extract<CoreEvent, { type: 'autostarted' }>,
  timeOfDay: (wallClock: number) => string,
): Notice {
  const until = `runs until ${timeOfDay(event.endsAtWallClock)}`;
  const key = `autostarted:${event.sessionId}`;
  switch (event.trigger) {
    case 'schedule':
      return {
        key,
        title: 'Scheduled session started',
        body:
          event.label === '' || event.label === event.profileName
            ? `${event.profileName} ${until}.`
            : `${event.label} — ${event.profileName} ${until}.`,
        urgent: false,
      };
    case 'sign-in':
      return {
        key,
        title: 'Session started when you signed in',
        body: `${event.profileName} ${until}.`,
        urgent: false,
      };
    case 'wake':
      return {
        key,
        title: 'Session started when the computer woke',
        body: `${event.profileName} ${until}.`,
        urgent: false,
      };
  }
}

export function sessionEndedNotice(record: SessionRecord): Notice {
  const name = record.snapshot.profileName;
  const key = `session-ended:${record.snapshot.id}`;
  switch (record.outcome) {
    case 'completed':
      return {
        key,
        title: 'Session complete',
        body: `${name} ran its full ${minutesText(record.snapshot.durationMs)}. Everything is unblocked.`,
        urgent: false,
      };
    case 'stopped':
      return {
        key,
        title: 'Session ended',
        body: `${name} was ended with your stop code. Everything is unblocked.`,
        urgent: false,
      };
    case 'cancelled':
      return {
        key,
        title: 'Session ended by the 48-hour reset',
        body: 'Everything is unblocked, and your stop code has been cleared.',
        urgent: false,
      };
    case 'failed':
      return {
        key,
        title: 'Session did not end cleanly',
        body: 'Open Cloak — it says what is still in place and how to clear it.',
        urgent: false,
      };
    case 'emergency-unlocked':
      // Retired in phase 8 and never written again; kept readable for history.
      return { key, title: 'Session ended', body: `${name} has ended.`, urgent: false };
  }
}

/**
 * Advance warnings for scheduled sessions, at `nowWallClock`.
 *
 * Returns a notice for each rule whose next start is within its nearest
 * threshold. Keyed by the rule, the instant it fires and the threshold, so the
 * caller can say each one exactly once: ticking again inside the same window
 * produces the same key, and crossing the next threshold produces a new one.
 *
 * Nothing is warned about while a session is locked — one session runs at a
 * time, so a schedule that comes due then does not start, and "starts in five
 * minutes" would be untrue.
 */
export function scheduleWarnings(input: {
  readonly rules: readonly ScheduleRule[];
  readonly profiles: readonly { readonly id: string; readonly name: string }[];
  readonly nowWallClock: number;
  readonly minutes: readonly number[];
  readonly locked: boolean;
  readonly timeOfDay: (wallClock: number) => string;
}): readonly Notice[] {
  if (input.locked || input.minutes.length === 0) return [];
  const out: Notice[] = [];
  for (const rule of input.rules) {
    const fires = nextFireAt(rule, input.nowWallClock);
    if (fires === null || fires <= input.nowWallClock) continue;
    const lead = fires - input.nowWallClock;
    const met = input.minutes.filter((m) => lead <= m * 60_000);
    if (met.length === 0) continue;
    const threshold = Math.min(...met);
    const name =
      rule.label !== ''
        ? rule.label
        : (input.profiles.find((p) => p.id === rule.profileId)?.name ?? 'A session');
    out.push({
      key: `schedule-warning:${rule.id}@${String(fires)}:${String(threshold)}`,
      title: 'Scheduled session soon',
      body: `${name} starts at ${input.timeOfDay(fires)} — in ${minutesText(lead)}.`,
      urgent: true,
    });
  }
  return out;
}

/** Saying "Cloak closed Discord" once a minute is enough, however often it reopens. */
export const APP_NOTICE_COOLDOWN_MS = 60_000;

export interface NotifierOptions {
  readonly settings: () => NotificationSettings;
  readonly show: (notice: Notice) => void;
  /** Monotonic milliseconds, for the rate limit. Never the wall clock. */
  readonly monotonic: () => number;
  readonly timeOfDay: (wallClock: number) => string;
}

/** Turns the service's events into notices, each said once. */
export class Notifier {
  readonly #options: NotifierOptions;
  #last: CoreState | null = null;
  readonly #said = new Set<string>();
  readonly #appSaidAt = new Map<string, number>();

  constructor(options: NotifierOptions) {
    this.#options = options;
  }

  /** Takes a state without announcing anything — the first one after connecting. */
  prime(state: CoreState | null): void {
    this.#last = state;
  }

  onEvent(event: CoreEvent): void {
    const s = this.#options.settings();
    switch (event.type) {
      case 'state': {
        const prev = this.#last;
        this.#last = event.state;
        if (prev === null) return;
        for (const n of stateNotices(prev, event.state, s, this.#options.timeOfDay)) {
          this.#say(n);
        }
        return;
      }
      case 'blocked': {
        const { attempt } = event;
        if (!s.appBlocked || attempt.kind !== 'application') return;
        const now = this.#options.monotonic();
        const target = attempt.target.toLowerCase();
        const at = this.#appSaidAt.get(target);
        if (at !== undefined && now - at < APP_NOTICE_COOLDOWN_MS) return;
        this.#appSaidAt.set(target, now);
        this.#options.show({
          key: `app-blocked:${target}:${String(now)}`,
          title: 'App closed',
          body: `Cloak closed ${attempt.target} — it is not allowed during this session.`,
          urgent: false,
        });
        return;
      }
      case 'session-ended':
        if (s.sessionEnded) this.#say(sessionEndedNotice(event.record));
        return;
      case 'autostarted':
        if (s.scheduledStart) this.#say(autostartNotice(event, this.#options.timeOfDay));
        return;
      case 'protection':
      case 'clock-anomaly':
        return;
    }
  }

  /**
   * Called on a timer, because idle states arrive too rarely to time warnings
   * by. Given the service's own reading of the time and whether a session is
   * holding the machine, fetched fresh for the tick.
   */
  onScheduleTick(input: {
    readonly rules: readonly ScheduleRule[];
    readonly profiles: readonly { readonly id: string; readonly name: string }[];
    readonly nowWallClock: number;
    readonly enforcing: boolean;
  }): void {
    const s = this.#options.settings();
    if (!s.scheduleWarning) return;
    for (const n of scheduleWarnings({
      rules: input.rules,
      profiles: input.profiles,
      nowWallClock: input.nowWallClock,
      minutes: s.scheduleWarningMinutes,
      locked: input.enforcing,
      timeOfDay: this.#options.timeOfDay,
    })) {
      this.#say(n);
    }
  }

  #say(notice: Notice): void {
    if (this.#said.has(notice.key)) return;
    // Bounded: a week of schedule warnings is a few hundred keys at most, and
    // forgetting old ones only matters for facts that cannot recur anyway.
    if (this.#said.size > 2_000) this.#said.clear();
    this.#said.add(notice.key);
    this.#options.show(notice);
  }
}
