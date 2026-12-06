import { randomUUID } from 'node:crypto';
import {
  CloakError,
  NO_BREAKS,
  canAttemptStop,
  type ActivityEntry,
  type BlockedAttempt,
  type BreakStatus,
  type CoreEvent,
  type CoreState,
  type Policy,
  type ProtectionHealth,
  type ResetStatus,
  type SessionOrigin,
  type SessionSnapshot,
  type StopCodeKind,
  type StopCodeStatus,
  type WritableSessionOutcome,
} from '@cloak/shared';
import { IPC_PROTOCOL_VERSION } from '@cloak/shared';
import type { ActivityStore } from '../store/activity-store.js';
import { SessionMachine } from '../session/session-machine.js';
import { assertPolicyValid } from '../policy/validate.js';
import { breakPolicyOf } from '../policy/defaults.js';
import { freezePolicy, isPolicyUnmodified } from '../policy/freeze.js';
import { StopCodeGuard, type StoredStopCode } from '../emergency/stop-code.js';
import { BreakTimer } from '../session/break-timer.js';
import {
  ElapsedTracker,
  progressFor,
  systemMonotonicClock,
  systemUptimeSource,
  type MonotonicClock,
  type UptimeSource,
} from '../clock/monotonic-clock.js';
import { systemWallClock, type WallClock } from '../clock/wall-clock.js';
import {
  SCHEMA_VERSION,
  type SessionStore,
  creditedBreakMs,
  decideRecovery,
  type PersistedState,
} from '../store/session-store.js';
import {
  planFor,
  reliefPlanFor,
  type Enforcer,
  type EnforcementPlan,
} from './enforcer.js';
import {
  NO_FILTER_NEEDED,
  NO_WEBSITE_FILTER_NEEDED,
  describeFilter,
  filterStatus,
  websiteFilterStatus,
  type FilterStatus,
  type WebsiteFilterStatus,
} from './youtube-guard.js';
import {
  SUPPORTED_BROWSER_EXECUTABLES,
  UNSUPPORTED_BROWSER_EXECUTABLES,
} from '../enforce/blocklist.js';

/**
 * The service's brain.
 *
 * It owns the session: what state it is in, how much of it has been used, what is
 * being enforced, and how it ends. The RPC layer above is a thin shell that calls
 * into here; the enforcers below just do as they are told.
 *
 * Two behaviours matter more than the rest:
 *
 *  - **Enforcement is applied before a session is called locked.** If `apply`
 *    fails, the session goes to `failed` and everything already applied is undone,
 *    rather than reporting a lock that isn't there.
 *
 *  - **Uncertainty keeps restrictions on.** A failed health check, a tampered
 *    state file, an unreadable store — none of them release the machine. They mark
 *    protection degraded, keep enforcing, and retry. Design rule R4, with R1 as
 *    its counterweight: the stop code and the 48-hour reset keep working through
 *    all of it, and neither goes through any of the code that just failed.
 */

/**
 * What a correct stop code actually did.
 *
 * `armed` exists only for a `delay` lock, and means only "the countdown is
 * now running" — the session is still `locked` and still enforcing. A caller
 * that treated `armed` as `ended` would be telling the user their machine is
 * free while it plainly is not.
 */
export type StopCodeResult =
  { readonly kind: 'ended' } | { readonly kind: 'armed'; readonly remainingMs: number };

export interface SessionEngineOptions {
  readonly store: SessionStore;
  readonly enforcer: Enforcer;
  readonly wallClock?: WallClock | undefined;
  readonly monotonic?: MonotonicClock | undefined;
  readonly uptime?: UptimeSource | undefined;
  /**
   * Where the 48-hour reset has got to, for the read model.
   *
   * A getter rather than the `MasterReset` itself, and deliberately the *only*
   * connection between the two. The engine reads the countdown for display and
   * can do nothing else with it — it cannot start one, cancel one, or make one
   * slower, because it has no handle to. That asymmetry is design rule R9 in the
   * type system: a session cannot interfere with the way out of it.
   *
   * Absent means "no countdown", which is what a test or an engine built before
   * the service wires one up should see.
   */
  readonly resetStatus?: (() => ResetStatus) | undefined;
  /** The stop code as it was on disk at startup. */
  readonly stopCode?: StoredStopCode | null | undefined;
  /**
   * Where a changed stop code goes.
   *
   * A callback rather than a store, so the engine stays ignorant of files. The
   * service passes one backed by `SettingsStore`; tests pass a closure.
   */
  readonly onStopCodeChanged?: ((stored: StoredStopCode | null) => void) | undefined;
  /**
   * When the YouTube filter was last heard from, on the monotonic clock.
   *
   * A function rather than a value because the bridge owns it and it changes
   * between calls. Absent means no bridge — which reads as "the filter is not
   * running", and therefore fails closed on any profile that asked for it.
   */
  readonly filterLastSeen?: (() => number | null) | undefined;
  /**
   * Is a process from `UNSUPPORTED_BROWSER_EXECUTABLES` currently running?
   * (Parity plan phase 11b.) Absent reads as "no", the same direction a
   * missing `filterLastSeen` would be dangerous in were it not for this being
   * additional evidence *for* a block rather than the only evidence against
   * one — see `websiteFilterStatus`'s own reasoning about why each trigger is
   * independent.
   */
  readonly unsupportedBrowserRunning?: (() => boolean) | undefined;
  /**
   * `chrome.extension.isAllowedIncognitoAccess()`, as last reported over the
   * bridge. Absent or null both read as "not confirmed", which
   * `websiteFilterStatus` treats the same as an explicit refusal — R4.
   */
  readonly incognitoAllowed?: (() => boolean | null) | undefined;
  /**
   * Where per-site/per-app time goes (parity plan phase 13). Absent means no
   * statistics are being kept — a test, or a build with nothing wired up —
   * which `recordActivity` treats as "nothing to append to", not an error.
   * Reading, searching, exporting and clearing activity are not session
   * concerns and go straight from `daemon.ts` to the store, the same way
   * `history.list`/`stats.weekly` already read `SessionStore` directly rather
   * than through this class.
   */
  readonly activityStore?: ActivityStore | undefined;
  readonly onEvent?: ((event: CoreEvent) => void) | undefined;
  readonly onLog?: ((level: 'info' | 'warn', message: string) => void) | undefined;
}

