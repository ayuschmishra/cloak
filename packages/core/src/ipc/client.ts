import { connect, type Socket } from 'node:net';
import {
  CloakError,
  IPC_PROTOCOL_VERSION,
  type CoreEvent,
  type RequestName,
  type RequestPayload,
  type ResponsePayload,
} from '@cloak/shared';
import { FrameReader, writeFrame, type Frame } from './transport.js';
import { proveNonce } from './auth.js';

/**
 * The client side of the service protocol.
 *
 * Used by the Electron main process to reach the service, and by the tests to
 * drive it. It deliberately does not reconnect on its own: the UI closing or
 * losing its connection must never look like the session ending, so reconnection
 * policy belongs to the caller that can show the user what is going on.
 */

export interface RpcClientOptions {
  readonly endpoint: string;
  readonly secret: Buffer;
  readonly connectTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  /**
   * Called once when an established connection drops.
   *
   * Without this a caller that wants to reconnect has to poll, and the only
   * thing it can poll is a real request — so the interface would have sent the
   * service a heartbeat every couple of seconds for the lifetime of the app to
   * learn something the socket already knew.
   *
   * Not called for a connection that never succeeded: `connect()` rejecting is
   * how that is reported, and reporting it twice would make a first failure look
   * like a disconnection.
   */
  readonly onClose?: (() => void) | undefined;
}

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export class RpcClient {
  #socket: Socket | null = null;
  #nextId = 1;
  readonly #pending = new Map<string, Pending>();
  readonly #listeners = new Set<(event: CoreEvent) => void>();
  readonly #options: RpcClientOptions;
  #connected = false;

  constructor(options: RpcClientOptions) {
    this.#options = options;
  }

  get connected(): boolean {
    return this.#connected;
  }

  subscribe(listener: (event: CoreEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async connect(): Promise<void> {
    const socket = connect(this.#options.endpoint);
    socket.setEncoding('utf8');
    this.#socket = socket;

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        socket.destroy();
        reject(new CloakError('E_CONNECT_TIMEOUT', 'The Cloak service did not answer.'));
      }, this.#options.connectTimeoutMs ?? 5_000);
      timeout.unref?.();

      const fail = (err: Error): void => {
        clearTimeout(timeout);
        reject(err);
      };

      const reader = new FrameReader(
        (frame) => {
          // The handshake runs inside this promise; once ready, frames are
          // handed to the steady-state dispatcher.
          if (frame['type'] === 'challenge') {
            const nonce = frame['nonce'];
            if (typeof nonce !== 'string') {
              fail(
                new CloakError('E_HANDSHAKE', 'The service sent a malformed challenge.'),
              );
              return;
            }
            writeFrame(socket, {
              type: 'auth',
              proof: proveNonce(nonce, this.#options.secret),
              protocolVersion: IPC_PROTOCOL_VERSION,
            });
            return;
          }
          if (frame['type'] === 'ready') {
            clearTimeout(timeout);
            this.#connected = true;
            resolve();
            return;
          }
          this.#dispatch(frame);
        },
        (err) => fail(err),
      );

      socket.on('data', (chunk: string) => reader.push(chunk));
      socket.once('error', (err) => {
        this.#connected = false;
        fail(err);
      });
      socket.once('close', () => {
        const wasConnected = this.#connected;
        this.#connected = false;
        // A dropped connection must not leave callers waiting forever.
        for (const [, p] of this.#pending) {
          clearTimeout(p.timer);
          p.reject(
            new CloakError('E_DISCONNECTED', 'The connection to the service closed.'),
          );
        }
        this.#pending.clear();
        fail(new CloakError('E_DISCONNECTED', 'The connection to the service closed.'));
        if (wasConnected) this.#options.onClose?.();
      });
    });
  }

  close(): void {
    this.#connected = false;
    this.#socket?.destroy();
    this.#socket = null;
  }

  async request<K extends RequestName>(
    method: K,
    params: RequestPayload<K>,
  ): Promise<ResponsePayload<K>> {
    const socket = this.#socket;
    if (socket === null || !this.#connected) {
      throw new CloakError('E_DISCONNECTED', 'Not connected to the Cloak service.');
    }

    const id = String(this.#nextId++);
    return new Promise<ResponsePayload<K>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new CloakError('E_TIMEOUT', `The service did not answer "${method}".`));
      }, this.#options.requestTimeoutMs ?? 15_000);
      timer.unref?.();

      this.#pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      writeFrame(socket, { id, method, params: params ?? null });
    });
  }

  #dispatch(frame: Frame): void {
    if (frame['id'] === null && frame['event'] !== undefined) {
      for (const l of this.#listeners) l(frame['event'] as CoreEvent);
      return;
    }

    const id = frame['id'];
    if (typeof id !== 'string') return;
    const pending = this.#pending.get(id);
    if (pending === undefined) return;
    this.#pending.delete(id);
    clearTimeout(pending.timer);

    if (frame['ok'] === true) {
      pending.resolve(frame['result']);
      return;
    }
    const error = frame['error'];
    const code =
      error !== null && typeof error === 'object' && 'code' in error
        ? String(error.code)
        : 'E_INTERNAL';
    const message =
      error !== null && typeof error === 'object' && 'message' in error
        ? String(error.message)
        : 'The service reported an error.';
    pending.reject(new CloakError(code, message));
  }
}
