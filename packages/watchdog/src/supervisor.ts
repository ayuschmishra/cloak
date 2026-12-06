import { spawn, type ChildProcess } from 'node:child_process';

function monotonicNowMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n);
}

/**
 * Keeps a process alive.
 *
 * Used both ways round: the watchdog supervises the core, and the core
 * supervises the watchdog. Killing either one alone is therefore not enough to
 * end a session — design rule R8.
 *
 * The restart policy is the interesting part. Restarting instantly and forever
 * turns a genuine crash-on-startup bug into a machine that pegs a CPU core and
 * fills the disk with logs. So: exponential backoff between attempts, and a
 * breaker that gives up after enough failures inside a short window. Giving up
 * is loud — it surfaces as `crash-looping`, which the service reports as degraded
 * protection rather than pretending everything is fine.
 */

export type SupervisorState = 'stopped' | 'running' | 'restarting' | 'crash-looping';

export interface SupervisorOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly name: string;
  /** Delay before the first restart. Doubles each consecutive failure. */
  readonly baseBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  /** Consecutive failures inside `crashWindowMs` before the breaker trips. */
  readonly maxRestarts?: number | undefined;
  readonly crashWindowMs?: number | undefined;
  /** Running this long counts as a healthy start and resets the backoff. */
  readonly healthyAfterMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly setTimer?:
    ((fn: () => void, ms: number) => NodeJS.Timeout | number) | undefined;
  readonly clearTimer?: ((handle: NodeJS.Timeout | number) => void) | undefined;
  readonly onLog?: ((level: 'info' | 'warn', message: string) => void) | undefined;
  readonly onStateChange?: ((state: SupervisorState) => void) | undefined;
  /** Test seam: spawn a fake child instead of a real process. */
  readonly spawnFn?:
    ((command: string, args: readonly string[]) => ChildProcess) | undefined;
}

export class Supervisor {
  #child: ChildProcess | null = null;
  #state: SupervisorState = 'stopped';
  #consecutiveFailures = 0;
  #failureTimes: number[] = [];
  #timer: NodeJS.Timeout | number | null = null;
  #stopping = false;
  #startedAt = 0;

  readonly restarts: { at: number; reason: string }[] = [];

  constructor(private readonly options: SupervisorOptions) {}

  get state(): SupervisorState {
    return this.#state;
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  get running(): boolean {
    return this.#state === 'running';
  }

  start(): void {
    this.#stopping = false;
    this.#spawn();
  }

  /** Deliberate shutdown. Does not count as a failure and does not restart. */
  stop(): void {
    this.#stopping = true;
    if (this.#timer !== null) {
      (this.options.clearTimer ?? clearTimeout)(this.#timer);
      this.#timer = null;
    }
    this.#child?.kill();
    this.#child = null;
    this.#setState('stopped');
  }

  /** Clears the breaker after a human has dealt with whatever was wrong. */
  reset(): void {
    this.#consecutiveFailures = 0;
    this.#failureTimes = [];
    if (this.#state === 'crash-looping') this.#setState('stopped');
  }

  #now(): number {
    // Backoff and the crash window are elapsed times. Reading them from the wall
    // clock would let a clock change either trip the breaker instantly or hide a
    // genuine crash loop. hrtime is used directly so the watchdog stays free of
    // any dependency on the session packages.
    return (this.options.now ?? monotonicNowMs)();
  }

  #setState(state: SupervisorState): void {
    if (this.#state === state) return;
    this.#state = state;
    this.options.onStateChange?.(state);
  }

  #log(level: 'info' | 'warn', message: string): void {
    this.options.onLog?.(level, `[${this.options.name}] ${message}`);
  }

  #spawn(): void {
    const spawnFn =
      this.options.spawnFn ??
      ((command: string, args: readonly string[]): ChildProcess =>
        spawn(command, [...args], { stdio: 'ignore', detached: false }));

    this.#startedAt = this.#now();
    const child = spawnFn(this.options.command, this.options.args);
    this.#child = child;
    this.#setState('running');
    this.#log('info', `started (pid ${String(child.pid ?? 0)})`);

    child.once('exit', (code, signal) => {
      this.#child = null;
      if (this.#stopping) {
        this.#setState('stopped');
        return;
      }
      const reason =
        signal !== null ? `killed by ${signal}` : `exited with code ${String(code ?? 0)}`;
      this.#onUnexpectedExit(reason);
    });

    child.once('error', (err) => {
      this.#child = null;
      if (this.#stopping) return;
      this.#onUnexpectedExit(err.message);
    });
  }

  #onUnexpectedExit(reason: string): void {
    const now = this.#now();
    const healthyAfter = this.options.healthyAfterMs ?? 30_000;

    // A process that ran for a good while and then died is a one-off, not a loop.
    if (now - this.#startedAt >= healthyAfter) {
      this.#consecutiveFailures = 0;
      this.#failureTimes = [];
    }

    this.#consecutiveFailures++;
    this.#failureTimes.push(now);
    const window = this.options.crashWindowMs ?? 60_000;
    this.#failureTimes = this.#failureTimes.filter((t) => now - t <= window);

    this.restarts.push({ at: now, reason });
    this.#log('warn', `${reason} — restarting`);

    const maxRestarts = this.options.maxRestarts ?? 5;
    if (this.#failureTimes.length > maxRestarts) {
      // Loud, not silent. The service reports this as degraded protection.
      this.#log(
        'warn',
        `gave up after ${String(this.#failureTimes.length)} failures in ${String(
          Math.round(window / 1000),
        )}s`,
      );
      this.#setState('crash-looping');
      return;
    }

    const base = this.options.baseBackoffMs ?? 500;
    const max = this.options.maxBackoffMs ?? 30_000;
    const delay = Math.min(max, base * 2 ** (this.#consecutiveFailures - 1));

    this.#setState('restarting');
    this.#timer = (this.options.setTimer ?? setTimeout)(() => {
      this.#timer = null;
      if (!this.#stopping) this.#spawn();
    }, delay);
  }
}