/** What the read model says when nothing has told the engine otherwise. */
const NO_RESET: ResetStatus = Object.freeze({
  kind: 'not-started' as const,
  reason: 'no reset countdown is running',
});

export class SessionEngine {
  #machine = new SessionMachine();
  readonly #store: SessionStore;
  readonly #activity: ActivityStore | undefined;
  readonly #enforcer: Enforcer;
  readonly #wall: WallClock;
  readonly #monotonic: MonotonicClock;
  readonly #uptime: UptimeSource;
  readonly #onEvent: (event: CoreEvent) => void;
  readonly #onLog: (level: 'info' | 'warn', message: string) => void;

  #tracker: ElapsedTracker | null = null;
  #plan: EnforcementPlan | null = null;
  /**
   * The plan actually on the machine right now, when it differs from `#plan`
   * — set only while a `'full'`-relief break is running (parity plan phase
   * 12). Never persisted and never reconstructed on restore: a crash mid-break
   * comes back enforcing `#plan`, the real plan, on purpose — see
   * `reliefPlanFor` and `#restoreFrom`. `#plan` itself keeps tracking the
   * YouTube/website filter's latest status throughout a relieved break, via
   * the same `checkHealth` logic as always; it is only the *applying* of that
   * update that waits for the break to end.
   */
  #reliefPlan: EnforcementPlan | null = null;
  #breaks: BreakTimer | null = null;
  /**
   * A `delay` lock's armed countdown, as time remaining rather than an armed-at
   * timestamp — see `PersistedState.pendingStop` for why. `#pendingStopTick`
   * is the monotonic reading `tick()` last measured a delta from; it is not
   * persisted and is reset fresh on every restore, since there is nothing
   * meaningful to reconcile it against across a restart.
   */
  #pendingStop: { remainingMs: number } | null = null;
  #pendingStopTick: number | null = null;
  readonly #stopCode: StopCodeGuard;
  readonly #onStopCodeChanged: (stored: StoredStopCode | null) => void;
  readonly #filterLastSeen: () => number | null;
  readonly #unsupportedBrowserRunning: () => boolean;
  readonly #incognitoAllowed: () => boolean | null;
  readonly #resetStatus: () => ResetStatus;
  #protectionDetail: string | null = null;
  #blocked: BlockedAttempt[] = [];
  #startedAtMonotonic = 0;
  #ticksSincePersist = 0;

