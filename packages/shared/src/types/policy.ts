import type { BreakPolicy } from './breaks.js';
import type { LockdownLevel } from './lockdown.js';
import type { LockSpec } from './lock.js';

/** What happens to anything no rule matched. Cloak is allowlist-first, so 'block'. */
export type DefaultAction = 'allow' | 'block';

// ─────────────────────────────────────────────────────────────── websites ──

/**
 * Curated bundles so the user doesn't hand-type twenty domains.
 * Expanded into concrete rules at commit time and baked into the snapshot.
 */
export const WEBSITE_CATEGORIES = [
  'documentation',
  'developer-tools',
  'academic',
  'reference',
  'email',
  'cloud-storage',
  'ai-assistants',
  'news',
  'social-media',
  'video',
  'shopping',
  'gaming',
  'dating',
  'search-engines',
  'proxies',
  'gambling',
  'adult',
] as const;

export type WebsiteCategory = (typeof WEBSITE_CATEGORIES)[number];

/**
 * A rule the hosts file cannot express, because it names more than a host.
 *
 * `pattern` supports, in order of how `website-matcher.ts` recognises it:
 *   - `keyword:<text>`   — blocks/allows any URL containing `<text>` (case-insensitive).
 *   - `file://<glob>`    — a local-file URL, `*` wildcards allowed in the path.
 *   - anything else      — a host, optionally with a path, e.g. `example.com/blog/*`.
 *                          The host half follows the same `*.` (subdomains-only) and
 *                          bare (`apex + subdomains`) rules as {@link WebsitePolicy.allow},
 *                          plus a `*` may stand in for the TLD (`example.*`) or for the
 *                          whole host (`*.*`, or a bare `*` for absolutely everything).
 *                          The path half, if present, is a `*`-wildcard glob matched
 *                          against the URL's path and query.
 *
 * Only the extension can act on these — the hosts file and firewall are host-only —
 * so they widen or narrow what the extension does *in addition to* `allow`/`deny`,
 * evaluated together by most-specific-match-wins (see `website-matcher.ts`). That is
 * how a per-site exception is expressed: `deny` a whole domain, then `allow` a
 * narrower pattern under it, and the narrower one wins because it says more.
 */
export interface WebsiteUrlRule {
  readonly pattern: string;
  readonly action: 'allow' | 'deny';
}

export interface WebsitePolicy {
  /**
   * Allowed domains. A bare domain covers its apex and all subdomains
   * (`example.com` → `example.com`, `www.example.com`, `api.example.com`).
   * A `*.` prefix covers subdomains only.
   */
  readonly allow: readonly string[];
  /** Denied domains. Deny always beats allow. */
  readonly deny: readonly string[];
  /** Categories folded into `allow` when the policy is compiled. */
  readonly allowCategories: readonly WebsiteCategory[];
  /** Categories folded into `deny`. Useful in Light mode. */
  readonly denyCategories: readonly WebsiteCategory[];
  /**
   * Also permit the CDN / auth / API hosts an allowed site needs to function.
   * Without this, allowing `github.com` yields an unstyled, broken GitHub.
   */
  readonly allowDependencies: boolean;
  /** 127.0.0.1, ::1, localhost — on by default so local dev servers keep working. */
  readonly allowLoopback: boolean;
  /** 10/8, 172.16/12, 192.168/16 — on by default so LAN and router admin work. */
  readonly allowPrivateNetwork: boolean;
  readonly defaultAction: DefaultAction;
  /**
   * URL/path/keyword rules the browser extension enforces alongside `allow`/`deny`.
   * Empty on any policy written before parity plan phase 11. See {@link WebsiteUrlRule}.
   */
  readonly urlRules: readonly WebsiteUrlRule[];
}

// ───────────────────────────────────────────────────────────── applications ──

/**
 * What Cloak does to a blocked application that is running — Cold Turkey's
 * "Action to take when blocking apps".
 *
 * `'force-close'` asks the window to close and then terminates it, the
 * behaviour Cloak has always had. `'minimize'` hides the window instead of
 * closing it, so an unsaved document is not lost — Cold Turkey's "Minimize (if
 * possible)". Minimising a window Windows will not let be minimised falls back
 * to doing nothing to it, which is what "if possible" means.
 */
