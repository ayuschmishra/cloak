import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { WebsitePolicy, YouTubePolicy } from '@cloak/shared';
import type { MonotonicClock } from '../clock/monotonic-clock.js';

/**
 * The channel the browser extension talks to the service over.
 *
 * ## Why HTTP at all
 *
 * Everything else in Cloak speaks over a named pipe with an HMAC handshake,
 * which is exactly right for a client Cloak ships and starts itself. A browser
 * extension can do neither: it cannot open a named pipe, and MV3 gives it no
 * native transport short of a native-messaging host with its own registry entry
 * and executable. So it gets `fetch`, and this is the smallest listener that can
 * serve one.
 *
 * ## The threat, stated plainly
 *
 * A localhost HTTP server inside a browser is reachable by **every page the user
 * visits**. Any site can `fetch('http://127.0.0.1:47113/...')`. Two things follow:
 *
 *  - Serving the policy to anyone is a small leak (a list of allowed channels).
 *  - Accepting *liveness* from anyone is a real bypass. The whole fail-closed
 *    design rests on the service knowing whether the filter is running; a page
 *    that can forge "still here" keeps YouTube unblocked with the extension
 *    switched off.
 *
 * So the defence is aimed at the second one:
 *
 * 1. **Bound to 127.0.0.1**, never a routable address. Nothing off the machine
 *    can reach it at all.
 * 2. **Origin must be the bundled extension.** Browsers set `Origin` themselves
 *    and refuse to let script override it — it is a forbidden header name — so a
 *    web page cannot claim to be `chrome-extension://<id>`. This is the check
 *    that actually holds, and it holds precisely against the attacker in scope.
 * 3. **A shared token**, delivered to the extension through enterprise managed
 *    storage, which a web page cannot read. Second factor rather than first: the
 *    token sits in the registry where an administrator can read it.
 *
 * What this does *not* defend against is a native program run by the machine's
 * own administrator, which can forge any header it likes. That is design rule R6
 * territory — someone with those rights can stop the service outright, which
 * Cloak documents as recovery rather than treating as an attack.
 */

/**
 * Fixed, because the extension has to know it before it can ask anything.
 *
 * A port chosen at random each run would need a channel to announce itself over,
 * and that channel would have the same discovery problem. If the port is already
 * taken the bridge does not start, the extension cannot reach anything, and the
 * session treats YouTube as unfiltered — which is the fail-closed direction, and
 * the reason a collision is a degraded session rather than a silent one.
 */
export const BRIDGE_PORT = 47113;

/** How long a filter may go unheard from before it counts as gone. */
export const LIVENESS_TIMEOUT_MS = 30_000;

export interface BridgeOptions {
  readonly token: string;
  readonly clock: MonotonicClock;
  /** Extension ids permitted to talk to the bridge. */
  readonly allowedExtensionIds: readonly string[];
  readonly port?: number | undefined;
  /** The YouTube policy of the running session, or null when none is running. */
  readonly policy: () => YouTubePolicy | null;
  /**
   * The website policy of the running session, or null when none is running.
   *
   * A second accessor rather than folding this into `policy`, because the two
   * are independent questions the extension asks together for one round trip:
   * "how should YouTube be filtered" and "how should everything else be
   * filtered" have different owners upstream (the Fortress vs. the allowlist)
   * and different fail-closed defaults on the extension side — see
   * `policy-client.ts`.
   */
  readonly website: () => WebsitePolicy | null;
  /**
   * A completed site visit, reported by the extension (parity plan phase 13).
   * Absent means the running build has no statistics wired up (a test, or a
   * daemon started without one) — `POST /visit` still returns success either
   * way, since the extension has no use for knowing whether anyone was
   * listening and a failure here must never become a reason for it to retry
   * navigation-blocking logic it already ran locally.
   */
  readonly onVisit?: ((report: VisitReport) => void) | undefined;
  readonly onLog?: ((level: 'info' | 'warn', message: string) => void) | undefined;
}

