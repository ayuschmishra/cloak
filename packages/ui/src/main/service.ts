import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  RpcClient,
  defaultDataDir,
  defaultEndpoint,
  ipcSecretPath,
  readIpcSecret,
} from '@cloak/core/client';
import type { CoreEvent, RequestName } from '@cloak/shared';

/**
 * The application's connection to the Cloak service.
 *
 * Two rules shape everything here, and they are the same rule seen from two
 * sides.
 *
 * **The service is not ours to own.** The window does not start the session, does
 * not hold it, and must not be able to end it by closing. So this connects to a
 * service that is already running wherever one is, and where it has to start one
 * — development, where nothing has registered a Windows service — it starts it
 * **detached**, so the core keeps running after Electron exits. Ayush closing the
 * window mid-session has to leave the session locked, and a child process dies
 * with its parent.
 *
 * **A service that goes away is not a broken application.** The watchdog restarts
 * the core; a Windows service can be stopped and started; a machine wakes from
 * sleep with the pipe gone. Every one of those has to end with the window
 * reconnecting on its own, because the alternative is a user staring at a dead
 * interface while a session they cannot see runs on.
 */

export type ConnectionState = 'connecting' | 'connected' | 'unavailable';

export interface ServiceLinkOptions {
  readonly dataDir?: string | undefined;
  readonly endpoint?: string | undefined;
  /**
   * Start a core if none is listening. True in development only: in production
   * the service is registered with Windows and starting a second one would give
   * the machine two things convinced they own the hosts file.
   */
  readonly mayStart?: boolean | undefined;
  /** Where the built core lives, when this is allowed to start one. */
  readonly corePath?: string | undefined;
  readonly onEvent?: ((event: CoreEvent) => void) | undefined;
  readonly onConnection?:
    ((state: ConnectionState, detail: string | null) => void) | undefined;
  readonly onLog?: ((message: string) => void) | undefined;
  /** Overridable so tests do not wait real seconds. */
  readonly retryMs?: number | undefined;
}

const RETRY_MS = 2_000;
/** Long enough for a cold core to open its pipe, short enough to feel broken if it never does. */
const START_GRACE_MS = 8_000;

export class ServiceLink {
  readonly #dataDir: string;
  readonly #endpoint: string;
  readonly #mayStart: boolean;
  readonly #corePath: string | undefined;
  readonly #onEvent: (event: CoreEvent) => void;
  readonly #onConnection: (state: ConnectionState, detail: string | null) => void;
  readonly #onLog: (message: string) => void;
  readonly #retryMs: number;

  #client: RpcClient | null = null;
  #state: ConnectionState = 'connecting';
  #detail: string | null = null;
  #timer: NodeJS.Timeout | null = null;
  #stopped = false;
  #startAttempted = false;
  #startedPid: number | null = null;

  constructor(options: ServiceLinkOptions = {}) {
    // The environment wins, so a development run can keep its data and its pipe
    // separate from an installed service. Without that, running the app from the
    // repository would need administrator rights just to create
    // C:\\ProgramData\\Cloak, and a dev core would answer on the same pipe as a
    // real one — two services convinced they own the same machine.
    this.#dataDir = options.dataDir ?? process.env['CLOAK_DATA_DIR'] ?? defaultDataDir();
    const fromEnv = process.env['CLOAK_ENDPOINT'];
    this.#endpoint =
      options.endpoint ??
      (fromEnv !== undefined && fromEnv !== '' ? fromEnv : defaultEndpoint());
    this.#mayStart = options.mayStart ?? false;
    this.#corePath = options.corePath;
    this.#onEvent = options.onEvent ?? (() => undefined);
    this.#onConnection = options.onConnection ?? (() => undefined);
    this.#onLog = options.onLog ?? (() => undefined);
    this.#retryMs = options.retryMs ?? RETRY_MS;
  }

  get state(): ConnectionState {
    return this.#state;
  }

  get detail(): string | null {
    return this.#detail;
  }

  get connected(): boolean {
    return this.#state === 'connected' && this.#client !== null;
  }

  /**
   * The process id of a core this link started, if it started one.
   *
   * Diagnostic only, and never used to stop it. The service owns the session;
   * a window that could kill it would be a window that can end a session by
   * closing, which is the thing design rule R8 forbids. It is here so a log line
   * can name the process, and so the transport check can clean up after itself
   * rather than leaving a detached service running on the machine.
   */
  get startedCorePid(): number | null {
    return this.#startedPid;
  }

  /** Begins connecting, and keeps trying until `stop()`. Never rejects. */
  start(): void {
    this.#stopped = false;
    void this.#attempt();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#client?.close();
    this.#client = null;
    // Deliberately not stopping the core. It owns the session; this owns a window.
  }