export type AppBlockAction = 'force-close' | 'minimize';

export interface AppPolicy {
  /** Executable basenames (`code.exe`) or absolute paths. Case-insensitive. */
  readonly allow: readonly string[];
  readonly deny: readonly string[];
  readonly defaultAction: DefaultAction;
  /** Close a blocked application when it is launched, rather than only warning. */
  readonly terminateOnLaunch: boolean;
  /** Restrict which browsers may run at all. Empty = all allowed browsers permitted. */
  readonly allowedBrowsers: readonly string[];
  /**
   * Force-close a blocked app, or minimise its window instead. Only consulted
   * when a blocked app is actually acted on (`terminateOnLaunch`, Strict+).
   * Empty on any policy written before parity plan phase 15.
   */
  readonly blockAction: AppBlockAction;
  /**
   * Window titles to block, with `*` wildcards anywhere; case-insensitive —
   * Cold Turkey's "Add window title". A window whose title matches is acted on
   * the same way a blocked application is (closed or minimised), but only its
   * own window, and never one owned by a protected process. Lets a single
   * window be blocked without blocking the whole program that drew it (one
   * game in a launcher, one document). Empty before parity plan phase 15.
   */
  readonly windowTitles: readonly string[];
}

// ───────────────────────────────────────────────────────────────── youtube ──

export interface YouTubeSurfaces {
  readonly shorts: boolean;
  readonly homeFeed: boolean;
  readonly recommendations: boolean;
  readonly trending: boolean;
  readonly comments: boolean;
  readonly search: boolean;
  readonly subscriptions: boolean;
  readonly liveChat: boolean;
}

export interface YouTubePolicy {
  /** When false, YouTube is governed by the ordinary website rules alone. */
  readonly enabled: boolean;
  /** Channel IDs (`UC…`) or handles (`@3blue1brown`). */
  readonly allowedChannels: readonly string[];
  /** Individual 11-character video IDs. */
  readonly allowedVideos: readonly string[];
  /** Playlist IDs (`PL…`). */
  readonly allowedPlaylists: readonly string[];
  /** Which parts of the YouTube UI remain reachable. */
  readonly surfaces: YouTubeSurfaces;
  /**
   * If the filtering extension is missing or disabled, block YouTube outright
   * rather than serving an unfiltered one. This is the fail-closed switch.
   */
  readonly blockIfUnfiltered: boolean;
}

// ────────────────────────────────────────────────────────────────── policy ──

/*
 * There is no `emergency` block here any more.
 *
 * `EmergencyConfig` — a typed reason, a confirmation phrase, a hold of up to two
 * hours, an optional password — was retired in parity plan phase 8.4 and
 * replaced by the 48-hour master reset, which is not part of the policy at all
 * and stays that way. Design rule R9 has nothing here to be weakened by: the
 * reset is not a `WeakeningOperation`, is not read by `lock.ts`, and does not
 * change shape depending on what `lock` below says.
 *
 * `lock` (parity plan phase 10) is a different thing wearing a similar shape,
 * and the difference is the point. A profile now *does* configure the everyday
 * door again — which of five lock types governs the stop code for a session
 * committed under it — but only the everyday door. R1's guaranteed way out is
 * the reset, untouched by any of this; a lock type can make the ordinary exit
 * slower or conditional, and none of them can touch the one that cannot be.
 */

/**
 * The complete rule set for one session.
 *
 * Once a session reaches `locked` this object is deep-frozen and hashed;
 * see `freezePolicy` in @cloak/core.
 */
export interface Policy {
  readonly websites: WebsitePolicy;
  readonly apps: AppPolicy;
  readonly youtube: YouTubePolicy;
  readonly lockdown: LockdownLevel;
  /**
   * Break rules, frozen into the session like everything else here.
   *
   * They live in the policy rather than in settings for one reason: design rule
   * R5. Break rules that could be edited mid-session would be a way to grant
   * yourself an hour off from inside a locked session, and the frozen-policy
   * machinery already makes that impossible for every other rule. See
   * `types/breaks.ts` for why a break pauses the clock and not enforcement.
   */
  readonly breaks: BreakPolicy;
  /**
   * Which of the five lock types governs the stop code for a session
   * committed under this policy. See `types/lock.ts`.
   */
  readonly lock: LockSpec;
}
