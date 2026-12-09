import { join } from 'node:path';
import type {
  BlockedAttempt,
  CoreEvent,
  HistoryEntry,
  Policy,
  Profile,
  ResetStatus,
  ScheduleRule,
  SessionOrigin,
} from '@cloak/shared';
import {
  CloakError,
  DEFAULT_SIGN_IN_AUTOSTART,
  STOP_CODE_KINDS,
  aggregateRange,
  aggregateWeek,
  historyEntryOf,
  isEnforcing,
  isFirstDayOfWeek,
  localStampOf,
  parseSignInAutostart,
  preview,
  searchActivity,
  topTargets,
  validateSchedule,
  validateSignInAutostart,
  type AutostartTrigger,
  type DwellReport,
  type SignInAutostart,
  type StopCodeKind,
} from '@cloak/shared';
import { RpcServer } from '../ipc/server.js';
import { monotonicNowMs } from '../ipc/monotonic-now.js';
import { defaultEndpoint } from '../ipc/transport.js';
import { KeyStore, defaultDataDir } from '../keys/key-store.js';
import { SessionStore } from '../store/session-store.js';
import { ActivityStore } from '../store/activity-store.js';
import { SettingsStore } from '../store/settings-store.js';
import { ConfigStore, type PersistedConfig } from '../store/config-store.js';
import { Scheduler } from '../session/scheduler.js';
import { AutostartWatcher } from '../session/autostart-watcher.js';
import { ExtensionBridge } from './extension-bridge.js';
import type { BrowserGuard } from './browser-guard.js';
import { CLOAK_EXTENSION_IDS } from '../enforce/blocklist.js';
import { seedProfiles } from '../policy/defaults.js';
import {
  asCopyOf,
  exportProfile,
  importProfile,
  uniqueName,
} from '../policy/profile-io.js';
import { assertPolicyValid } from '../policy/validate.js';
import { SessionEngine } from './session-engine.js';
import { NoopEnforcer, OPEN_WEBSITE_POLICY, type Enforcer } from './enforcer.js';
import type { MonotonicClock, UptimeSource } from '../clock/monotonic-clock.js';
import { systemWallClock, type WallClock } from '../clock/wall-clock.js';
import { systemMonotonicClock, systemUptimeSource } from '../clock/monotonic-clock.js';
import { systemBootIdSource, type BootIdSource } from '../clock/boot-id.js';
import {
  MasterReset,
  defaultResetPath,
  type CreditGrant,
} from '../reset/master-reset.js';
import { RealFileStore, type FileStore } from '../enforce/ports.js';
import type { StoredStopCode } from '../emergency/stop-code.js';
import type { RunningProcess } from '../enforce/process.js';

/**
 * The service process.
 *
 * Owns the engine, exposes it over the authenticated pipe, and runs the two
 * timers that keep a session honest: a one-second tick that advances elapsed
 * time, and a ten-second health check that confirms the machine still matches
 * the policy.
 *
 * It holds no Electron dependency and no UI state, because design rule R8 says
 * this process must be able to run with nothing else on the machine open.
 */

export interface DaemonOptions {
  readonly dataDir?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly enforcer?: Enforcer | undefined;
  readonly tickMs?: number | undefined;
  readonly healthMs?: number | undefined;
  readonly onLog?: ((level: 'info' | 'warn', message: string) => void) | undefined;
  /**
   * Clocks, forwarded to the engine *and* to the reset.
   *
   * The engine already takes these; the service passes them through, so a test
   * can drive a five-hour session or a two-day countdown without waiting for
   * either. Left unset in production, where every clock is the real one.
   *
   * Both consumers get the same instances on purpose. A fake wall clock the
   * engine believed and the countdown did not would make the two disagree about
   * what time it is, and every test written against that disagreement would be
   * measuring the seam rather than the product.
   */
  readonly wallClock?: WallClock | undefined;
  readonly monotonic?: MonotonicClock | undefined;
  readonly uptime?: UptimeSource | undefined;
  /**
   * The process sweeper, driven on its own faster timer.
   *
   * Separate from the enforcer it belongs to because it is the one adapter that
   * acts continuously rather than once: `apply` only tells it what the policy is.
   * Two seconds is the blueprint's figure — long enough not to matter, short
   * enough that a blocked application closes before it has your attention.
   */
  readonly sweeper?:
    { sweep(nowMs: number): Promise<readonly RunningProcess[]> } | undefined;
  readonly sweepMs?: number | undefined;
  /**
   * The foreground-app reader (parity plan phase 13b), driven on its own timer
   * for the same reason the sweeper is: it acts continuously rather than once.
   * A separate adapter from the sweeper, not a mode of it — reading who has
   * focus and closing a disallowed process are different questions with
   * different failure modes (see `enforce/foreground.ts`'s doc comment), and
   * conflating them would mean a statistics reading failure and an enforcement
   * failure logging the same way, which is exactly the distinction R4 cares
   * about keeping clean.
   */
  readonly foreground?:
    | { poll(nowWallClock: number, active: boolean): Promise<DwellReport | null> }
    | undefined;
  readonly foregroundMs?: number | undefined;
  /**
   * The escalation ladder's second stage (parity plan phase 11b): closes a
   * browser the hosts layer alone could not make safe, and reports whether an
   * unsupported one is currently open. Undefined means the ladder stops at
   * its first stage — the hosts file still sinks what it can, nothing ever
   * gets closed. Driven on the health timer, not its own: both read the same
   * filter status, so checking it twice on two clocks would only invite the
   * two disagreeing.
   */
  readonly browserGuard?: BrowserGuard | undefined;
  /**
   * The enforcer turns private browsing off during allowlist blocks
   * (`enforce/incognito.ts`, VM finding B42), so incognito windows can't
   * exist and the extension not being allowed in them is no gap. True only
   * when the enforcer really carries that layer; a test or a build without
   * it must leave this unset, or incognito would be treated as covered.
   */
  readonly privateBrowsingOffDuringAllowlist?: boolean | undefined;
  /**
   * The key store, overridable for tests.
   *
   * Left unset in production, where `KeyStore` reads the real platform and
   * shells out to real PowerShell for DPAPI wrapping (`keys/dpapi.ts`) on
   * Windows. A test booting dozens of real `Daemon`s has no reason to pay for
   * that real subprocess round trip every time — the DPAPI wrapping itself is
   * `key-store.test.ts`'s job to prove, not this file's — so tests construct
   * their own `KeyStore` (typically `{ platform: 'linux' }`, same as every
   * other platform-gated adapter's test seam) and hand it in here.
   */
  readonly keyStore?: KeyStore | undefined;
  /**
   * How often the scheduler is asked whether a block is due.
   *
   * Fifteen seconds, not one: a schedule is a wall-clock thing measured in
   * minutes, and asking sixty times more often than that would only add wake-ups.
   * The missed-fire policy is what covers the gap, and it covers hours of sleep
   * just as happily as it covers fifteen seconds.
   */
  readonly scheduleMs?: number | undefined;
  /**
   * Which Windows sessions have a desktop signed in — for starting a session
   * at sign-in or wake (`types/autostart.ts`). Asked on the schedule timer, and
   * only while that setting is switched on. Undefined off Windows, where the
   * setting can be saved but never fires. Null from it means "could not tell".
   */
  readonly interactiveSessions?: (() => Promise<readonly number[] | null>) | undefined;
  /**
   * Port for the browser extension's channel. Zero picks an ephemeral one,
   * which only tests want — the extension has to know the port in advance.
   */
  readonly bridgePort?: number | undefined;
  /** Off in tests that have no business opening a socket. */
  readonly bridge?: boolean | undefined;
  /**
   * Overrides the bridge's shared token, which is otherwise always the real
   * IPC secret — deliberately, so a genuine install never has two secrets to
   * keep in step. The one exception is a manual Windows check that has to
   * hand a real extension a token *in advance*, over the registry, before the
   * daemon that will generate one has even started — see
   * `scripts/check-escalation-ladder.mjs` and `tests/phase11/WINDOWS.md`.
   * Nothing but that script and the tests should ever set this.
   */
  readonly bridgeToken?: string | undefined;
  /**
   * The 48-hour reset's seams, for tests only.
   *
   * Every field is a substitution, never a policy: a test may make the countdown
   * two seconds long, but nothing in the product may. That is why these live
   * under `DaemonOptions` — which nothing but `main.ts` and the tests construct —
   * rather than anywhere a profile, a settings file or an RPC could reach. A
   * shortened reset that a user could ask for would be a reset a user could also
   * be tricked into lengthening. Design rule R9.
   */
  readonly reset?:
    | {
        readonly durationMs?: number | undefined;
        readonly offlineCapMs?: number | undefined;
        readonly boot?: BootIdSource | undefined;
        readonly files?: FileStore | undefined;
      }
    | undefined;
}