/**
 * A single completed dwell on one host, as the extension reports it.
 *
 * Deliberately narrower than `ActivityEntry` (`@cloak/shared`): the extension
 * has no idea which Cloak session is running, or whether one is at all — it
 * only ever knows what it saw in its own tabs. `kind: 'site'` and the session
 * id are filled in by whatever `onVisit` is wired to (`SessionEngine.
 * recordActivity`), the one place that actually knows.
 */
export interface VisitReport {
  /** A hostname — `decideWebsite`'s own normalised form, never a full URL. */
  readonly target: string;
  readonly startedAtWallClock: number;
  readonly endedAtWallClock: number;
  readonly incognito: boolean;
}

/** Reads a `POST /visit` body into a `VisitReport`, or null if the shape is wrong. */
export function parseVisitReport(value: unknown): VisitReport | null {
  if (value === null || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v['target'] !== 'string' || v['target'] === '') return null;
  if (
    typeof v['startedAtWallClock'] !== 'number' ||
    !Number.isFinite(v['startedAtWallClock'])
  ) {
    return null;
  }
  if (
    typeof v['endedAtWallClock'] !== 'number' ||
    !Number.isFinite(v['endedAtWallClock'])
  ) {
    return null;
  }
  return {
    target: v['target'],
    startedAtWallClock: v['startedAtWallClock'],
    endedAtWallClock: v['endedAtWallClock'],
    incognito: v['incognito'] === true,
  };
}

/** A request body larger than this is refused outright — a visit report is a few dozen bytes. */
const MAX_VISIT_BODY_BYTES = 4096;

export type BridgeVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: number; readonly reason: string };

/**
 * Is this request really from the extension?
 *
 * Pure, and exported, because it is the whole security boundary and deserves to
 * be tested as a table rather than through a socket.
 */
export function authorise(
  headers: Record<string, string | string[] | undefined>,
  expected: { token: string; allowedExtensionIds: readonly string[] },
): BridgeVerdict {
  const origin = header(headers, 'origin');
  if (origin === null) {
    // No Origin at all means it did not come from a browser context. curl can do
    // this; a page cannot.
    return { ok: false, status: 403, reason: 'no origin' };
  }
  const id = /^chrome-extension:\/\/([a-p]{32})$/.exec(origin)?.[1];
  if (id === undefined) {
    return { ok: false, status: 403, reason: `origin ${origin} is not an extension` };
  }
  if (!expected.allowedExtensionIds.includes(id)) {
    return { ok: false, status: 403, reason: `extension ${id} is not the bundled one` };
  }

  const token = header(headers, 'x-cloak-token');
  if (token === null || !constantTimeEquals(token, expected.token)) {
    return { ok: false, status: 401, reason: 'wrong or missing token' };
  }
  return { ok: true };
}

