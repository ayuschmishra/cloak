import type {
  CoreEvent,
  RequestName,
  RequestPayload,
  ResponsePayload,
} from '@cloak/shared';
import type { CoreClient } from './CoreClient.js';

/**
 * The real core, reached through the preload bridge.
 *
 * There is nothing to it, and that is the design. Every refusal in Cloak is made
 * by the service — R5's frozen requests, the reset's credited countdown, the
 * stop-code backoff — so this must not interpret, retry, cache or soften
 * anything. It
 * forwards a request and returns what came back, errors included, with the
 * service's own error code intact so the interface can tell "the service refused
 * this" from "the service is not there".
 *
 * Until this existed the renderer ran against `FakeCore` in every build,
 * packaged ones included, and the Electron main process answered every request
 * by throwing *"Service transport lands in Phase 3"*. The two halves of Cloak had
 * never been joined.
 */
export interface CloakBridge {
  request(method: RequestName, params: unknown): Promise<unknown>;
  subscribe(listener: (event: CoreEvent) => void): () => void;
  connection(): Promise<ConnectionStatus>;
  onConnectionChange(listener: (status: ConnectionStatus) => void): () => void;
  onQuickStart(listener: (minutes: number) => void): () => void;
}

export interface ConnectionStatus {
  readonly state: 'connecting' | 'connected' | 'unavailable';
  readonly detail: string | null;
}

/** The bridge the preload exposes, or null in a plain browser (the preview). */
export function cloakBridge(): CloakBridge | null {
  const w = globalThis as { cloak?: CloakBridge };
  return w.cloak ?? null;
}

export class BridgeCore implements CoreClient {
  readonly #bridge: CloakBridge;
  #status: ConnectionStatus = { state: 'connecting', detail: null };

  constructor(bridge: CloakBridge) {
    this.#bridge = bridge;
    // Asked once at construction and then kept current by the subscription:
    // a window opened while the service was already down would otherwise sit on
    // "connecting" until something changed, which for a service that is simply
    // not installed is for ever.
    void bridge.connection().then((s) => {
      this.#status = s;
    });
    bridge.onConnectionChange((s) => {
      this.#status = s;
    });
  }

  get connected(): boolean {
    return this.#status.state === 'connected';
  }

  get status(): ConnectionStatus {
    return this.#status;
  }

  onConnectionChange(listener: (status: ConnectionStatus) => void): () => void {
    return this.#bridge.onConnectionChange((s) => {
      this.#status = s;
      listener(s);
    });
  }

  onQuickStart(listener: (minutes: number) => void): () => void {
    return this.#bridge.onQuickStart(listener);
  }

  async request<K extends RequestName>(
    method: K,
    params: RequestPayload<K>,
  ): Promise<ResponsePayload<K>> {
    // Electron serialises a thrown Error across IPC as a plain message string,
    // losing the `code` the service sent. The code is what the interface keys
    // its behaviour on — E_SESSION_FROZEN reads very differently from
    // E_NO_SERVICE — so it is recovered from the message the main process built.
    try {
      return (await this.#bridge.request(method, params)) as ResponsePayload<K>;
    } catch (err) {
      throw restoreCode(err);
    }
  }

  subscribe(listener: (event: CoreEvent) => void): () => void {
    return this.#bridge.subscribe(listener);
  }
}

/**
 * Puts the service's error code back on an error that crossed the IPC boundary.
 *
 * Electron's `invoke` rejects with an `Error` carrying only a message string —
 * a thrown `CloakError`'s `code` does not survive. The main process prefixes the
 * code into the message as `[E_SOMETHING] …` for exactly this, and this reads it
 * back off. Matched as a bracketed prefix rather than anywhere in the text, so a
 * message that happens to mention a code cannot be mistaken for one.
 */
export function restoreCode(err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  // Electron wraps the message; strip its framing before looking for the prefix.
  const message = raw
    .replace(/^Error invoking remote method '[^']*':\s*/, '')
    .replace(/^Error:\s*/, '');
  const match = /^\[(E_[A-Z0-9_]+)\]\s*/.exec(message);
  if (match === null) return new Error(message);
  const out = new Error(message.slice(match[0].length));
  Object.assign(out, { code: match[1] });
  return out;
}