export class Daemon {
  readonly #dataDir: string;
  readonly #endpoint: string;
  readonly #onLog: (level: 'info' | 'warn', message: string) => void;
  readonly #tickMs: number;
  readonly #healthMs: number;
  readonly #enforcer: Enforcer;
  readonly #clocks: Pick<DaemonOptions, 'wallClock' | 'monotonic' | 'uptime'>;
  readonly #resetOptions: NonNullable<DaemonOptions['reset']>;
  readonly #sweeper: DaemonOptions['sweeper'];
  readonly #sweepMs: number;
  readonly #foreground: DaemonOptions['foreground'];
  readonly #foregroundMs: number;
  readonly #browserGuard: BrowserGuard | undefined;
  readonly #privateBrowsingOffDuringAllowlist: boolean;
  readonly #keyStoreOverride: KeyStore | undefined;
  #unsupportedBrowserSeen = false;
  readonly #scheduleMs: number;
  readonly #interactiveSessions: DaemonOptions['interactiveSessions'];
  /** Starting a session at sign-in or wake. Off until the user turns it on. */
  #signInAutostart: SignInAutostart = DEFAULT_SIGN_IN_AUTOSTART;
  readonly #autostartWatcher = new AutostartWatcher();
  /** False until the watcher has a fresh baseline for the current setting. */
  #autostartArmed = false;
  /** A look is in progress — the timer must not start a second one alongside it. */
  #autostartBusy = false;
  readonly #bridgeEnabled: boolean;
  readonly #bridgePort: number | undefined;
  readonly #bridgeToken: string | undefined;

  #server: RpcServer | null = null;
  #engine: SessionEngine | null = null;
  #reset: MasterReset | null = null;
  #config: ConfigStore | null = null;
  /** Held so the read-only handlers can walk the journal. */
  #sessions: SessionStore | null = null;
  /** Held so the read-only handlers can read/export/clear it (parity plan phase 13). */
  #activity: ActivityStore | null = null;
  #scheduler: Scheduler | null = null;
  #profiles: Profile[] = [];
  #schedules: ScheduleRule[] = [];
  #handledOccurrences: readonly string[] = [];
  #tickTimer: NodeJS.Timeout | null = null;
  #healthTimer: NodeJS.Timeout | null = null;
  #sweepTimer: NodeJS.Timeout | null = null;
  #foregroundTimer: NodeJS.Timeout | null = null;
  #scheduleTimer: NodeJS.Timeout | null = null;
  #bridge: ExtensionBridge | null = null;
  #stopping = false;

