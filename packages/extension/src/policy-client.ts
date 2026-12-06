import type { WebsitePolicy, YouTubePolicy } from '@cloak/shared';

/**
 * How the extension learns what to block.
 *
 * It asks the Cloak service, over the localhost bridge, on a timer. Three
 * decisions in that sentence are worth spelling out, because each one is the
 * safe half of a pair.
 *
 * **It asks, rather than being told.** The service cannot reach into a browser,
 * and an extension that waited to be pushed a policy would have no way to notice
 * the service had gone. Asking makes the absence of an answer meaningful.
 *
 * **Asking is also how it proves it is alive.** There is no separate heartbeat.
 * The service treats a policy fetch as the filter checking in, so an extension
 * that is not asking what to block is — correctly — treated as not filtering.
 * One signal, and it cannot drift from the thing it is meant to indicate.
 *
 * **A failed fetch blocks everything, not nothing.** If the service is gone, or
 * the token is wrong, or the port is taken, the extension does not fall back to
 * "no policy, so allow" — it falls back to a policy that permits nothing. Design
 * rule R4: uncertainty keeps restrictions on. The service is meanwhile doing the
 * same thing from its side, sinking YouTube at the hosts file, so the two halves
 * fail in the same direction rather than each assuming the other coped.
 */

export const DEFAULT_BRIDGE_URL = 'http://127.0.0.1:47113/policy';

/** How often to re-ask. Comfortably inside the service's 30-second timeout. */
export const POLL_INTERVAL_MS = 10_000;

/**
 * What the extension enforces when it cannot reach the service.
 *
 * Not "off". Every surface closed and nothing approved, so any YouTube URL is
 * refused. An extension that opened up when it lost contact would be a filter
 * that a user disables by blocking one localhost port.
 */
export const SEALED_POLICY: YouTubePolicy = Object.freeze({
  enabled: true,
  allowedChannels: [],
  allowedVideos: [],
  allowedPlaylists: [],
  surfaces: Object.freeze({
    shorts: false,
    homeFeed: false,
    recommendations: false,
    trending: false,
    comments: false,
    search: false,
    subscriptions: false,
    liveChat: false,
  }),
  blockIfUnfiltered: true,
});

/**
 * What the extension enforces for ordinary websites when it cannot reach the
 * service — the same fail-closed direction as {@link SEALED_POLICY}, and for
 * the same reason. Nothing is allowed: no host, no category, no dependency,
 * not even loopback or the LAN, because the extension has no way to tell a
 * lost connection from a disabled one.
 */
export const SEALED_WEBSITE_POLICY: WebsitePolicy = Object.freeze({
  allow: [],
  deny: [],
  allowCategories: [],
  denyCategories: [],
  allowDependencies: false,
  allowLoopback: false,
  allowPrivateNetwork: false,
  defaultAction: 'block',
  urlRules: [],
});

/** The two policies the extension enforces together, once a session is running. */
export interface EffectivePolicy {
  readonly youtube: YouTubePolicy;
  readonly website: WebsitePolicy;
}

export type PolicyState =
  | {
      readonly kind: 'filtering';
      readonly youtube: YouTubePolicy;
      readonly website: WebsitePolicy;
    }
  /** No session is running, so the extension has no opinion at all. */
  | { readonly kind: 'idle' }
  /** The service could not be reached. Everything is refused. */
  | { readonly kind: 'sealed'; readonly reason: string };

export interface Fetcher {
  (
    url: string,
    init: {
      readonly headers: Record<string, string>;
      readonly method?: string | undefined;
      readonly body?: string | undefined;
    },
  ): Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
  }>;
}

export interface PolicyClientOptions {
  readonly url?: string | undefined;
  readonly token: () => Promise<string | null>;
  readonly fetcher: Fetcher;
  /**
   * `chrome.extension.isAllowedIncognitoAccess()`, or a stand-in in tests.
   * Reported on every fetch (parity plan phase 11b) so the service can tell a
   * browser it is genuinely blind to — an incognito window, if this is not
   * granted — from one it is simply choosing not to filter. Optional so
   * every existing caller and test keeps compiling; a client built without it
   * just never sends the header, which the bridge already treats as "not
   * covered" rather than crashing on a missing signal.
   */
  readonly incognitoAllowed?: (() => Promise<boolean>) | undefined;
}

