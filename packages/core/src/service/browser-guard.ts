import type { CommandRunner } from '../enforce/ports.js';
import { parseTasklist, type RunningProcess } from '../enforce/process.js';
import { UNSUPPORTED_BROWSER_EXECUTABLES } from '../enforce/blocklist.js';

/**
 * The escalation ladder's second stage (parity plan phase 11b): closing a
 * browser the hosts layer alone could not make safe.
 *
 * ## Why this is rate-limited and the hosts layer is not
 *
 * Sinking a hosts entry has no failure mode worth guarding against — it is
 * silent, reversible, and costs the browser nothing it was using. Closing a
 * browser is a real action with a real cost: open tabs, an upload in
 * progress, a form half-filled. Doing that in a loop against a browser the
 * user keeps reopening is a worse experience than the gap it exists to
 * close, and a bug in Cloak's own heartbeat should not be able to turn into
 * one. So: never a repeat kill inside one minute, never more than three in a
 * session, and after that the hosts layer holds the line alone —
 * `PROTECTION_DEGRADED`-style reporting explains why, rather than the
 * session pretending the gap is closed.
 *
 * ## What decides *whether* to close, versus what this does
 *
 * This class only knows how to find named processes and close them politely
 * then forcibly, exactly like `ProcessEnforcer` already does for blocked
 * applications. *Which* executables belong in `targets` — the supported
 * browsers when the heartbeat itself has gone quiet, the unsupported ones
 * when one is simply open — is `SessionEngine`'s call, computed from
 * `youtube-guard.ts`'s `filterStatus`/`websiteFilterStatus`.
 */

export const KILL_COOLDOWN_MS = 60_000;
export const MAX_KILLS_PER_SESSION = 3;

export interface KillDecision {
  readonly allowed: boolean;
  /** The budget is spent — the hosts layer holds the line from here on. */
  readonly degraded: boolean;
}

/** The rate limit itself, pure and separately testable from the process work. */
export class BrowserKillGuard {
  #timestamps: number[] = [];

  /** Would a kill right now be allowed? Does not record anything. */
  peek(nowMonotonic: number): KillDecision {
    if (this.#timestamps.length >= MAX_KILLS_PER_SESSION) {
      return { allowed: false, degraded: true };
    }
    const last = this.#timestamps.at(-1);
    if (last !== undefined && nowMonotonic - last < KILL_COOLDOWN_MS) {
      return { allowed: false, degraded: false };
    }
    return { allowed: true, degraded: false };
  }

  /** Records a kill that actually happened. */
  recordKill(nowMonotonic: number): void {
    this.#timestamps.push(nowMonotonic);
  }

  get killCount(): number {
    return this.#timestamps.length;
  }

  get degraded(): boolean {
    return this.#timestamps.length >= MAX_KILLS_PER_SESSION;
  }

  /** A new session is a new budget. */
  reset(): void {
    this.#timestamps = [];
  }
}

export interface BrowserGuardOptions {
  readonly runner: CommandRunner;
  /** How long a process gets to close itself before it is forced. */
  readonly graceMs?: number | undefined;
  readonly onKilled?:
    ((executables: readonly string[], reason: string) => void) | undefined;
}

export class BrowserGuard {
  readonly #runner: CommandRunner;
  readonly #graceMs: number;
  readonly #onKilled: (executables: readonly string[], reason: string) => void;
  readonly #kill = new BrowserKillGuard();
  /** PIDs already asked to close, and when — same shape as `ProcessEnforcer`'s. */
  readonly #asked = new Map<number, number>();

  constructor(options: BrowserGuardOptions) {
    this.#runner = options.runner;
    this.#graceMs = options.graceMs ?? 5_000;
    this.#onKilled = options.onKilled ?? ((): void => undefined);
  }

  get killCount(): number {
    return this.#kill.killCount;
  }

  get degraded(): boolean {
    return this.#kill.degraded;
  }

  /** A new session starts with a full budget and no pending asks. */
  reset(): void {
    this.#kill.reset();
    this.#asked.clear();
  }

  /**
   * One pass. Call on the same cadence as `SessionEngine.checkHealth` (~10s).
   *
   * `targets` is which executable basenames (lower case) should be closed
   * right now — empty means nothing needs closing, which also clears any
   * processes this guard was mid-way through asking (a gap that closed on
   * its own, or one already handled another way, should not be force-killed
   * on the next tick for no reason).
   */
  async sweep(
    targets: readonly string[],
    nowMonotonic: number,
    reason: string,
  ): Promise<readonly RunningProcess[]> {
    if (targets.length === 0) {
      this.#asked.clear();
      return [];
    }

    const running = await this.#list();
    const matches = running.filter((p) => targets.includes(p.name.toLowerCase()));
    if (matches.length === 0) {
      this.#asked.clear();
      return [];
    }

    const decision = this.#kill.peek(nowMonotonic);
    if (!decision.allowed) return [];

    const killedNow: RunningProcess[] = [];
    for (const proc of matches) {
      const askedAt = this.#asked.get(proc.pid);
      if (askedAt === undefined) {
        this.#asked.set(proc.pid, nowMonotonic);
        await this.#runner.run('taskkill', ['/PID', String(proc.pid)]);
        continue;
      }
      if (nowMonotonic - askedAt >= this.#graceMs) {
        await this.#runner.run('taskkill', ['/PID', String(proc.pid), '/F']);
        this.#asked.delete(proc.pid);
        killedNow.push(proc);
      }
    }

    if (killedNow.length > 0) {
      this.#kill.recordKill(nowMonotonic);
      this.#onKilled([...new Set(killedNow.map((p) => p.name))], reason);
    }
    return killedNow;
  }

  /**
   * Is a browser Cloak's extension cannot run in currently open?
   *
   * Its own method rather than folded into `sweep`, because `SessionEngine`
   * needs the answer to compute `websiteFilterStatus` — which feeds the
   * protection panel and the re-plan decision — a step before it ever knows
   * whether closing anything is warranted. Same process listing either way;
   * `daemon.ts` calls this once per health tick and caches the answer for
   * `SessionEngine`'s synchronous accessor to read.
   */
  async isUnsupportedBrowserRunning(): Promise<boolean> {
    const running = await this.#list();
    return running.some((p) =>
      UNSUPPORTED_BROWSER_EXECUTABLES.includes(p.name.toLowerCase()),
    );
  }

  async #list(): Promise<readonly RunningProcess[]> {
    const result = await this.#runner.run('tasklist', ['/FO', 'CSV', '/NH']);
    return parseTasklist(result.stdout);
  }
}