  constructor(options: SessionEngineOptions) {
    this.#store = options.store;
    this.#activity = options.activityStore;
    this.#enforcer = options.enforcer;
    this.#wall = options.wallClock ?? systemWallClock;
    this.#monotonic = options.monotonic ?? systemMonotonicClock;
    this.#uptime = options.uptime ?? systemUptimeSource;
    this.#resetStatus = options.resetStatus ?? ((): ResetStatus => NO_RESET);
    this.#onEvent = options.onEvent ?? ((): void => undefined);
    this.#onLog = options.onLog ?? ((): void => undefined);
    this.#stopCode = new StopCodeGuard({
      clock: this.#monotonic,
      stored: options.stopCode ?? null,
    });
    this.#onStopCodeChanged = options.onStopCodeChanged ?? ((): void => undefined);
    this.#filterLastSeen = options.filterLastSeen ?? ((): number | null => null);
    this.#unsupportedBrowserRunning =
      options.unsupportedBrowserRunning ?? ((): boolean => false);
    this.#incognitoAllowed = options.incognitoAllowed ?? ((): boolean | null => null);
    this.#startedAtMonotonic = this.#monotonic.nowMs();
  }

  get locked(): boolean {
    return this.#machine.state === 'locked';
  }

  get machineState(): string {
    return this.#machine.state;
  }

  get snapshot(): SessionSnapshot | null {
    return this.#machine.snapshot;
  }

  // ── startup ──────────────────────────────────────────────────────────────

  /**
   * Decides what to do with whatever the last run left behind.
   *
   * This is where "rebooting is not an escape hatch" actually happens: a session
   * that was running comes back locked, with its enforcement re-applied.
   */
  async initialise(): Promise<void> {
    const outcome = this.#store.load();
    const elapsed = this.#estimateElapsed(outcome.kind === 'ok' ? outcome.state : null);
    const decision = decideRecovery(outcome, elapsed);
    this.#onLog('info', `recovery: ${decision.action} — ${decision.reason}`);

    switch (decision.action) {
      case 'start-idle':
        return;

      case 'resume-locked': {
        const { state } = decision;
        if (state.snapshot === null) return;
        this.#restoreFrom(state);
        await this.#armEnforcement(state.snapshot, 'resume');
        return;
      }

      case 'restore-and-idle': {
        const { state } = decision;
        this.#restoreFrom(state);
        // The machine comes back in whatever state it was persisted in — usually
        // `locked`. It has to travel through `completing` before it can reach
        // `idle`; calling #finish straight from `locked` restored the machine but
        // left the session reporting itself locked for ever.
        if (this.#machine.can('EXPIRE')) this.#machine.dispatch('EXPIRE');
        await this.#finish('completed');
        return;
      }

      case 'enter-failed':
        // Fail closed. Whatever the last run applied is still on the machine and
        // there is no readable state describing it, so the session goes into
        // `failed` — an enforcing state — rather than `idle`.
        //
        // Reporting `idle` here was a way to get permanently stuck: the interface
        // showed no session, every exit refused with "there is no session to
        // stop", and nothing had undone the previous session's hosts entries or
        // firewall rules. Restricted, with no way out. `failed` is honest about
        // it, and it is a state with two edges out — `RETRY_RESTORE`, which
        // `session.recover` calls, and `MASTER_RESET`. Design rules R1 and R4.
        this.#machine = SessionMachine.restore('failed', null, 'unknown');
        this.#protectionDetail = decision.reason;
        this.#emitProtection();
        return;
    }
  }

  /**
   * Adopts the persisted state wholesale.
   *
   * Replacing the machine beats replaying transitions into a fresh one: the
   * persisted state is already known-good, and a replay would have to invent an
   * event sequence that reaches it — inventing one that reaches `failed` was
   * exactly where the first attempt went wrong.
   */
  #restoreFrom(state: PersistedState): void {
    this.#machine = SessionMachine.restore(state.sessionState, state.snapshot, 'unknown');
    this.#pendingStop = state.pendingStop;
    // Fresh baseline, not carried over: see the field comment on why an old
    // process's monotonic reading has nothing to do with this one's.
    this.#pendingStopTick = state.pendingStop === null ? null : this.#monotonic.nowMs();
    this.#tracker =
      state.anchor === null
        ? new ElapsedTracker(this.#monotonic, this.#wall, this.#uptime)
        : ElapsedTracker.resume(state.anchor, this.#monotonic, this.#wall, this.#uptime);
    if (state.snapshot !== null) {
      this.#plan = planFor(
        state.snapshot.policy,
        state.snapshot.id,
        // A session resumed with no filter yet heard from starts blocked and
        // relaxes once the extension checks in, rather than the other way round.
        this.youtubeFilter(state.snapshot.policy).blockOutright,
      );
      this.#breaks = new BreakTimer({
        policy: breakPolicyOf(state.snapshot.policy),
        monotonic: this.#monotonic,
        wall: this.#wall,
        state: state.breaks ?? undefined,
      });
    }
  }

  /**
   * How much of the session was *worked*, as of the last write.
   *
   * Break credit comes off here as well as everywhere else, and this one matters
   * most: the number goes straight to `decideRecovery`, which compares it against
   * the session's duration to decide whether the session finished while the
   * service was down. Using raw elapsed would quietly cancel the last N minutes
   * of any session that took a break — the one place where forgetting to subtract
   * would end a session early rather than late.
   */
  #estimateElapsed(state: PersistedState | null): number {
    if (state?.anchor == null) return 0;
    const t = ElapsedTracker.resume(
      state.anchor,
      this.#monotonic,
      this.#wall,
      this.#uptime,
    );
    return Math.max(0, t.elapsedMs - creditedBreakMs(state));
  }

  // ── starting a session ───────────────────────────────────────────────────

  async start(request: {
    profileId: string | null;
    profileName?: string;
    policy: Policy;
    origin: SessionOrigin;
  }): Promise<{ sessionId: string }> {
    if (this.locked) {
      throw new CloakError('E_SESSION_FROZEN', 'A session is already running.');
    }

    /*
     * No session without a quick way out of it.
     *
     * The stop code is the ordinary door: type it and the session ends. The
     * 48-hour reset is the other one, and it is deliberately slow, because it is
     * for the case where the code is gone — not for the case where you changed
     * your mind. Starting a session with only that door available would make a
     * two-day wait the fastest exit, which is not the product design rule R1
     * describes: there is always a way out, and it should not always be the
     * punishing one.
     *
     * Checked here rather than in the interface because the interface is not the
     * only caller. A scheduled block starts through this same method with nobody
     * at the keyboard, and that is exactly the case where being unable to stop
     * normally would be discovered at the worst moment.
     */
    if (!this.#stopCode.status().configured) {
      throw new CloakError(
        'E_STOP_CODE_REQUIRED',
        'Set a stop code or PIN in Settings before starting a session. ' +
          'It is how you end a session normally — without it the only way out is ' +
          'the 48-hour reset, which is deliberately slow.',
      );
    }

    assertPolicyValid(request.policy);

    const { policy, policyHash } = freezePolicy(request.policy);
    const startedAt = this.#wall.now();
    const durationMs = durationOf(request.origin, startedAt);
    if (durationMs <= 0) {
      throw new CloakError('E_BAD_DURATION', 'A session must last longer than a moment.');
    }

    const snapshot: SessionSnapshot = Object.freeze({
      id: randomUUID(),
      profileId: request.profileId,
      profileName: request.profileName ?? 'Custom',
      origin: request.origin,
      createdAtWallClock: startedAt,
      startedAtWallClock: startedAt,
      plannedEndWallClock: startedAt + durationMs,
      durationMs,
      policy,
      policyHash,
      frozen: true as const,
    });

    if (this.#machine.state === 'idle') this.#machine.dispatch('CONFIGURE');
    this.#machine.attachSnapshot(snapshot);
    this.#machine.dispatch('COMMIT');

    this.#tracker = new ElapsedTracker(this.#monotonic, this.#wall, this.#uptime);
    this.#breaks = new BreakTimer({
      policy: breakPolicyOf(policy),
      monotonic: this.#monotonic,
      wall: this.#wall,
    });
    this.#blocked = [];

    await this.#armEnforcement(snapshot, 'start');
    if (this.#machine.state === 'failed') {
      throw new CloakError(
        'E_ENFORCEMENT_FAILED',
        'Cloak could not put the restrictions in place, so the session was not started.',
      );
    }

    this.#store.appendJournal({
      at: startedAt,
      event: 'session-start',
      sessionId: snapshot.id,
      detail: JSON.stringify({ profile: snapshot.profileName, durationMs }),
    });
    this.#persist();
    this.#emitState();
    return { sessionId: snapshot.id };
  }

  /**
   * Applies enforcement, then declares the session locked — never the other way
   * round. A session that says it is locked while nothing is enforced is the
   * worst failure this service can have.
   */
  async #armEnforcement(
    snapshot: SessionSnapshot,
    reason: 'start' | 'resume',
  ): Promise<void> {
    this.#plan = planFor(
      snapshot.policy,
      snapshot.id,
      this.youtubeFilter().blockOutright,
    );
    try {
      await this.#enforcer.apply(this.#plan);
      if (this.#machine.state === 'committed') this.#machine.dispatch('ARM');
      this.#machine.setProtection('healthy');
      this.#protectionDetail = null;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'enforcement failed';
      this.#onLog('warn', `could not apply enforcement on ${reason}: ${message}`);
      try {
        await this.#enforcer.restore();
      } catch {
        /* restore is best effort here; the state below records the problem */
      }
      if (this.#machine.state === 'committed') this.#machine.dispatch('ARM_FAILED');
      this.#protectionDetail = message;
      this.#machine.setProtection('unknown');
      this.#persist();
      this.#emitProtection();
    }
  }

  // ── the tick ─────────────────────────────────────────────────────────────

  /**
   * Advances elapsed time and ends the session when it is due. Call every second.
   *
   * The anchor is written every thirty ticks rather than every one: a crash then
   * costs at most thirty seconds of credited time, while writing on each tick
   * would mean an fsync a second for hours.
   */
  async tick(): Promise<void> {
    if (this.#tracker === null || !this.#machine.enforcing) return;
    if (++this.#ticksSincePersist >= 30) {
      this.#ticksSincePersist = 0;
      this.#persist();
    }
    const before = this.#tracker.anomalyCount;
    this.#tracker.tick();

    if (this.#tracker.anomalyCount > before) {
      const anomaly = this.#tracker.anomalies.at(-1);
      this.#onEvent({
        type: 'clock-anomaly',
        detail: anomaly?.kind ?? 'the system clock moved unexpectedly',
      });
      this.#onLog('warn', `clock anomaly: ${anomaly?.kind ?? 'unknown'}`);
    }

    // Ends the break when its time is up. Before the expiry check below, so the
    // tick that finishes a break is also the tick that resumes the countdown.
    if (this.#breaks?.tick(this.#tracker.elapsedMs) === true) {
      this.#store.appendJournal({
        at: this.#wall.now(),
        event: 'break-end',
        sessionId: this.#machine.snapshot?.id ?? null,
        detail: 'ran its full length',
      });
      await this.#endRelief();
      this.#persist();
    }

    // Starts a break whose `delay` gate has finished waiting — `randomText`
    // gates never reach here, since nothing about them resolves with time
    // alone; see `confirmBreakGate`.
    if (this.#breaks?.promotePendingIfDue(this.#tracker.elapsedMs) === true) {
      this.#store.appendJournal({
        at: this.#wall.now(),
        event: 'break-start',
        sessionId: this.#machine.snapshot?.id ?? null,
        detail: JSON.stringify({
          plannedMs: this.breakStatus().plannedMs,
          gate: 'delay',
        }),
      });
      await this.#beginRelief();
      this.#persist();
    }

    const snapshot = this.#machine.snapshot;

    // A `delay` lock's countdown counts down here, by the monotonic delta
    // since the last tick — the same "live credit is a delta, not a stored
    // instant" rule `MasterReset` uses, and for the same reason: `hrtime`
    // does not survive a service restart, so nothing here ever compares a
    // timestamp across one. Checked before the natural-expiry check below so
    // a delay that reaches zero in the same tick the session would also have
    // expired still reads as `stopped`, the outcome that is actually true:
    // the user asked to leave and the wait was the mechanism.
    if (this.#pendingStop !== null && snapshot?.policy.lock.kind === 'delay') {
      const now = this.#monotonic.nowMs();
      const delta = now - (this.#pendingStopTick ?? now);
      this.#pendingStopTick = now;
      this.#pendingStop = {
        remainingMs: Math.max(0, this.#pendingStop.remainingMs - delta),
      };
      if (this.#pendingStop.remainingMs <= 0) {
        this.#pendingStop = null;
        this.#pendingStopTick = null;
        if (this.#machine.can('STOP_CODE')) {
          this.#machine.dispatch('STOP_CODE');
          await this.#finish('stopped');
        }
        return;
      }
    }

    if (snapshot !== null && this.#workedMs >= snapshot.durationMs) {
      await this.expire();
      return;
    }
    this.#emitState();
  }

  /**
   * Confirms the machine still matches the plan. Call every ten seconds.
   *
   * A failure never releases anything: it marks protection degraded and re-applies.
   */
  async checkHealth(): Promise<ProtectionHealth> {
    if (!this.#machine.enforcing || this.#plan === null) return 'healthy';

    // Defence in depth: the policy carries its own hash, so a snapshot swapped
    // in memory is caught even before the machine is inspected.
    const snapshot = this.#machine.snapshot;
    if (snapshot !== null && !isPolicyUnmodified(snapshot.policy, snapshot.policyHash)) {
      this.#machine.setProtection('unknown');
      this.#protectionDetail = 'The session policy no longer matches its signature.';
      this.#emitProtection();
      return 'unknown';
    }

    // Re-plan before verifying. The filter's state is the one input to a plan
    // that changes during a session, so a health check that verified the old plan
    // would keep reporting healthy while YouTube sat unfiltered — the check would
    // be confirming the wrong thing rather than noticing.
    const wanted = this.youtubeFilter().blockOutright;
    const wantedWebsites = this.websiteFilter().blockOutright;
    if (
      snapshot !== null &&
      (wanted !== this.#plan.blockYouTubeOutright ||
        wantedWebsites !== this.#plan.blockWebsitesOutright)
    ) {
      if (wanted !== this.#plan.blockYouTubeOutright) {
        this.#onLog(
          'info',
          wanted
            ? 'the YouTube filter stopped responding — blocking YouTube outright'
            : 'the YouTube filter is back — YouTube returns to filtered',
        );
      }
      if (wantedWebsites !== this.#plan.blockWebsitesOutright) {
        this.#onLog(
          'info',
          wantedWebsites
            ? `the website filter is absent (${this.websiteFilter().reason ?? 'unknown'}) — sinking what the hosts layer can`
            : 'the website filter is back — the hosts-layer backstop stands down',
        );
      }
      this.#plan = planFor(snapshot.policy, snapshot.id, wanted, wantedWebsites);
      // While a relieving break is running, the machine is deliberately not
      // enforcing `#plan` right now — it is enforcing `#reliefPlan`, built
      // from whatever `#plan` was when the break started. Re-applying here
      // would silently end the break's relief without the break itself
      // ending. `#plan` still tracks the filter's latest status either way;
      // `#endRelief` re-applies it, filter change and all, once the break
      // actually ends — the update is deferred, never lost.
      if (this.#reliefPlan === null) {
        try {
          await this.#enforcer.apply(this.#plan);
        } catch (err) {
          this.#onLog(
            'warn',
            `could not re-apply after a filter change: ${err instanceof Error ? err.message : ''}`,
          );
        }
      }
      this.#emitState();
    }

    // What is actually on the machine — `#plan` unless a relieving break has
    // temporarily substituted `#reliefPlan` for it.
    const activePlan = this.#reliefPlan ?? this.#plan;
    const health = await this.#enforcer.verify(activePlan);
    if (health.healthy) {
      if (this.#machine.protection !== 'healthy') {
        this.#machine.setProtection('healthy');
        this.#protectionDetail = null;
        this.#emitProtection();
      }
      return 'healthy';
    }

    this.#machine.setProtection('degraded');
    this.#protectionDetail = health.detail;
    this.#onLog('warn', `protection degraded: ${health.detail ?? 'unknown'}`);
    this.#emitProtection();

    // Try to put it back. Still degraded if this fails — never released.
    try {
      await this.#enforcer.apply(activePlan);
      const recheck = await this.#enforcer.verify(activePlan);
      if (recheck.healthy) {
        this.#machine.setProtection('healthy');
        this.#protectionDetail = null;
        this.#emitProtection();
        return 'healthy';
      }
    } catch (err) {
      this.#onLog(
        'warn',
        `re-apply failed: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
    return 'degraded';
  }

  // ── ending ───────────────────────────────────────────────────────────────

  /** The session reached its end. */
  async expire(): Promise<void> {
    if (!this.#machine.can('EXPIRE')) return;
    this.#machine.dispatch('EXPIRE');
    await this.#finish('completed');
  }

  /**
   * The 48-hour reset finished. End the session.
   *
   * Says nothing about whether the wait was really over — `MasterReset` owns that
   * question and the daemon asks it before calling here. What this method is for
   * is the other half: turning a finished countdown into an ended session,
   * through the same `#finish` every other exit uses, so a reset undoes
   * restrictions and writes history by exactly the code paths that are exercised
   * every day rather than by a special one that only runs when someone is already
   * having a bad week.
   *
   * Returns whether there was a session to end. `false` is not a failure: a
   * countdown started, deliberately, with nothing running is a user who wants the
   * stop code cleared, and the caller still has that work to do.
   */
  async endForMasterReset(): Promise<boolean> {
    if (!this.#machine.can('MASTER_RESET')) return false;
    this.#machine.dispatch('MASTER_RESET');
    await this.#finish('cancelled');
    return true;
  }

  /**
   * The single write path into history.
   *
   * Typed to `WritableSessionOutcome` since phase 8.4, which is narrower than the
   * `SessionOutcome` history can contain. The difference is `emergency-unlocked`,
   * and the narrowing is what proves no new record can carry it: the compiler
   * rejects the call rather than a reviewer noticing. Reading old records that do
   * carry it keeps working — see `shared/types/session.ts`.
   */
  async #finish(outcome: WritableSessionOutcome): Promise<void> {
    const snapshot = this.#machine.snapshot;
    // Break time is not focused time. The history says how long you actually
    // worked, which is the only number on the statistics screen worth trusting.
    const focusedMs = this.#workedMs;
    const anomalies = this.#tracker?.anomalyCount ?? 0;
    // A session that is ending has nothing left to be pending about, whichever
    // of the three edges into `completing` got it here.
    this.#pendingStop = null;
    this.#pendingStopTick = null;

    try {
      await this.#enforcer.restore();
      if (snapshot !== null) {
        this.#store.appendHistory({
          snapshot,
          outcome,
          endedAtWallClock: this.#wall.now(),
          actualFocusedMs: focusedMs,
          blockedAttempts: this.#blocked.length,
          clockAnomalies: anomalies,
        });
        this.#onEvent({
          type: 'session-ended',
          record: {
            snapshot,
            outcome,
            endedAtWallClock: this.#wall.now(),
            actualFocusedMs: focusedMs,
            blockedAttempts: this.#blocked.length,
            clockAnomalies: anomalies,
          },
        });
      }
      if (this.#machine.can('RESTORED')) this.#machine.dispatch('RESTORED');
      this.#plan = null;
      this.#reliefPlan = null;
      this.#tracker = null;
      this.#breaks = null;
      this.#protectionDetail = null;
    } catch (err) {
      // Restoration failed. Stay in `failed` — the machine is in an unknown
      // state and pretending otherwise would be worse than saying so.
      const message = err instanceof Error ? err.message : 'restore failed';
      this.#onLog('warn', `restore failed: ${message}`);
      if (this.#machine.can('RESTORE_FAILED')) this.#machine.dispatch('RESTORE_FAILED');
      this.#protectionDetail = message;
      this.#machine.setProtection('unknown');
      this.#emitProtection();
    }
    this.#persist();
    this.#emitState();
  }

  /** Retries a restore that failed, from the `failed` state. */
  async retryRestore(): Promise<void> {
    if (!this.#machine.can('RETRY_RESTORE')) return;
    this.#machine.dispatch('RETRY_RESTORE');
    await this.#finish('failed');
  }

  // ── incoming signals ─────────────────────────────────────────────────────

  recordBlocked(attempt: BlockedAttempt): void {
    this.#blocked.push(attempt);
    if (this.#blocked.length > 500) this.#blocked.shift();
    this.#onEvent({ type: 'blocked', attempt });
  }

  recentBlocked(limit = 50): readonly BlockedAttempt[] {
    return this.#blocked.slice(-limit).reverse();
  }

  /**
   * Records one completed site visit or app-focus dwell (parity plan phase
   * 13) — the extension's `POST /visit` and the foreground-app poller both
   * end up here, tagged `kind: 'site'`/`kind: 'app'` respectively.
   *
   * Dropped, with a log line, when no session is locked: Cloak keeps no
   * activity outside a session (the same scoping enforcement, breaks and the
   * sweeper already have), so a report that arrives before one starts or
   * after one ends has nowhere honest to be filed — inventing a session id
   * for it would misattribute time to a session it was never part of.
   */
  recordActivity(report: Omit<ActivityEntry, 'sessionId'>): void {
    const sessionId = this.#machine.snapshot?.id;
    if (sessionId === undefined || !this.#machine.enforcing) {
      this.#onLog('info', 'dropped an activity report — no session is locked');
      return;
    }
    this.#activity?.append({ ...report, sessionId });
  }

  // ── breaks ───────────────────────────────────────────────────────────────

  /**
   * Session time that was actually worked — elapsed, with break credit removed.
   *
   * Every question about how far through a session we are goes through here:
   * expiry, the countdown, the focused-time record. There is one subtraction and
   * it is in one place, because two copies of it would eventually disagree and
   * the disagreement would show up as a session that ended at the wrong moment.
   */
  get #workedMs(): number {
    const raw = this.#tracker?.elapsedMs ?? 0;
    return Math.max(0, raw - (this.#breaks?.creditedMs ?? 0));
  }

  /**
   * Requests a break. Refused with `E_BREAK_REFUSED` if none has been earned.
   *
   * With a `'none'` start gate (every break before phase 12b) this starts the
   * break immediately, as it always has. With `delay` or `randomText`, it
   * arms the gate instead — `status().pendingGate` is what the caller polls
   * or shows, and `promotePendingIfDue` (via `tick`) or `confirmBreakGate`
   * is what actually starts it. Relief is applied at that later point, never
   * here, so a gate that is never cleared never opens anything.
   */
  async startBreak(durationMs: number): Promise<BreakStatus> {
    const breaks = this.#requireBreaks();
    const elapsed = this.#tracker?.elapsedMs ?? 0;
    const gate = breaks.start(durationMs, elapsed);
    const status = breaks.status(elapsed);
    if (gate === null) {
      this.#store.appendJournal({
        at: this.#wall.now(),
        event: 'break-start',
        sessionId: this.#machine.snapshot?.id ?? null,
        detail: JSON.stringify({ plannedMs: status.plannedMs }),
      });
      await this.#beginRelief();
    } else {
      this.#store.appendJournal({
        at: this.#wall.now(),
        event: 'break-gate-armed',
        sessionId: this.#machine.snapshot?.id ?? null,
        detail: JSON.stringify({ gate: gate.kind }),
      });
    }
    this.#persist();
    this.#emitState();
    return status;
  }

  /**
   * Clears a pending `randomText` gate and starts the break it was guarding.
   * Refused with `E_NO_PENDING_BREAK`/`E_BREAK_GATE_WRONG_TEXT` — see
   * `BreakTimer.confirmGate`.
   */
  async confirmBreakGate(text: string | undefined): Promise<BreakStatus> {
    const breaks = this.#requireBreaks();
    const elapsed = this.#tracker?.elapsedMs ?? 0;
    breaks.confirmGate(text, elapsed);
    const status = breaks.status(elapsed);
    this.#store.appendJournal({
      at: this.#wall.now(),
      event: 'break-start',
      sessionId: this.#machine.snapshot?.id ?? null,
      detail: JSON.stringify({ plannedMs: status.plannedMs }),
    });
    await this.#beginRelief();
    this.#persist();
    this.#emitState();
    return status;
  }

  /**
   * Ends a running break early, or cancels a pending gate. Harmless when
   * neither is happening.
   */
  async endBreak(): Promise<BreakStatus> {
    const breaks = this.#requireBreaks();
    const elapsed = this.#tracker?.elapsedMs ?? 0;
    if (breaks.active) {
      breaks.end(elapsed);
      this.#store.appendJournal({
        at: this.#wall.now(),
        event: 'break-end',
        sessionId: this.#machine.snapshot?.id ?? null,
        detail: 'ended early',
      });
      await this.#endRelief();
      this.#persist();
      this.#emitState();
    } else if (breaks.pending) {
      breaks.end(elapsed);
      this.#store.appendJournal({
        at: this.#wall.now(),
        event: 'break-gate-cancelled',
        sessionId: this.#machine.snapshot?.id ?? null,
        detail: 'cancelled before the gate cleared',
      });
      this.#persist();
      this.#emitState();
    }
    return breaks.status(elapsed);
  }

  /**
   * Re-applies enforcement with relief, if the frozen policy asked for it.
   *
   * Called after `breaks.start()`, so a break is already running by the time
   * this decides anything — nothing here decides *whether* a break may
   * start, only what enforcement does once one already has.
   */
  async #beginRelief(): Promise<void> {
    if (this.#plan === null) return;
    if (this.#machine.snapshot?.policy.breaks.relief !== 'full') return;
    const relief = reliefPlanFor(this.#plan);
    try {
      await this.#enforcer.apply(relief);
      this.#reliefPlan = relief;
    } catch (err) {
      // Fail closed (R4): leave `#plan`, the real plan, as what is believed
      // applied, and try to put it back explicitly in case the enforcer's own
      // rollback did not reach every adapter. The break itself still runs —
      // it can still buy back time — enforcement simply did not relieve for
      // it, and the next health check's verify still targets the real plan
      // because `#reliefPlan` was never set.
      this.#onLog(
        'warn',
        `could not relieve enforcement for the break: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      try {
        await this.#enforcer.apply(this.#plan);
      } catch {
        /* best effort; the next health check records the truth */
      }
      this.#machine.setProtection('degraded');
      this.#protectionDetail = 'The break could not relieve enforcement.';
      this.#emitProtection();
    }
  }

  /**
   * Re-applies the real plan when a relieved break ends — whether it ended
   * early (`endBreak`) or ran its full length (`tick`). Harmless when the
   * break was never relieved in the first place.
   *
   * Fails closed: a re-apply that does not succeed reports
   * `PROTECTION_DEGRADED` rather than extending the break to cover for it —
   * the break's own clock is not touched here either way, so it ends exactly
   * when it was going to regardless of what enforcement does.
   */
  async #endRelief(): Promise<void> {
    if (this.#reliefPlan === null) return;
    this.#reliefPlan = null;
    if (this.#plan === null) return;
    try {
      await this.#enforcer.apply(this.#plan);
      if (this.#machine.protection !== 'healthy') {
        this.#machine.setProtection('healthy');
        this.#protectionDetail = null;
        this.#emitProtection();
      }
    } catch (err) {
      this.#onLog(
        'warn',
        `could not re-apply after the break ended: ${err instanceof Error ? err.message : 'unknown'}`,
      );
      this.#machine.setProtection('degraded');
      this.#protectionDetail = 'Enforcement could not be restored after the break.';
      this.#emitProtection();
    }
  }

  /** Whether enforcement is currently relieved by a running break. */
  get relieved(): boolean {
    return this.#reliefPlan !== null;
  }

  /**
   * Whether the YouTube filter is running, and what follows from it.
   *
   * `policy` is only passed during recovery, when the machine has not adopted the
   * snapshot yet. Everywhere else the running session's policy is the right one.
   */
  youtubeFilter(policy?: Policy): FilterStatus {
    const effective = policy ?? this.#machine.snapshot?.policy ?? null;
    if (effective === null) return NO_FILTER_NEEDED;
    return filterStatus(effective, this.#filterLastSeen(), this.#monotonic.nowMs());
  }

  /**
   * Whether the website filter is running, and what follows from it (parity
   * plan phase 11b). Same `policy` exception as `youtubeFilter`.
   *
   * The same heartbeat as `youtubeFilter` reads — one extension, one bridge,
   * one liveness signal — widened with the two things a policy fetch alone
   * cannot see: whether an unsupported browser is open, and whether
   * incognito was ever confirmed covered.
   */
  websiteFilter(policy?: Policy): WebsiteFilterStatus {
    const effective = policy ?? this.#machine.snapshot?.policy ?? null;
    if (effective === null) return NO_WEBSITE_FILTER_NEEDED;
    return websiteFilterStatus(
      effective,
      this.#filterLastSeen(),
      this.#monotonic.nowMs(),
      {
        unsupportedBrowserRunning: this.#unsupportedBrowserRunning(),
        incognitoAllowed: this.#incognitoAllowed(),
      },
    );
  }

  /**
   * Which browser executables should be closed right now, and why — the
   * escalation ladder's second stage, computed but not acted on: `daemon.ts`
   * owns the actual process work via `BrowserGuard`, the same split
   * `checkHealth` already has with `Enforcer`.
   *
   * Null means nothing needs closing. Checked independently rather than off
   * `websiteFilter().reason` alone, because that field reports only the
   * headline cause and an unsupported browser being open is orthogonal to
   * the heartbeat itself going quiet — both can be true at once, and each
   * names a different set of executables: an unsupported browser being open
   * names only that browser — closing Chrome would not help and would not be
   * fair to it — while the heartbeat going quiet (or incognito never being
   * confirmed) names the supported browsers, because any of them could be
   * the one that was supposed to be filtering.
   */
  browserKillTargets(): {
    readonly targets: readonly string[];
    readonly reason: string;
  } | null {
    if (!this.#machine.enforcing) return null;
    const website = this.websiteFilter();
    const targets = new Set<string>();
    let reason: string | null = null;

    if (website.required && this.#unsupportedBrowserRunning()) {
      for (const exe of UNSUPPORTED_BROWSER_EXECUTABLES) targets.add(exe);
      reason = 'unsupported-browser';
    }
    const otherGapOpen =
      website.blockOutright && website.reason !== 'unsupported-browser';
    if (otherGapOpen || this.youtubeFilter().blockOutright) {
      for (const exe of SUPPORTED_BROWSER_EXECUTABLES) targets.add(exe);
      reason ??= website.reason ?? 'youtube-unheard';
    }

    return targets.size === 0 || reason === null
      ? null
      : { targets: [...targets], reason };
  }

  breakStatus(): BreakStatus {
    const breaks = this.#breaks;
    if (breaks === null) return NO_BREAKS;
    return breaks.status(this.#tracker?.elapsedMs ?? 0);
  }

  #requireBreaks(): BreakTimer {
    const breaks = this.#breaks;
    if (breaks === null || !this.#machine.enforcing) {
      throw new CloakError('E_NO_SESSION', 'There is no session to take a break from.');
    }
    return breaks;
  }

  // ── the stop code ────────────────────────────────────────────────────────

  stopCodeStatus(): StopCodeStatus {
    return this.#stopCode.status();
  }

  /**
   * Sets the stop code. The caller is responsible for refusing this while locked
   * — `settings.setStopCode` is in `FROZEN_WHILE_LOCKED`, which is what makes the
   * code a commitment rather than a mid-session escape hatch.
   */
  setStopCode(code: string, kind: StopCodeKind): void {
    const stored = this.#stopCode.set(code, kind, this.#wall.now());
    this.#onStopCodeChanged(stored);
    this.#emitState();
  }

  clearStopCode(code: string): void {
    this.#stopCode.clear(code);
    this.#onStopCodeChanged(null);
    this.#emitState();
  }

  /**
   * Drops the stop code without knowing it. Only the completed reset calls this.
   *
   * Separate from `clearStopCode` rather than a flag on it, because the two are
   * different operations that happen to have the same effect: one is the user
   * proving they know the code, the other is the product admitting they do not.
   * A boolean parameter would put both behind one name, and the next caller would
   * have to guess which they were getting.
   */
  forgetStopCode(): void {
    this.#stopCode.forget();
    this.#onStopCodeChanged(null);
    this.#emitState();
  }

  /**
   * Ends the session with the stop code — the second door (design rule R1).
   *
   * Wrong codes and rate limiting are the guard's business and surface as
   * `E_WRONG_STOP_CODE` / `E_STOP_CODE_LOCKED_OUT`. Nothing here can strand the
   * user: if the code is wrong, or forgotten, or was never set, the 48-hour reset
   * is still exactly where it was, and it does not run through any of this code.
   *
   * Phase 10 adds a gate in front of all of that: which of the five lock types
   * this session was committed under decides whether an attempt is even
   * considered, before the code itself is checked. See `types/lock.ts`.
   */
  async endWithStopCode(code: string): Promise<StopCodeResult> {
    const snapshot = this.#machine.snapshot;
    if (snapshot === null || !this.#machine.can('STOP_CODE')) {
      throw new CloakError('E_NO_SESSION', 'There is no session to stop.');
    }

    // Checked before the stop-code guard even sees the attempt: a refused
    // window must not leak whether the code would have been right, and must
    // not spend one of the guard's rate-limited attempts on a submission that
    // was never going to be accepted regardless of what it said.
    const gate = canAttemptStop(snapshot.policy.lock, this.#wall.now());
    if (!gate.allowed) {
      throw new CloakError('E_LOCK_REFUSED', gate.reason);
    }

    // Verified before anything else changes, so a wrong code leaves the
    // session exactly as it was rather than half-ended.
    this.#stopCode.verify(code);

    if (snapshot.policy.lock.kind === 'delay') {
      // A cooling-off period, not a second refusal: the code was right, so all
      // this call does is arm (or idempotently re-confirm) the countdown.
      // `tick()` ends the session on its own once it reaches zero — a second
      // submission is never required, matching Cold Turkey's own delay lock.
      // The caller must be told it is *armed*, not ended — an RPC that
      // answered `ended: true` here would be reporting a session over that is
      // still locked and still enforcing, the exact class of lie this
      // codebase does not tell.
      if (this.#pendingStop === null) {
        this.#pendingStop = { remainingMs: snapshot.policy.lock.delayMs };
        this.#pendingStopTick = this.#monotonic.nowMs();
      }
      this.#persist();
      this.#emitState();
      return { kind: 'armed', remainingMs: this.#pendingStop.remainingMs };
    }

    this.#machine.dispatch('STOP_CODE');
    await this.#finish('stopped');
    return { kind: 'ended' };
  }

  // ── read model ───────────────────────────────────────────────────────────

  state(): CoreState {
    const snapshot = this.#machine.snapshot;
    // Worked, not elapsed: the countdown must sit still while a break runs.
    const worked = this.#workedMs;
    const progress = snapshot === null ? null : progressFor(worked, snapshot.durationMs);

    return {
      protocolVersion: IPC_PROTOCOL_VERSION,
      sessionState: this.#machine.state,
      snapshot,
      progress:
        progress === null
          ? null
          : {
              elapsedMs: progress.elapsedMs,
              remainingMs: progress.remainingMs,
              durationMs: progress.durationMs,
              fraction: progress.fraction,
            },
      protection: this.#machine.protection,
      protectionDetail: this.#protectionDetail,
      blockedAttempts: this.#blocked.length,
      clockAnomalies: this.#tracker?.anomalyCount ?? 0,
      // Never null, unlike the `unlock` field it replaced. A countdown outlives
      // any one session and can be running before one starts, so there is no
      // state in which the answer is "the question does not apply".
      reset: this.#resetStatus(),
      breaks: this.breakStatus(),
      stopCode: this.#stopCode.status(),
      // `#pendingStop.remainingMs` is already current as of the last tick —
      // ticked down by a monotonic delta, not recomputed from a stored
      // instant, so there is nothing left to derive here.
      pendingStop:
        this.#pendingStop === null
          ? null
          : { remainingMs: this.#pendingStop.remainingMs },
      nowWallClock: this.#wall.now(),
      youtubeFilter: (() => {
        const status = this.youtubeFilter();
        return {
          required: status.required,
          running: status.running,
          blockOutright: status.blockOutright,
          lastSeenAgoMs: status.lastSeenAgoMs,
          detail: describeFilter(status),
        };
      })(),
      extension: (() => {
        // The same heartbeat both filters read, but reported whether or not
        // anything needs it: an idle machine still wants to know the extension
        // is there before a Strict session starts depending on it.
        const seen = this.#filterLastSeen();
        const website = this.websiteFilter();
        return {
          lastSeenAgoMs:
            seen === null ? null : Math.max(0, this.#monotonic.nowMs() - seen),
          gap: website.blockOutright ? website.reason : null,
        };
      })(),
      serviceUptimeMs: this.#monotonic.nowMs() - this.#startedAtMonotonic,
    };
  }

  /** Writes the current state so a restart can pick it up. */
  #persist(): void {
    try {
      this.#store.save({
        schemaVersion: SCHEMA_VERSION,
        sessionState: this.#machine.state,
        snapshot: this.#machine.snapshot,
        anchor: this.#tracker?.anchor() ?? null,
        breaks: this.#breaks?.state() ?? null,
        pendingStop: this.#pendingStop,
        protection: this.#machine.protection,
        blockedAttempts: this.#blocked.length,
        clockAnomalies: this.#tracker?.anomalyCount ?? 0,
        writtenAtWallClock: this.#wall.now(),
      });
    } catch (err) {
      // A failed write must not take the service down; the session keeps running
      // and the next tick tries again.
      this.#onLog(
        'warn',
        `could not persist state: ${err instanceof Error ? err.message : ''}`,
      );
    }
  }

  persistNow(): void {
    this.#persist();
  }

  #emitState(): void {
    this.#onEvent({ type: 'state', state: this.state() });
  }

  #emitProtection(): void {
    this.#onEvent({
      type: 'protection',
      health: this.#machine.protection,
      detail: this.#protectionDetail,
    });
    this.#emitState();
  }
}

function durationOf(origin: SessionOrigin, startedAt: number): number {
  switch (origin.kind) {
    case 'instant':
      return origin.durationMs;
    case 'until':
      return origin.endWallClock - startedAt;
    case 'scheduled':
      return 0;
  }
}