  constructor(options: DaemonOptions = {}) {
    this.#dataDir = options.dataDir ?? defaultDataDir();
    this.#endpoint = options.endpoint ?? defaultEndpoint(this.#dataDir);
    this.#enforcer = options.enforcer ?? new NoopEnforcer();
    this.#tickMs = options.tickMs ?? 1_000;
    this.#healthMs = options.healthMs ?? 10_000;
    this.#onLog = options.onLog ?? ((): void => undefined);
    this.#sweeper = options.sweeper;
    this.#sweepMs = options.sweepMs ?? 2_000;
    this.#foreground = options.foreground;
    this.#foregroundMs = options.foregroundMs ?? 2_000;
    this.#browserGuard = options.browserGuard;
    this.#privateBrowsingOffDuringAllowlist =
      options.privateBrowsingOffDuringAllowlist === true;
    this.#keyStoreOverride = options.keyStore;
    this.#scheduleMs = options.scheduleMs ?? 15_000;
    this.#interactiveSessions = options.interactiveSessions;
    this.#bridgeEnabled = options.bridge ?? true;
    this.#bridgePort = options.bridgePort;
    this.#bridgeToken = options.bridgeToken;
    this.#clocks = {
      wallClock: options.wallClock,
      monotonic: options.monotonic,
      uptime: options.uptime,
    };
    this.#resetOptions = options.reset ?? {};
  }

  get engine(): SessionEngine {
    if (this.#engine === null)
      throw new CloakError('E_NOT_STARTED', 'The service is not running.');
    return this.#engine;
  }

  /**
   * The countdown, for the tests and for `reset-drill`.
   *
   * Throws rather than returning null when the service is not running, matching
   * `engine` above: a caller that has not started the service has a bug, and
   * handing it a null to dereference hides where.
   */
  get reset(): MasterReset {
    if (this.#reset === null)
      throw new CloakError('E_NOT_STARTED', 'The service is not running.');
    return this.#reset;
  }

  get endpoint(): string {
    return this.#endpoint;
  }

  async start(): Promise<void> {
    const keyStore = this.#keyStoreOverride ?? new KeyStore(join(this.#dataDir, 'keys'));
    const keys = await keyStore.loadOrCreate();
    const store = new SessionStore(join(this.#dataDir, 'state'), keys.sealKey);
    this.#sessions = store;
    const activity = new ActivityStore(join(this.#dataDir, 'state'), keys.sealKey);
    this.#activity = activity;
    const settings = new SettingsStore(join(this.#dataDir, 'state'), keys.sealKey);
    const config = new ConfigStore(join(this.#dataDir, 'state'), keys.sealKey);
    this.#config = config;

    const wall = this.#clocks.wallClock ?? systemWallClock;
    const configLoad = config.load();
    if (configLoad.problem !== null) {
      this.#onLog('warn', `profiles reset — ${configLoad.problem}`);
    }
    this.#profiles = [...configLoad.config.profiles];
    this.#schedules = [...configLoad.config.schedules];
    this.#handledOccurrences = configLoad.config.handledOccurrences;
    this.#signInAutostart =
      configLoad.config.signInAutostart ?? DEFAULT_SIGN_IN_AUTOSTART;
    if (this.#profiles.length === 0) {
      // A first run, or a config file too damaged to read. Either way an install
      // with no profiles cannot start a session at all, so the seeds go back in
      // rather than leaving a dead application.
      this.#profiles = [...seedProfiles(wall.now())];
      this.#persistConfig();
    }
    this.#scheduler = new Scheduler({ wall, handled: this.#handledOccurrences });

    const loaded = settings.load();
    if (loaded.problem !== null) {
      // Read as "no stop code" rather than trusted. That is the safe direction:
      // it removes the short way out and leaves the 48-hour reset, so a
      // swapped-in settings file cannot become someone else's key. See
      // settings-store.ts.
      this.#onLog('warn', `stop code ignored — ${loaded.problem}`);
    }

    /*
     * The reset, built before the engine and outside `state/`.
     *
     * Before, because the engine's read model reports the countdown and the very
     * first `state.get` should already know about one that was running when the
     * machine went down. Outside, because a session store too damaged to read is
     * the exact situation the reset exists for — see `master-reset.ts`.
     *
     * Note what it is *not* given: the engine, the enforcer, the session store,
     * or anything else that could refuse. The reset's only inputs are clocks, a
     * file and a key. Design rule R9 is mostly a statement about this constructor
     * call: there is nothing here that could be asked for permission.
     */
    const reset = new MasterReset({
      files: this.#resetOptions.files ?? new RealFileStore(),
      path: defaultResetPath(this.#dataDir),
      key: keys.sealKey,
      monotonic: this.#clocks.monotonic ?? systemMonotonicClock,
      wall,
      uptime: this.#clocks.uptime ?? systemUptimeSource,
      boot:
        this.#resetOptions.boot ??
        systemBootIdSource(wall, this.#clocks.uptime ?? systemUptimeSource),
      ...(this.#resetOptions.durationMs === undefined
        ? {}
        : { durationMs: this.#resetOptions.durationMs }),
      ...(this.#resetOptions.offlineCapMs === undefined
        ? {}
        : { offlineCapMs: this.#resetOptions.offlineCapMs }),
      onGrant: (grant) => {
        this.#onResetGrant(grant);
      },
    });
    this.#reset = reset;
    // Credits whatever happened while the service was down, and persists the new
    // total before returning. The log line is the audit trail the plan asks for.
    const resetLoad = reset.load();
    if (resetLoad.kind !== 'not-started') {
      this.#onLog(
        'info',
        `reset countdown in progress: ${describeReset(resetLoad)} ` +
          `(${String(Math.round(resetLoad.progress.offlineCreditedMs / 60_000))} min of the ` +
          `offline allowance used)`,
      );
    }

    // Started before the engine so the engine can ask it about the filter from
    // its very first health check, rather than spending one cycle believing the
    // filter is missing on every launch.
    const bridge = this.#bridgeEnabled
      ? new ExtensionBridge({
          token: this.#bridgeToken ?? keys.ipcSecret.toString('hex'),
          clock: this.#clocks.monotonic ?? systemMonotonicClock,
          allowedExtensionIds: CLOAK_EXTENSION_IDS,
          ...(this.#bridgePort === undefined ? {} : { port: this.#bridgePort }),
          // A relieving break (parity plan phase 12) opens the machine's own
          // enforcement, but the extension has no idea that happened — it
          // only ever learns the website/YouTube policy through this bridge,
          // never `SessionEngine`'s internal plan. Without this, a browser
          // window would still be blocked by the extension for the length of
          // a break meant to unblock it. `enabled: false` stands the Fortress
          // down the same way an absent filter does not stand it down: here
          // it is a deliberate choice already reflected in the machine's own
          // enforcement, not a gap being papered over.
          policy: () => {
            const youtube = this.#engine?.snapshot?.policy.youtube ?? null;
            if (youtube === null) return null;
            return this.#engine?.relieved === true
              ? { ...youtube, enabled: false }
              : youtube;
          },
          website: () => {
            const policy = this.#engine?.snapshot?.policy.websites ?? null;
            if (policy === null) return null;
            return this.#engine?.relieved === true ? OPEN_WEBSITE_POLICY : policy;
          },
          // `this.#engine` is assigned below, after the bridge — the same
          // forward reference `policy`/`website` above already rely on. A
          // visit reported before that assignment (impossible in practice:
          // the bridge is not started until later in this method) or with no
          // session running is dropped by `recordActivity` itself, not here.
          onVisit: (report) => {
            this.#engine?.recordActivity({ kind: 'site', ...report });
          },
          onLog: this.#onLog,
        })
      : null;
    this.#bridge = bridge;

    const privateBrowsingOff = this.#privateBrowsingOffDuringAllowlist;
    const engine = new SessionEngine({
      ...this.#clocks,
      store,
      activityStore: activity,
      enforcer: this.#enforcer,
      stopCode: loaded.settings.stopCode,
      // A getter, not the `MasterReset` itself. The engine renders the countdown
      // into its read model and has no way to start, cancel or slow one — design
      // rule R9, expressed as a type rather than as a rule to remember.
      resetStatus: () => reset.status(),
      filterLastSeen: () => bridge?.lastSeenMonotonic ?? null,
      unsupportedBrowserRunning: () => this.#unsupportedBrowserSeen,
      incognitoAllowed: privateBrowsingOff
        ? (): boolean => true
        : (): boolean | null => bridge?.incognitoAllowed ?? null,
      onStopCodeChanged: (stored: StoredStopCode | null) => {
        settings.save({ schemaVersion: 1, stopCode: stored });
      },
      onEvent: (event) => this.#broadcast(event),
      onLog: this.#onLog,
    });
    this.#engine = engine;

    // Recovery runs before the socket opens, so nothing can observe — or act on —
    // a half-restored session.
    await engine.initialise();

    const server = new RpcServer({
      endpoint: this.#endpoint,
      secret: keys.ipcSecret,
      isLocked: () => engine.locked,
      onLog: this.#onLog,
    });
    this.#registerHandlers(server, engine);
    await server.listen();
    this.#server = server;

    this.#tickTimer = setInterval(() => {
      void this.#tick().catch((err: unknown) => {
        this.#onLog(
          'warn',
          `tick failed: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      });
    }, this.#tickMs);
    this.#tickTimer.unref?.();

    this.#healthTimer = setInterval(() => {
      void this.#healthTick(engine).catch((err: unknown) => {
        this.#onLog(
          'warn',
          `health check failed: ${err instanceof Error ? err.message : ''}`,
        );
      });
    }, this.#healthMs);
    this.#healthTimer.unref?.();

    // The scheduler. Runs whether or not anything is open — design rule R8 —
    // and is what makes "every weekday at nine" mean anything.
    this.#scheduleTimer = setInterval(() => {
      // One after the other, never side by side: a schedule and a sign-in that
      // land on the same tick must not both try to start a session.
      void this.#runSchedule()
        .catch((err: unknown) => {
          this.#onLog(
            'warn',
            `schedule check failed: ${err instanceof Error ? err.message : 'unknown'}`,
          );
        })
        .then(() => this.#runSignInAutostart())
        .catch((err: unknown) => {
          this.#onLog(
            'warn',
            `sign-in autostart check failed: ${err instanceof Error ? err.message : 'unknown'}`,
          );
        });
    }, this.#scheduleMs);
    this.#scheduleTimer.unref?.();

    const sweeper = this.#sweeper;
    if (sweeper !== undefined) {
      this.#sweepTimer = setInterval(() => {
        void sweeper
          .sweep(monotonicNowMs())
          .then((closed: readonly RunningProcess[]) => {
            for (const proc of closed) {
              engine.recordBlocked({
                atWallClock: (this.#clocks.wallClock ?? systemWallClock).now(),
                kind: 'application',
                target: proc.name,
                decision: { verdict: 'block', reason: 'default-block', rule: null },
              });
            }
          })
          .catch((err: unknown) => {
            this.#onLog(
              'warn',
              `sweep failed: ${err instanceof Error ? err.message : 'unknown'}`,
            );
          });
      }, this.#sweepMs);
      this.#sweepTimer.unref?.();
    }

    const foreground = this.#foreground;
    if (foreground !== undefined) {
      this.#foregroundTimer = setInterval(() => {
        const nowWallClock = (this.#clocks.wallClock ?? systemWallClock).now();
        void foreground
          .poll(nowWallClock, engine.locked)
          .then((completed: DwellReport | null) => {
            if (completed !== null) engine.recordActivity({ kind: 'app', ...completed });
          })
          .catch((err: unknown) => {
            this.#onLog(
              'warn',
              `foreground read failed: ${err instanceof Error ? err.message : 'unknown'}`,
            );
          });
      }, this.#foregroundMs);
      this.#foregroundTimer.unref?.();
    }

    if (bridge !== null) {
      try {
        await bridge.start();
      } catch (err) {
        // A port already in use is a degraded session, not a dead one: the
        // extension cannot reach anything, so the filter reads as absent and any
        // profile that insists on filtering blocks YouTube outright. Fail closed.
        this.#bridge = null;
        this.#onLog(
          'warn',
          `extension bridge could not start on port ${String(bridge.port)} ` +
            `(${err instanceof Error ? err.message : 'unknown'}) — ` +
            `YouTube will be treated as unfiltered`,
        );
      }
    }

    this.#onLog('info', `service listening on ${this.#endpoint}`);
  }

  /**
   * Shuts the service down without touching the session.
   *
   * Stopping the process is not the same as ending a session: the state is
   * persisted and the restrictions stay in force, so whatever starts next —
   * the watchdog, the service manager, the next boot — picks it back up.
   */
  async stop(): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    if (this.#tickTimer !== null) clearInterval(this.#tickTimer);
    if (this.#healthTimer !== null) clearInterval(this.#healthTimer);
    if (this.#sweepTimer !== null) clearInterval(this.#sweepTimer);
    if (this.#foregroundTimer !== null) clearInterval(this.#foregroundTimer);
    if (this.#scheduleTimer !== null) clearInterval(this.#scheduleTimer);
    this.#engine?.persistNow();
    await this.#bridge?.stop();
    this.#bridge = null;
    await this.#server?.close();
    this.#server = null;
    this.#onLog('info', 'service stopped; session state persisted');
  }

  #broadcast(event: CoreEvent): void {
    this.#server?.broadcast(event);
  }

  /**
   * One pass of the one-second timer. Exposed for the tests, which drive it by
   * hand rather than waiting out a countdown in real seconds.
   */
  async tickNow(): Promise<void> {
    await this.#tick();
  }

  async #tick(): Promise<void> {
    const engine = this.#engine;
    const reset = this.#reset;
    if (engine === null) return;

    // The engine first: it owns elapsed time, and the countdown's read model
    // rides along in whatever state it pushes.
    await engine.tick();

    if (reset === null) return;
    const status = reset.tick();
    if (status.kind === 'not-started') return;

    const state = engine.state();
    const enforcing = isEnforcing(state.sessionState);

    /*
     * A running countdown is pushed once a second, like a session's own
     * remaining time: `CoreEvent` promises the interface never polls, and a
     * two-day timer nobody sends updates for is a two-day timer that reads as
     * frozen.
     *
     * Only when nothing is enforcing, though. `engine.tick()` above returns
     * early unless a session is being enforced and otherwise ends by pushing a
     * state that already carries this same countdown — so this branch is the
     * *other* half of the same once-a-second guarantee, not a second copy of it.
     */
    if (!enforcing) this.#broadcast({ type: 'state', state });

    /*
     * Completion without a button press.
     *
     * Design rule R9 promises the machine lets go after 48 hours of credited
     * time. A promise that needs someone to come and click something is a
     * weaker, different promise — the user may be asleep, or locked out of the
     * very interface holding the button — so a finished countdown is cashed in
     * here the moment it finishes.
     *
     * But only while something is actually enforced. With nothing enforced
     * there is nothing to undo, and silently discarding the user's stop code
     * behind their back is not a favour: the countdown sits at `complete` until
     * `reset.complete` asks for it.
     */
    if (status.kind === 'complete' && enforcing) {
      this.#onLog('info', 'reset countdown finished — releasing the machine');
      await this.#completeReset();
    }
  }

  /**
   * Cashes in a finished countdown.
   *
   * The order matters and each step is best-effort, because this runs when
   * everything else has already gone wrong: it is the way out for a user who
   * has lost their stop code, possibly on top of a session that failed to
   * restore. So a step that throws is logged and the rest still happen. The one
   * thing that must not be possible is coming out of here still locked down.
   *
   * It is a reset, not an uninstall. Profiles, schedules, history and stats all
   * survive; what goes is the session and the stop code.
   *
   * Returns whether there was in fact a session to end — which is what
   * `reset.complete` reports back, and is false for the case the reset most
   * exists for: a state file too damaged to have produced a session at all.
   */
  async #completeReset(): Promise<boolean> {
    const engine = this.#engine;
    const reset = this.#reset;
    if (engine === null || reset === null) return false;

    const ended = await engine.endForMasterReset();

    /*
     * Restore runs whether or not there was a session to end.
     *
     * That looks redundant and is the opposite. The state that most needs
     * undoing is the state nobody is tracking: a session store too damaged to
     * load leaves the machine's hosts file, firewall rules and registry keys
     * exactly as the last run left them, with no session object to end. Asking
     * the enforcer to undo everything it can find is the only step here that
     * works in that case, which makes it the step that must not be skipped.
     */
    try {
      await this.#enforcer.restore();
    } catch (err) {
      this.#onLog(
        'warn',
        `reset could not undo every restriction: ${
          err instanceof Error ? err.message : 'unknown'
        } — run the uninstaller to finish clearing it`,
      );
    }

    // The point of the whole mechanism. The reset exists because the code was
    // forgotten, so it cannot ask for it; `forgetStopCode` is the method that
    // drops one without it. Leaving it in place would hand the machine back
    // locked behind the same code the user could not remember.
    try {
      engine.forgetStopCode();
    } catch (err) {
      this.#onLog(
        'warn',
        `reset could not clear the stop code: ${
          err instanceof Error ? err.message : 'unknown'
        }`,
      );
    }

    // Last, so a crash anywhere above leaves a countdown that still reads
    // complete and can simply be cashed in again. Cancelling first would spend
    // the 48 hours on a reset that then failed halfway.
    reset.cancel();

    this.#onLog(
      'info',
      ended
        ? 'master reset complete — session ended, restrictions removed, stop code cleared'
        : 'master reset complete — no session was running; restrictions removed and stop code cleared',
    );
    this.#broadcast({ type: 'state', state: engine.state() });
    return ended;
  }

  /**
   * Logs one credit decision, and says so out loud when the clock was moved.
   *
   * The plan requires every offline credit to be written down with the gap
   * claimed, the gap granted and the budget remaining, because it is the one
   * arithmetic in Cloak a user can neither see nor reproduce. `clock-drift` and
   * `reboot` additionally raise the named `clock-anomaly` event: a countdown
   * that visibly slows down needs to say why, or it reads as broken.
   */
  #onResetGrant(grant: CreditGrant): void {
    this.#onLog('info', `reset credit (${grant.kind}): ${grant.note}`);
    if (grant.kind === 'clock-drift' || grant.kind === 'reboot') {
      this.#broadcast({
        type: 'clock-anomaly',
        detail:
          `${grant.note} — ${String(Math.round(grant.offlineRemainingMs / 60_000))} ` +
          `min of the reset's offline allowance remains`,
      });
    }
  }

  /**
   * One pass of the scheduler. Exposed for the tests, which drive it by hand
   * rather than waiting fifteen seconds a time.
   */
  async runScheduleNow(): Promise<void> {
    await this.#runSchedule();
  }

  /** One look for a sign-in or a wake. Exposed for the tests, like `runScheduleNow`. */
  async runSignInAutostartNow(): Promise<void> {
    await this.#runSignInAutostart();
  }

  /**
   * One health-timer tick: refresh what `SessionEngine` can only read
   * synchronously, let it re-plan and verify, then act on whatever it decides
   * needs closing.
   *
   * Ordered deliberately: the process check happens *before* `checkHealth`,
   * so the re-plan and the protection panel both see this tick's answer
   * rather than the previous one's — and `browserKillTargets` is read only
   * *after*, because it depends on the plan `checkHealth` may have just
   * changed.
   */
  async #healthTick(engine: SessionEngine): Promise<void> {
    const guard = this.#browserGuard;
    if (guard !== undefined) {
      this.#unsupportedBrowserSeen = await guard.isUnsupportedBrowserRunning();
    }

    await engine.checkHealth();

    if (guard === undefined) return;
    const targets = engine.browserKillTargets();
    if (targets === null) return;

    const killed = await guard.sweep(targets.targets, monotonicNowMs(), targets.reason);
    for (const proc of killed) {
      this.#onLog(
        'warn',
        `closed ${proc.name} (pid ${String(proc.pid)}) — ${targets.reason}`,
      );
    }
    if (guard.degraded) {
      this.#onLog(
        'warn',
        'the browser-kill budget is spent for this session — the hosts layer holds the line alone from here',
      );
    }
  }

  async #runSchedule(): Promise<void> {
    const scheduler = this.#scheduler;
    const engine = this.#engine;
    if (scheduler === null || engine === null) return;

    const decision = scheduler.evaluate(this.#schedules, engine.locked);
    if (decision === null) return;

    // Marked handled *before* anything is started. Crashing between the two
    // costs one scheduled block; the other order would let a session end and
    // immediately restart itself for the rest of its window.
    scheduler.markHandled(decision.key);
    scheduler.prune();
    this.#persistConfig();

    if (decision.action === 'skip') {
      this.#onLog(
        'info',
        `schedule "${decision.rule.label}" skipped — ${decision.reason}`,
      );
      return;
    }

    const profile = this.#profiles.find((p) => p.id === decision.rule.profileId);
    if (profile === undefined) {
      this.#onLog(
        'warn',
        `schedule "${decision.rule.label}" has no profile — it may have been deleted`,
      );
      return;
    }

    try {
      const { sessionId } = await engine.start({
        profileId: profile.id,
        profileName: profile.name,
        policy: profile.policy,
        origin: { kind: 'instant', durationMs: decision.durationMs },
      });
      this.#onLog('info', `schedule "${decision.rule.label}" ${decision.reason}`);
      this.#announceAutostart('schedule', sessionId, profile.name, decision.rule.label);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'E_STOP_CODE_REQUIRED') {
        /*
         * Named rather than lumped in with "could not start", because nobody is
         * at the keyboard to interpret a generic failure and the fix is
         * something the user has to go and do.
         *
         * The occurrence is already marked handled by the time we get here, so
         * this block is skipped for its whole window rather than retried when a
         * code appears. That is a deliberate trade: the alternative is to leave
         * occurrences unconsumed on failure, which is the ordering that lets a
         * session end and immediately restart itself. It can only bite on an
         * install that has never had a stop code set, and it says so.
         */
        this.#onLog(
          'warn',
          `schedule "${decision.rule.label}" did not start: no stop code is set, ` +
            'so this block is skipped for its window. Set one in Settings — a ' +
            'scheduled session with no ordinary way out would leave only the ' +
            '48-hour reset, which is deliberately slow.',
        );
        return;
      }
      this.#onLog(
        'warn',
        `schedule "${decision.rule.label}" could not start: ${err instanceof Error ? err.message : 'unknown'}`,
      );
    }
  }

  /**
   * Tells the window a session started without anyone pressing Start.
   *
   * The snapshot cannot say so — a started session carries an `instant`
   * origin either way — so the notification that a schedule, a sign-in or a
   * wake started one has to come from here, where that is known.
   */
  #announceAutostart(
    trigger: AutostartTrigger,
    sessionId: string,
    profileName: string,
    label: string,
  ): void {
    const snapshot = this.#engine?.state().snapshot;
    if (snapshot === null || snapshot === undefined) return;
    this.#broadcast({
      type: 'autostarted',
      trigger,
      sessionId,
      profileName,
      label,
      endsAtWallClock: snapshot.plannedEndWallClock,
    });
  }

  /**
   * Starts the session the user asked for at sign-in or on waking.
   *
   * Runs on the schedule timer, after the scheduler — so a block that comes
   * due at the same moment wins, and this then finds a session already running
   * and leaves it alone. Asks Windows nothing at all while the setting is off.
   */
  async #runSignInAutostart(): Promise<void> {
    const engine = this.#engine;
    const probe = this.#interactiveSessions;
    const setting = this.#signInAutostart;
    if (engine === null || probe === undefined || !setting.enabled) {
      // Disarmed, so switching it on later starts from a fresh look rather
      // than reading whoever is signed in by then as having just signed in.
      this.#autostartArmed = false;
      return;
    }
    if (this.#autostartBusy) return;
    this.#autostartBusy = true;
    try {
      if (!this.#autostartArmed) {
        this.#autostartWatcher.reset();
        this.#autostartArmed = true;
      }
      const now = (this.#clocks.wallClock ?? systemWallClock).now();
      this.#autostartWatcher.tick(now);
      const sessions = await probe();
      if (sessions === null) return;
      const uptime = this.#clocks.uptime ?? systemUptimeSource;
      const trigger = this.#autostartWatcher.observe({
        sessions,
        uptimeMs: uptime.uptimeSeconds() * 1000,
      });
      if (trigger === null || (trigger === 'wake' && !setting.onWake)) return;

      const when = trigger === 'wake' ? 'on waking' : 'at sign-in';
      if (!setting.daysOfWeek.includes(localStampOf(now).dayOfWeek)) {
        this.#onLog('info', `autostart ${when} skipped — not one of its days`);
        return;
      }
      if (engine.machineState !== 'idle') {
        this.#onLog('info', `autostart ${when} skipped — a session is already running`);
        return;
      }
      const profile = this.#profiles.find((p) => p.id === setting.profileId);
      if (profile === undefined) {
        this.#onLog(
          'warn',
          `autostart ${when} has no profile — it may have been deleted`,
        );
        return;
      }

      try {
        const { sessionId } = await engine.start({
          profileId: profile.id,
          profileName: profile.name,
          policy: profile.policy,
          origin: { kind: 'instant', durationMs: setting.durationMs },
        });
        this.#onLog(
          'info',
          `autostart ${when}: started "${profile.name}" for ${formatSpan(setting.durationMs)}`,
        );
        this.#announceAutostart(trigger, sessionId, profile.name, '');
      } catch (err) {
        const code = (err as { code?: string }).code;
        this.#onLog(
          'warn',
          code === 'E_STOP_CODE_REQUIRED'
            ? `autostart ${when} did not start: no stop code is set. Set one in Settings — ` +
                'a session with no ordinary way out would leave only the 48-hour reset.'
            : `autostart ${when} could not start: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    } finally {
      this.#autostartBusy = false;
    }
  }

  #persistConfig(): void {
    const store = this.#config;
    if (store === null) return;
    const next: PersistedConfig = {
      schemaVersion: 1,
      profiles: this.#profiles,
      schedules: this.#schedules,
      handledOccurrences: this.#scheduler?.handled() ?? this.#handledOccurrences,
      signInAutostart: this.#signInAutostart,
    };
    try {
      store.save(next);
    } catch (err) {
      // A failed write must not take the service down. The in-memory copy is
      // still correct and the next write tries again.
      this.#onLog(
        'warn',
        `could not save profiles: ${err instanceof Error ? err.message : ''}`,
      );
    }
  }

  /**
   * Finished sessions, newest first.
   *
   * Read from the journal on demand rather than held in memory: the journal is
   * the record, and a cached copy is a second thing that can be wrong. A damaged
   * line is skipped by `readJournal`, so a corrupted history loses entries rather
   * than the whole list.
   */
  #history(
    limit: number,
    range: { readonly since?: number; readonly until?: number } = {},
  ): readonly HistoryEntry[] {
    const since = range.since ?? Number.NEGATIVE_INFINITY;
    const until = range.until ?? Number.POSITIVE_INFINITY;
    // Filtered before the limit, so a range is never cut short by sessions
    // outside it — "last month" must not lose its oldest week to this week's.
    return this.#allHistory()
      .filter((e) => e.startedAtWallClock >= since && e.startedAtWallClock < until)
      .slice(0, limit);
  }

  /** Every finished session, most recently ended first. */
  #allHistory(): HistoryEntry[] {
    const out: HistoryEntry[] = [];
    const store = this.#sessions;
    if (store === null) return [];
    for (const line of store.readJournal().entries) {
      const entry = historyEntryOf(line, line.sessionId);
      if (entry !== null) out.push(entry);
    }
    out.sort((a, b) => b.endedAtWallClock - a.endedAtWallClock);
    return out;
  }

  #registerHandlers(server: RpcServer, engine: SessionEngine): void {
    // Reads — always available, including while locked.
    server.handle('state.get', () => engine.state());
    server.handle('blocked.recent', (params) => {
      const limit = readLimit(params);
      return engine.recentBlocked(limit);
    });
    server.handle('history.list', (params) =>
      this.#history(readLimit(params), {
        ...optionalNumber(params, 'sinceWallClock', 'since'),
        ...optionalNumber(params, 'untilWallClock', 'until'),
      }),
    );
    server.handle('stats.weekly', (params) => {
      const week = readNumber(params, 'weekStartWallClock');
      const first = (params as { firstDayOfWeek?: unknown }).firstDayOfWeek;
      return aggregateWeek(
        this.#sessions?.readJournal().entries ?? [],
        // Zero means "this week": the interface asks for the current week before
        // it knows what the service thinks the date is.
        week > 0 ? week : (this.#clocks.wallClock ?? systemWallClock).now(),
        // Anything but the three real choices reads as the default, Monday.
        isFirstDayOfWeek(first) ? first : 1,
      );
    });
    server.handle('stats.range', (params) => {
      const from = readNumber(params, 'fromWallClock');
      const until = readNumber(params, 'untilWallClock');
      if (until <= from) {
        throw new CloakError(
          'E_BAD_REQUEST',
          '"untilWallClock" must be after "fromWallClock".',
        );
      }
      return aggregateRange(this.#allHistory(), from, until);
    });
    // Per-site/per-app time (parity plan phase 13). Read from the store on
    // demand, the same "no cached copy that can drift" reasoning `#history`
    // already uses for the session journal.
    server.handle('activity.topTargets', (params) => {
      const p = params as { kind?: unknown; sinceWallClock?: unknown };
      if (p.kind !== 'site' && p.kind !== 'app') {
        throw new CloakError('E_BAD_REQUEST', '"kind" must be "site" or "app".');
      }
      const entries = this.#activity?.readAll().entries ?? [];
      return topTargets(entries, p.kind, {
        ...optionalNumber(params, 'sinceWallClock', 'sinceWallClock'),
        ...optionalNumber(params, 'untilWallClock', 'untilWallClock'),
        limit: readLimit(params),
      });
    });
    server.handle('activity.search', (params) => {
      const keyword = readString(params, 'keyword');
      const entries = this.#activity?.readAll().entries ?? [];
      return searchActivity(entries, keyword, { limit: readLimit(params) });
    });
    server.handle('activity.export', () => {
      const entries = this.#activity?.readAll().entries ?? [];
      const now = (this.#clocks.wallClock ?? systemWallClock).now();
      return {
        filename: `cloak-activity-${new Date(now).toISOString().slice(0, 10)}.json`,
        contents: `${JSON.stringify({ exportedAtWallClock: now, entries }, null, 2)}\n`,
      };
    });
    server.handle('activity.clear', (params) => {
      const p = params as { beforeWallClock?: unknown };
      const before =
        typeof p.beforeWallClock === 'number' ? p.beforeWallClock : undefined;
      return { deleted: this.#activity?.clear(before) ?? 0 };
    });
    server.handle('policy.preview', (params) => {
      const p = params as { policy?: Policy; samples?: readonly string[] };
      if (p.policy === undefined || !Array.isArray(p.samples)) {
        throw new CloakError('E_BAD_REQUEST', 'A policy and a list of samples.');
      }
      // Capped so a typo in a caller cannot hand the service unbounded work.
      return preview(p.policy, p.samples.slice(0, 200));
    });
    server.handle('profiles.list', () => this.#profiles);
    server.handle('schedules.list', () => this.#schedules);
    server.handle('autostart.get', () => this.#signInAutostart);
    server.handle('settings.stopCode', () => engine.stopCodeStatus());
    server.handle('profiles.export', (params) => {
      const id = readString(params, 'id');
      const profile = this.#profiles.find((p) => p.id === id);
      if (profile === undefined) {
        throw new CloakError('E_NO_PROFILE', 'That profile no longer exists.');
      }
      const slug = profile.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '');
      return {
        filename: `${slug === '' ? 'profile' : slug}.cloak.json`,
        contents: exportProfile(
          profile,
          (this.#clocks.wallClock ?? systemWallClock).now(),
        ),
      };
    });

    // Session control.
    server.handle('session.start', async (params) => {
      const p = params as {
        profileId: string | null;
        policy: Policy;
        origin: SessionOrigin;
      };
      // The name is resolved here, from the id, and is never taken from the
      // request. The service owns the profile list, so it is the only thing that
      // can say what a profile is called — and until this existed every session
      // started by hand was journalled as "Custom" while scheduled ones carried
      // their real name. Nothing noticed, because nothing read the history back.
      const named = this.#profiles.find((x) => x.id === p.profileId);
      return engine.start({
        ...p,
        ...(named === undefined ? {} : { profileName: named.name }),
      });
    });

    // The way out of a failed restore. Never frozen, for the same reason the
    // 48-hour reset is not.
    server.handle('session.recover', async () => {
      await engine.retryRestore();
    });

    /*
     * The guaranteed exit — the 48-hour reset. Never frozen, at any lockdown
     * level, in any state (design rules R1 and R9).
     *
     * Four handlers replaced the eight `unlock.*` ones in parity plan phase 8.4,
     * and the shape of what is gone is worth noticing: there is no reason to
     * type, no phrase to copy, no hold to sit through and no password. Every one
     * of those was a thing that could be failed, and a way out that can be
     * failed is not one. What remains that can be failed is `reset.complete`
     * before the time is up, and the time going up is the entire mechanism.
     */
    server.handle('reset.status', () => this.reset.status());
    server.handle('reset.start', () => {
      const reset = this.reset;
      // `start()` is idempotent and returns the countdown already running, so a
      // double-clicked button cannot restart the clock. Discarding progress
      // would delay the exit, which R9 does not permit even by accident.
      reset.start();
      const status = reset.tick();
      this.#onLog('info', `reset countdown started: ${describeReset(status)}`);
      // Pushed immediately rather than on the next tick: the interface has to
      // show a countdown the instant the button is pressed, or the button reads
      // as having done nothing.
      this.#broadcast({ type: 'state', state: engine.state() });
      return status;
    });
    server.handle('reset.cancel', () => {
      const reset = this.reset;
      reset.cancel();
      this.#onLog('info', 'reset countdown cancelled');
      const status = reset.status();
      this.#broadcast({ type: 'state', state: engine.state() });
      return status;
    });
    server.handle('reset.complete', async () => {
      // Ticked first, so that "is it finished?" is asked of the current time
      // rather than of whenever the last timer happened to fire. Without this a
      // countdown that completed thirty seconds ago would refuse, and the user
      // would be told to keep waiting for time that has already passed.
      const status = this.reset.tick();
      if (status.kind !== 'complete') {
        throw new CloakError(
          'E_RESET_NOT_READY',
          status.kind === 'not-started'
            ? 'No reset countdown is running. Start one first.'
            : `The reset needs ${describeReset(status)}. The wait is the mechanism — ` +
                'it cannot be shortened, by you or by anything else.',
        );
      }
      return { ended: await this.#completeReset() };
    });

    // The everyday door out. Not frozen, for the same reason the reset is not.
    server.handle('stop.submitCode', async (params) => {
      const result = await engine.endWithStopCode(readString(params, 'code'));
      const status = engine.stopCodeStatus();
      return {
        ended: result.kind === 'ended',
        pendingRemainingMs: result.kind === 'armed' ? result.remainingMs : null,
        failedAttempts: status.failedAttempts,
        lockoutRemainingMs: status.lockoutRemainingMs,
      };
    });

    // Breaks. Also not frozen — see `ipc/contract.ts`'s doc comment on
    // `break.start`/`break.end` for why a `'full'`-relief break, which does
    // touch enforcement, still belongs off `FROZEN_WHILE_LOCKED`.
    server.handle('break.start', (params) =>
      engine.startBreak(readNumber(params, 'durationMs')),
    );
    server.handle('break.end', () => engine.endBreak());
    server.handle('break.confirmGate', (params) =>
      engine.confirmBreakGate(readOptionalString(params, 'text')),
    );

    // Configuration. The server refuses these itself while locked, from
    // FROZEN_WHILE_LOCKED — which is what stops a stop code being set from
    // inside the session it would end.
    server.handle('settings.setStopCode', (params) => {
      engine.setStopCode(readString(params, 'code'), readStopCodeKind(params));
    });
    server.handle('settings.clearStopCode', (params) => {
      engine.clearStopCode(readString(params, 'code'));
    });

    // Profiles and schedules. Frozen while locked like every other configuration
    // change — a running session enforces a frozen copy of its policy, so editing
    // the profile behind it could not weaken it anyway, but a half-applied edit
    // the user cannot see the effect of is worse than a refusal (design rule R5).
    server.handle('profiles.save', (params) => {
      const { profile } = params as { profile: Profile };
      if (typeof profile?.id !== 'string' || profile.id === '') {
        throw new CloakError('E_BAD_REQUEST', 'A profile needs an id.');
      }
      // The same gate a policy goes through at session start. Saving an invalid
      // profile would move the failure to the moment the user tries to focus.
      assertPolicyValid(profile.policy);
      const index = this.#profiles.findIndex((p) => p.id === profile.id);
      // `builtIn` is taken from what is already stored, never from the request:
      // the four seeded profiles stay undeletable and nothing else can claim to be.
      const builtIn = index === -1 ? false : (this.#profiles[index]?.builtIn ?? false);
      const saved: Profile = { ...profile, builtIn };
      if (index === -1) this.#profiles.push(saved);
      else this.#profiles[index] = saved;
      this.#persistConfig();
    });

    server.handle('profiles.delete', (params) => {
      const id = readString(params, 'id');
      const profile = this.#profiles.find((p) => p.id === id);
      if (profile === undefined) return;
      if (profile.builtIn) {
        throw new CloakError(
          'E_BUILTIN_PROFILE',
          `"${profile.name}" is a built-in profile. It can be edited, but not deleted — ` +
            `so the profile list is never empty.`,
        );
      }
      this.#profiles = this.#profiles.filter((p) => p.id !== id);
      // Schedules pointing at a profile that no longer exists would fire, find
      // nothing, and log a warning every time their window opened. Disabled
      // rather than deleted, so the user can repoint them at another profile.
      this.#schedules = this.#schedules.map((r) =>
        r.profileId === id ? { ...r, enabled: false } : r,
      );
      // The same for the sign-in autostart, for the same reason.
      if (this.#signInAutostart.profileId === id) {
        this.#signInAutostart = { ...this.#signInAutostart, enabled: false };
      }
      this.#persistConfig();
    });

    server.handle('autostart.save', (params) => {
      const autostart = parseSignInAutostart(
        (params as { autostart?: unknown } | undefined)?.autostart,
      );
      if (autostart === null) {
        throw new CloakError('E_BAD_REQUEST', 'An autostart setting is required.');
      }
      const issues = [...validateSignInAutostart(autostart)];
      if (
        autostart.enabled &&
        !this.#profiles.some((p) => p.id === autostart.profileId)
      ) {
        issues.push({ field: 'profileId', message: 'That profile does not exist.' });
      }
      if (issues.length > 0) {
        throw new CloakError(
          'E_INVALID_AUTOSTART',
          issues.map((i) => `${i.field}: ${i.message}`).join('; '),
        );
      }
      this.#signInAutostart = autostart;
      // A fresh look next tick, so saving never reads as a sign-in happening now.
      this.#autostartArmed = false;
      this.#persistConfig();
    });

    server.handle('schedules.save', (params) => {
      const { rule } = params as { rule: ScheduleRule };
      if (typeof rule?.id !== 'string' || rule.id === '') {
        throw new CloakError('E_BAD_REQUEST', 'A schedule needs an id.');
      }
      const issues = validateSchedule(rule);
      if (issues.length > 0) {
        throw new CloakError(
          'E_INVALID_SCHEDULE',
          issues.map((i) => `${i.field}: ${i.message}`).join('; '),
        );
      }
      const index = this.#schedules.findIndex((r) => r.id === rule.id);
      if (index === -1) this.#schedules.push(rule);
      else this.#schedules[index] = rule;
      this.#persistConfig();
    });

    server.handle('profiles.import', (params) => {
      const contents = readString(params, 'contents');
      // Parsed and validated here, never in the renderer: an import is arbitrary
      // text that will be used to lock down a machine.
      const imported = importProfile(contents);
      const now = (this.#clocks.wallClock ?? systemWallClock).now();
      // Always a copy. Importing a profile you already have should give you a
      // second one to compare against, not silently overwrite the rules you have
      // been using — there is no undo for that.
      const profile = asCopyOf(
        imported,
        uniqueName(
          imported.name,
          this.#profiles.map((p) => p.name),
        ),
        now,
      );
      this.#profiles.push(profile);
      this.#persistConfig();
      return { profile };
    });

    server.handle('schedules.delete', (params) => {
      const id = readString(params, 'id');
      this.#schedules = this.#schedules.filter((r) => r.id !== id);
      this.#persistConfig();
    });
  }
}

/**
 * A countdown in words, for a log line and for a refusal message.
 *
 * Hours and minutes rather than milliseconds, because both readers are people:
 * one reading a service log after the fact, one being told why the reset will
 * not complete yet. "1727999ms remaining" answers neither question.
 */
function describeReset(status: ResetStatus): string {
  if (status.kind === 'not-started') return 'no countdown';
  const { remainingMs, durationMs } = status.progress;
  if (remainingMs <= 0) return `complete (${formatSpan(durationMs)} credited)`;
  return `${formatSpan(remainingMs)} more of credited time`;
}

function formatSpan(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${String(minutes)} min`;
  if (minutes === 0) return `${String(hours)} h`;
  return `${String(hours)} h ${String(minutes)} min`;
}

function readString(params: unknown, key: string): string {
  if (params === null || typeof params !== 'object' || !(key in params)) {
    throw new CloakError('E_BAD_REQUEST', `"${key}" is required.`);
  }
  const value = (params as Record<string, unknown>)[key];
  if (typeof value !== 'string') {
    throw new CloakError('E_BAD_REQUEST', `"${key}" must be text.`);
  }
  return value;
}

/**
 * An optional finite number, spread into an options object under `as` —
 * present when the caller sent one, absent otherwise, never `undefined`.
 */
function optionalNumber<K extends string>(
  params: unknown,
  key: string,
  as: K,
): Partial<Record<K, number>> {
  if (params === null || typeof params !== 'object') return {};
  const value = (params as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isFinite(value)
    ? ({ [as]: value } as Partial<Record<K, number>>)
    : {};
}

function readNumber(params: unknown, key: string): number {
  if (params === null || typeof params !== 'object' || !(key in params)) {
    throw new CloakError('E_BAD_REQUEST', `"${key}" is required.`);
  }
  const value = (params as Record<string, unknown>)[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new CloakError('E_BAD_REQUEST', `"${key}" must be a number.`);
  }
  return value;
}

/** Like `readString`, but the field is allowed to be absent — `break.confirmGate`'s `text`. */
function readOptionalString(params: unknown, key: string): string | undefined {
  if (params === null || typeof params !== 'object' || !(key in params)) {
    return undefined;
  }
  const value = (params as Record<string, unknown>)[key];
  if (typeof value !== 'string') {
    throw new CloakError('E_BAD_REQUEST', `"${key}" must be text.`);
  }
  return value;
}

function readStopCodeKind(params: unknown): StopCodeKind {
  const raw = readString(params, 'kind');
  const kind = STOP_CODE_KINDS.find((k) => k === raw);
  if (kind === undefined) {
    throw new CloakError('E_BAD_REQUEST', `"${raw}" is not a kind of stop code.`);
  }
  return kind;
}

function readLimit(params: unknown): number {
  if (params !== null && typeof params === 'object' && 'limit' in params) {
    const raw = (params as { limit?: unknown }).limit;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return Math.max(1, Math.min(500, Math.floor(raw)));
    }
  }
  return 50;
}

export type { BlockedAttempt };