  /**
   * Sends a request to the service.
   *
   * Throws when there is no connection, with the reason rather than a generic
   * failure — "the Cloak service is not running" and "the service refused this"
   * are different problems and the interface has to be able to say which.
   */
  async request(method: RequestName, params: unknown): Promise<unknown> {
    const client = this.#client;
    if (client === null || !client.connected) {
      throw Object.assign(
        new Error(this.#detail ?? 'The Cloak service is not connected.'),
        { code: 'E_NO_SERVICE' },
      );
    }
    return client.request(method as never, params as never);
  }

  #setState(state: ConnectionState, detail: string | null): void {
    if (this.#state === state && this.#detail === detail) return;
    this.#state = state;
    this.#detail = detail;
    this.#onConnection(state, detail);
  }

  async #attempt(): Promise<void> {
    if (this.#stopped) return;

    const secret = await readIpcSecret(this.#dataDir);
    if (secret === null) {
      // No key means no service has ever run here. Starting one is the fix in
      // development; in production it means the install did not finish.
      if (this.#mayStart && !this.#startAttempted) {
        this.#startCore();
        this.#retry();
        return;
      }
      this.#setState(
        'unavailable',
        `The Cloak service has not been set up on this machine — no key at ${ipcSecretPath(this.#dataDir)}.`,
      );
      this.#retry();
      return;
    }

    let dropped = false;
    const client: RpcClient = new RpcClient({
      endpoint: this.#endpoint,
      secret,
      connectTimeoutMs: 3_000,
      /*
       * 10s was too tight once phase 9 landed. `session.start` runs every
       * enforcer's apply() as one blocking RPC — hosts, firewall, DNS,
       * process, and now hardening, which adds a `secedit /export` and a
       * SID-resolution `powershell` call, both real subprocess spawns. On a
       * real machine that pushed the whole chain within reach of the old
       * timeout: a check script hitting exactly this during phase 9's build
       * ended a real apply() mid-flight and left an orphaned hosts-file block
       * behind, discovered and fixed the same day. One client-wide timeout
       * has to cover the slowest call this makes, which is this one.
       */
      requestTimeoutMs: 30_000,
      onClose: () => {
        // Fires only for a connection that was established, so this is a real
        // disconnection and not a first attempt that failed.
        if (dropped || this.#stopped || this.#client !== client) return;
        dropped = true;
        this.#onLog('the service closed the connection — reconnecting');
        this.#client = null;
        this.#setState('connecting', 'Reconnecting to the Cloak service…');
        this.#retry();
      },
    });
    client.subscribe((event) => this.#onEvent(event));

    try {
      await client.connect();
    } catch (err) {
      client.close();
      if (this.#mayStart && !this.#startAttempted) {
        this.#startCore();
        this.#retry();
        return;
      }
      this.#setState(
        'unavailable',
        `The Cloak service is not running: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.#retry();
      return;
    }

    this.#client = client;
    this.#startAttempted = false;
    this.#setState('connected', null);
    this.#onLog(`connected to the service on ${this.#endpoint}`);
  }

  #retry(): void {
    if (this.#stopped || this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#attempt();
    }, this.#retryMs);
    this.#timer.unref?.();
  }

  /**
   * Starts a core, detached.
   *
   * `detached: true` plus `unref()` is the whole point: the child gets its own
   * process group and is not waited on, so quitting Electron leaves it running.
   * A session must not end because a window closed — that is design rule R8, and
   * a normal child process would break it silently the first time Ayush closed
   * the app mid-session.
   */
  #startCore(): void {
    this.#startAttempted = true;
    const corePath = this.#corePath;
    if (corePath === undefined || !existsSync(corePath)) {
      this.#setState(
        'unavailable',
        `The Cloak service is not running, and there is no built core at ${corePath ?? '(unset)'}.`,
      );
      return;
    }

    this.#onLog(`starting the service: ${corePath}`);
    try {
      const child = spawn(
        process.execPath,
        [corePath, `--data-dir=${this.#dataDir}`, `--endpoint=${this.#endpoint}`],
        {
          detached: true,
          stdio: 'ignore',
          // ELECTRON_RUN_AS_NODE: process.execPath is Electron here, and Electron
          // runs a script as plain Node only when told to. Without it the core
          // would boot a second Electron app instead of the service.
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        },
      );
      child.unref();
      this.#startedPid = child.pid ?? null;
      this.#onLog(`the service started as pid ${String(child.pid ?? '?')}`);
      this.#setState('connecting', 'Starting the Cloak service…');
      setTimeout(() => {
        if (this.#state !== 'connected') this.#startAttempted = false;
      }, START_GRACE_MS).unref?.();
    } catch (err) {
      this.#setState(
        'unavailable',
        `Could not start the Cloak service: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}

/**
 * Finds the built core service.
 *
 * Searched for rather than computed from a fixed number of `..` segments,
 * because the answer differs between `electron-vite dev` (`packages/ui/out/main`),
 * a production build, and anything electron-builder decides to do with the
 * layout. A hardcoded path is right in exactly one of those and silently wrong in
 * the others, and "silently wrong" here means the app reports the service as
 * missing while the file is sitting two directories away.
 */
export function coreEntryPoint(
  isPackaged: boolean,
  startDir: string,
  exists: (p: string) => boolean = existsSync,
): string | undefined {
  const candidates: string[] = [];

  // `resourcesPath` exists only inside Electron. Read defensively so this module
  // stays runnable — and testable — as plain Node, which is what lets
  // check-transport.mjs exercise it against a real service without a display.
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  if (isPackaged && resources !== undefined) {
    candidates.push(join(resources, 'core', 'service', 'main.js'));
    candidates.push(join(resources, 'app.asar.unpacked', 'core', 'main.js'));
  }

  // Walk up looking for the workspace, then into the built core.
  let dir = startDir;
  for (let i = 0; i < 8; i++) {
    candidates.push(
      join(dir, 'packages', 'core', 'dist', 'service', 'main.js'),
      join(dir, 'core', 'dist', 'service', 'main.js'),
    );
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }

  return candidates.find((c) => exists(c));
}