function header(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | null {
  const raw = headers[name];
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return raw[0] ?? null;
  return null;
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export class ExtensionBridge {
  readonly #options: BridgeOptions;
  readonly #port: number;
  #server: Server | null = null;
  #lastSeenMonotonic: number | null = null;
  #incognitoAllowed: boolean | null = null;

  constructor(options: BridgeOptions) {
    this.#options = options;
    this.#port = options.port ?? BRIDGE_PORT;
  }

  /** The port asked for. Zero means "let the OS choose" — see `boundPort`. */
  get port(): number {
    return this.#port;
  }

  /**
   * The port actually listening, once started.
   *
   * Differs from `port` only when zero was asked for, which is what tests do so
   * they never collide with each other or with a real service. Production uses
   * the fixed port, because the extension has to know it in advance.
   */
  get boundPort(): number | null {
    const address = this.#server?.address();
    return address !== null && typeof address === 'object' ? address.port : null;
  }

  get listening(): boolean {
    return this.#server !== null;
  }

  /**
   * When the filter last proved it was there.
   *
   * Null means never. The engine reads this rather than a boolean so the
   * staleness threshold lives in one place — see `YouTubeGuard`.
   */
  get lastSeenMonotonic(): number | null {
    return this.#lastSeenMonotonic;
  }

  /**
   * `chrome.extension.isAllowedIncognitoAccess()`, as last reported by the
   * extension (parity plan phase 11b). Null until the first request that
   * carries it — an extension build that predates this, or one that has not
   * fetched yet — which `websiteFilterStatus` treats as "not covered" rather
   * than "fine", the same fail-closed direction as a filter never heard from.
   */
  get incognitoAllowed(): boolean | null {
    return this.#incognitoAllowed;
  }

  async start(): Promise<void> {
    if (this.#server !== null) return;
    const server = createServer((req, res) => {
      this.#handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      // 127.0.0.1 explicitly, never 0.0.0.0. Binding the wildcard would put the
      // session's policy on the local network.
      server.listen(this.#port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    server.on('error', (err) => {
      this.#options.onLog?.('warn', `extension bridge error: ${err.message}`);
    });
    this.#server = server;
    this.#options.onLog?.('info', `extension bridge on 127.0.0.1:${String(this.#port)}`);
  }

  async stop(): Promise<void> {
    const server = this.#server;
    if (server === null) return;
    this.#server = null;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  #handle(req: IncomingMessage, res: ServerResponse): void {
    const verdict = authorise(req.headers, {
      token: this.#options.token,
      allowedExtensionIds: this.#options.allowedExtensionIds,
    });
    if (!verdict.ok) {
      // Deliberately terse. A refusal that explained itself would be a way to
      // discover the token's length or the accepted id.
      res.writeHead(verdict.status, { 'content-type': 'application/json' });
      res.end('{"error":"refused"}');
      return;
    }

    if (req.url === '/policy') {
      this.#handlePolicy(req, res);
      return;
    }
    if (req.url === '/visit') {
      this.#handleVisit(req, res);
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{"error":"not found"}');
  }

  #handlePolicy(req: IncomingMessage, res: ServerResponse): void {
    // Fetching the policy *is* the liveness signal. A separate heartbeat endpoint
    // would be one more thing to forge and one more thing to keep in step; an
    // extension that is not asking what to block is not filtering anything.
    // Deliberately not shared with `/visit` below: reporting a visit proves the
    // extension can *observe* tabs, not that it is still *fetching policy* —
    // the one thing this signal actually needs to mean, since it is what tells
    // the escalation ladder (`youtube-guard.ts`) the filter is still enforcing.
    this.#lastSeenMonotonic = this.#options.clock.nowMs();

    // Carried on every request rather than a separate endpoint, for the same
    // reason the heartbeat is: one signal that cannot drift from the thing it
    // reports. Anything other than the literal string "true" reads as false —
    // a malformed or missing header is exactly the uncertainty R4 keeps closed.
    const incognitoHeader = header(req.headers, 'x-cloak-incognito');
    if (incognitoHeader !== null) {
      this.#incognitoAllowed = incognitoHeader === 'true';
    }

    const policy = this.#options.policy();
    const website = this.#options.website();
    res.writeHead(200, {
      'content-type': 'application/json',
      // No caching anywhere: a stale policy is a filter enforcing last session's
      // rules, and the extension re-asks precisely so it can notice a change.
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify({ policy, website }));
  }

  /**
   * `POST /visit` — a completed dwell on one host (parity plan phase 13).
   *
   * Refused for anything but `POST`, oversized, malformed, or unparseable —
   * always with a terse response, same reasoning as `authorise`'s own
   * refusals. A refusal here is never a reason to retry or to change what the
   * extension does locally; it already made its own navigation decision
   * before this call, and this endpoint exists only to *record* it.
   */
  #handleVisit(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json' });
      res.end('{"error":"method not allowed"}');
      return;
    }

    let received = 0;
    const chunks: Buffer[] = [];
    let refused = false;
    req.on('data', (chunk: Buffer) => {
      if (refused) return;
      received += chunk.length;
      if (received > MAX_VISIT_BODY_BYTES) {
        refused = true;
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end('{"error":"too large"}');
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (refused) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end('{"error":"malformed"}');
        return;
      }
      const report = parseVisitReport(parsed);
      if (report === null) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end('{"error":"malformed"}');
        return;
      }
      this.#options.onVisit?.(report);
      res.writeHead(204);
      res.end();
    });
    req.on('error', () => {
      // The connection dropped mid-body. Nothing to record, and the extension
      // already moved on — no response to write to a socket that is gone.
    });
  }
}