export class PolicyClient {
  readonly #url: string;
  readonly #token: () => Promise<string | null>;
  readonly #fetcher: Fetcher;
  readonly #incognitoAllowed: (() => Promise<boolean>) | undefined;
  #state: PolicyState = { kind: 'sealed', reason: 'not asked yet' };

  constructor(options: PolicyClientOptions) {
    this.#url = options.url ?? DEFAULT_BRIDGE_URL;
    this.#token = options.token;
    this.#fetcher = options.fetcher;
    this.#incognitoAllowed = options.incognitoAllowed;
  }

  get state(): PolicyState {
    return this.#state;
  }

  /** The policies to enforce right now, whatever happened on the last fetch. */
  effectivePolicy(): EffectivePolicy | null {
    switch (this.#state.kind) {
      case 'filtering':
        return { youtube: this.#state.youtube, website: this.#state.website };
      case 'idle':
        return null;
      case 'sealed':
        return { youtube: SEALED_POLICY, website: SEALED_WEBSITE_POLICY };
    }
  }

  async refresh(): Promise<PolicyState> {
    this.#state = await this.#fetchOnce();
    return this.#state;
  }

  async #fetchOnce(): Promise<PolicyState> {
    const token = await this.#token();
    if (token === null || token === '') {
      // Managed storage has no token, which means the extension was installed
      // without Cloak's enterprise policy — a sideloaded copy, or one left behind
      // after an uninstall. It cannot be the filter, so it refuses everything
      // rather than pretending to be one.
      return { kind: 'sealed', reason: 'no token in managed storage' };
    }

    const headers: Record<string, string> = { 'x-cloak-token': token };
    if (this.#incognitoAllowed !== undefined) {
      headers['x-cloak-incognito'] = String(await this.#incognitoAllowed());
    }

    let response: Awaited<ReturnType<Fetcher>>;
    try {
      response = await this.#fetcher(this.#url, { headers });
    } catch (err) {
      return {
        kind: 'sealed',
        reason: `the Cloak service is not reachable (${describe(err)})`,
      };
    }
    if (!response.ok) {
      return {
        kind: 'sealed',
        reason: `the service refused (${String(response.status)})`,
      };
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return { kind: 'sealed', reason: 'the service sent something unreadable' };
    }

    const read = readPolicy(body);
    if (read === undefined) {
      return { kind: 'sealed', reason: 'the service sent an unexpected shape' };
    }
    // A null policy is the service saying "no session is running", which is a
    // real answer and quite different from not answering.
    if (read === null) return { kind: 'idle' };
    // The Fortress toggle used to gate this whole extension: off meant idle.
    // That was fine while YouTube was the only thing filtered. It is wrong now
    // that ordinary websites are filtered too — a session with the Fortress
    // switched off still has an allowlist, and `decideYouTube` already returns
    // null for a disabled Fortress, which is what sends a YouTube URL through
    // to the website rules below it. Gating here as well would have silently
    // turned every website rule off along with it.
    return { kind: 'filtering', youtube: read.youtube, website: read.website };
  }
}

interface ReadPolicy {
  readonly youtube: YouTubePolicy;
  readonly website: WebsitePolicy;
}

/** `undefined` for a shape that is not a policy pair; `null` for "no session". */
function readPolicy(body: unknown): ReadPolicy | null | undefined {
  if (body === null || typeof body !== 'object') return undefined;
  const raw = body as { policy?: unknown; website?: unknown };
  if (raw.policy === null) return null;
  const youtube = readYouTubePolicy(raw.policy);
  if (youtube === undefined) return undefined;
  const website = readWebsitePolicy(raw.website);
  if (website === undefined) return undefined;
  return { youtube, website };
}

function readYouTubePolicy(value: unknown): YouTubePolicy | undefined {
  if (value === undefined || value === null || typeof value !== 'object')
    return undefined;
  const p = value as Record<string, unknown>;
  if (typeof p['enabled'] !== 'boolean') return undefined;
  const surfaces = p['surfaces'];
  if (surfaces === null || typeof surfaces !== 'object') return undefined;
  return value as YouTubePolicy;
}

function readWebsitePolicy(value: unknown): WebsitePolicy | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  const p = value as Record<string, unknown>;
  if (typeof p['defaultAction'] !== 'string') return undefined;
  if (!Array.isArray(p['allow']) || !Array.isArray(p['deny'])) return undefined;
  if (!Array.isArray(p['urlRules'])) return undefined;
  return value as WebsitePolicy;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : 'unknown';
}
