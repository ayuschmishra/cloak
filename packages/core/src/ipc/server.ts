import { createServer, type Server, type Socket } from 'node:net';
import { unlinkSync } from 'node:fs';
import {
  CloakError,
  IPC_PROTOCOL_VERSION,
  SessionFrozenError,
  isFrozenWhileLocked,
  type CoreEvent,
  type RequestName,
} from '@cloak/shared';
import { FrameReader, writeFrame, type Frame } from './transport.js';
import { NonceRegistry, verifyAuth } from './auth.js';
import { monotonicNowMs } from './monotonic-now.js';

/**
 * The RPC server.
 *
 * Two things here are load-bearing:
 *
 *  1. **Nothing is answered before authentication.** An unauthenticated peer
 *     learns nothing at all — not the protocol version it got wrong, not whether
 *     a session is running. It gets a challenge and, on failure, a closed socket.
 *
 *  2. **The frozen-session check is here, not in the handlers.** Every weakening
 *     request is refused at the door while a session is locked, so a handler
 *     added later cannot forget to check. There is no administrator flag and no
 *     override parameter — design rule R5.
 */

export type Handler = (params: unknown) => unknown;

export interface RpcServerOptions {
  readonly endpoint: string;
  readonly secret: Buffer;
  /** Consulted per request; the answer changes as the session does. */
  readonly isLocked: () => boolean;
  readonly now?: (() => number) | undefined;
  readonly onLog?: ((level: 'info' | 'warn', message: string) => void) | undefined;
}

interface Connection {
  readonly socket: Socket;
  nonce: string;
  authenticated: boolean;
}

export class RpcServer {
  readonly #handlers = new Map<RequestName, Handler>();
  readonly #connections = new Set<Connection>();
  readonly #nonces: NonceRegistry;
  readonly #options: RpcServerOptions;
  #server: Server | null = null;

  /** Counters the health check and the tests read. */
  readonly stats = { accepted: 0, rejected: 0, requests: 0, refusedFrozen: 0 };

  constructor(options: RpcServerOptions) {
    this.#options = options;
    // Nonce lifetime is elapsed time, so it is measured monotonically: a nonce
    // must not expire early — or late — because the clock was changed.
    this.#nonces = new NonceRegistry(options.now ?? monotonicNowMs);
  }

  handle(method: RequestName, handler: Handler): void {
    this.#handlers.set(method, handler);
  }

  async listen(): Promise<void> {
    // A socket file left by a crashed run would make bind fail; named pipes have
    // no such residue, so this is unix-only housekeeping.
    if (process.platform !== 'win32') {
      try {
        unlinkSync(this.#options.endpoint);
      } catch {
        /* nothing to clean up */
      }
    }

    const server = createServer((socket) => this.#onConnection(socket));
    this.#server = server;

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.#options.endpoint, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    for (const c of this.#connections) c.socket.destroy();
    this.#connections.clear();
    const server = this.#server;
    if (server === null) return;
    this.#server = null;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Pushes an event to every authenticated client. */
  broadcast(event: CoreEvent): void {
    for (const c of this.#connections) {
      if (c.authenticated) writeFrame(c.socket, { id: null, event });
    }
  }

  get connectionCount(): number {
    return [...this.#connections].filter((c) => c.authenticated).length;
  }

  #log(level: 'info' | 'warn', message: string): void {
    this.#options.onLog?.(level, message);
  }

  #onConnection(socket: Socket): void {
    const connection: Connection = {
      socket,
      nonce: this.#nonces.issue(),
      authenticated: false,
    };
    this.#connections.add(connection);

    const reject = (reason: string): void => {
      this.stats.rejected++;
      this.#log('warn', `connection rejected: ${reason}`);
      // No detail on the wire: a peer that fails the handshake is told nothing
      // it could use to probe for a better guess.
      socket.destroy();
    };

    const reader = new FrameReader(
      (frame) => {
        void this.#onFrame(connection, frame, reject);
      },
      (err) => reject(err.message),
    );

    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => reader.push(chunk));
    socket.on('error', () => this.#connections.delete(connection));
    socket.on('close', () => this.#connections.delete(connection));

    // Abandon a connection that never completes the handshake.
    const timer = setTimeout(() => {
      if (!connection.authenticated) reject('handshake timed out');
    }, 10_000);
    timer.unref?.();
    socket.on('close', () => clearTimeout(timer));

    writeFrame(socket, {
      type: 'challenge',
      nonce: connection.nonce,
      protocolVersion: IPC_PROTOCOL_VERSION,
    });
  }

  async #onFrame(
    connection: Connection,
    frame: Frame,
    reject: (reason: string) => void,
  ): Promise<void> {
    if (!connection.authenticated) {
      const result = verifyAuth(
        frame,
        this.#nonces,
        this.#options.secret,
        IPC_PROTOCOL_VERSION,
        connection.nonce,
      );
      if (!result.ok) {
        reject(result.failure ?? 'authentication failed');
        return;
      }
      connection.authenticated = true;
      this.stats.accepted++;
      writeFrame(connection.socket, { type: 'ready' });
      return;
    }

    await this.#onRequest(connection, frame);
  }

  async #onRequest(connection: Connection, frame: Frame): Promise<void> {
    const id = typeof frame['id'] === 'string' ? frame['id'] : null;
    const method = frame['method'];
    if (id === null || typeof method !== 'string') {
      writeFrame(connection.socket, {
        id,
        ok: false,
        error: { code: 'E_BAD_REQUEST', message: 'A request needs an id and a method.' },
      });
      return;
    }

    this.stats.requests++;
    const name = method as RequestName;

    // The authority check. Unconditional, and ahead of every handler so one
    // added later cannot forget it.
    if (isFrozenWhileLocked(name) && this.#options.isLocked()) {
      this.stats.refusedFrozen++;
      const err = new SessionFrozenError(name);
      writeFrame(connection.socket, {
        id,
        ok: false,
        error: { code: err.code, message: err.message },
      });
      return;
    }

    const handler = this.#handlers.get(name);
    if (handler === undefined) {
      writeFrame(connection.socket, {
        id,
        ok: false,
        error: { code: 'E_UNKNOWN_METHOD', message: `No such method: ${method}` },
      });
      return;
    }

    try {
      const result = await handler(frame['params']);
      writeFrame(connection.socket, { id, ok: true, result: result ?? null });
    } catch (err) {
      const code = err instanceof CloakError ? err.code : 'E_INTERNAL';
      const message =
        err instanceof Error ? err.message : 'The service failed to respond.';
      this.#log('warn', `${method} failed: ${message}`);
      writeFrame(connection.socket, { id, ok: false, error: { code, message } });
    }
  }
}
