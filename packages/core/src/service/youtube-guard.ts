import type { Policy, YouTubePolicy } from '@cloak/shared';
import { capabilitiesFor, isAtLeast } from '@cloak/shared';

/**
 * Whether the browser extension is actually filtering, and what to do when it
 * is not — YouTube specifically, and (parity plan phase 11b) the whole website
 * policy generally.
 *
 * ## The problem this exists for
 *
 * The Fortress and the website filter both work by having a browser extension
 * hide surfaces and refuse navigations. Extensions can be switched off. A user
 * twenty minutes into a session can open the extensions page, disable Cloak's,
 * and have unfiltered browsing inside a session that still reports itself
 * protected — which is the worst failure the whole product can have, because
 * the interface would be lying.
 *
 * So the service does not trust the filter to be there. It watches for the
 * filter asking what to block, and when that stops:
 *
 *   **unfiltered browsing is worse than no browsing, so the hosts layer takes
 *   over what it can, and the extension's own gaps get escalated from there.**
 *
 * That is design rule R4 — fail closed — applied to the one layer Cloak does
 * not own. The first line of escalation is at the hosts and firewall level,
 * where the browser has no say; `browser-guard.ts` is the second line, for
 * what the hosts layer structurally cannot express.
 *
 * ## When each escalation applies
 *
 * YouTube's `blockOutright` fires only when the profile asked for filtering
 * *and* said it would rather lose YouTube than have it unfiltered
 * (`blockIfUnfiltered`) — at Maximum lockdown that choice is made for the
 * user, because a level whose whole promise is "no way round this" cannot
 * have a hole in it that a checkbox opens.
 *
 * The website side's `blockOutright` fires whenever the lockdown level itself
 * promises an allowlist (`websiteAllowlist`, Strict and above) — there is no
 * equivalent checkbox to defer to, because an allowlist session has already
 * made the choice by being one.
 */

/** How long the filter may go unheard from before it counts as gone. */
export const FILTER_TIMEOUT_MS = 30_000;

export interface FilterStatus {
  /** The profile turned the Fortress on. */
  readonly required: boolean;
  /** The filter has been heard from recently enough to believe it is working. */
  readonly running: boolean;
  /**
   * YouTube must be blocked outright: filtering was asked for, is not happening,
   * and the policy prefers losing the site to serving it unfiltered.
   */
  readonly blockOutright: boolean;
  /** Milliseconds since the filter was last heard from. Null when never. */
  readonly lastSeenAgoMs: number | null;
}

export const NO_FILTER_NEEDED: FilterStatus = Object.freeze({
  required: false,
  running: false,
  blockOutright: false,
  lastSeenAgoMs: null,
});

/**
 * Does this policy insist on blocking YouTube rather than serving it unfiltered?
 *
 * `blockIfUnfiltered` is the user's setting, and Maximum overrides it upward.
 * Never downward: a user who ticks the box at Light gets it honoured.
 */
export function insistsOnFiltering(policy: Policy): boolean {
  if (!policy.youtube.enabled) return false;
  return policy.youtube.blockIfUnfiltered || isAtLeast(policy.lockdown, 'maximum');
}

export function filterStatus(
  policy: Policy | null,
  lastSeenMonotonic: number | null,
  nowMonotonic: number,
  timeoutMs: number = FILTER_TIMEOUT_MS,
): FilterStatus {
  if (policy === null || !policy.youtube.enabled) return NO_FILTER_NEEDED;

  const lastSeenAgoMs =
    lastSeenMonotonic === null ? null : Math.max(0, nowMonotonic - lastSeenMonotonic);
  const running = lastSeenAgoMs !== null && lastSeenAgoMs <= timeoutMs;

  return {
    required: true,
    running,
    blockOutright: !running && insistsOnFiltering(policy),
    lastSeenAgoMs,
  };
}

/**
 * The hosts every YouTube surface lives on.
 *
 * Sinking `youtube.com` alone leaves `m.youtube.com` and `youtu.be` working,
 * which is a block that looks like it worked and did not. `googlevideo.com` is
 * the CDN the player streams from — without it a page still loads and simply
 * never plays, which is a worse experience than an honest block.
 */
export const YOUTUBE_HOSTS: readonly string[] = Object.freeze([
  'youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
  'googlevideo.com',
  'ytimg.com',
]);

/** A description of the filter's state, for the interface's protection panel. */
export function describeFilter(status: FilterStatus): string | null {
  if (!status.required) return null;
  if (status.running) return null;
  if (status.blockOutright) {
    return status.lastSeenAgoMs === null
      ? 'The YouTube filter is not running, so YouTube is blocked entirely.'
      : 'The YouTube filter stopped responding, so YouTube is blocked entirely.';
  }
  return 'The YouTube filter is not running, so YouTube is unfiltered for this session.';
}

/** Convenience for callers that only have the YouTube half of a policy. */
export function fortressWanted(youtube: YouTubePolicy): boolean {
  return youtube.enabled;
}

// ─────────────────────────────────────────────── the whole website policy ──

/**
 * How long the filter may go unheard from before the website side counts it
 * as gone. Longer than YouTube's `FILTER_TIMEOUT_MS`: this is the plan's own
 * number (parity plan phase 11b, "filter unheard from for 60s"), chosen
 * separately because losing website filtering is losing the mechanism an
 * allowlist session is defined by, which earns a slightly more patient wait
 * before the hosts layer takes over than a single togglable feature does.
 */
export const WEBSITE_FILTER_TIMEOUT_MS = 60_000;

export interface WebsiteFilterStatus {
  /** The lockdown level itself promises an allowlist (Strict and above). */
  readonly required: boolean;
  /** The extension has been heard from recently, and no known gap is open. */
  readonly running: boolean;
  /**
   * Website filtering must be treated as absent: required, and either the
   * heartbeat has gone quiet, an unsupported browser is open, or incognito
   * access was never granted. Any one of the three is enough — a browser
   * that cannot be filtered is unfiltered regardless of whether some other
   * browser's heartbeat looks fine.
   */
  readonly blockOutright: boolean;
  readonly lastSeenAgoMs: number | null;
  /** Which gap `blockOutright` is actually reporting, for the log line and the panel. */
  readonly reason: 'unheard' | 'unsupported-browser' | 'incognito-not-covered' | null;
}

export const NO_WEBSITE_FILTER_NEEDED: WebsiteFilterStatus = Object.freeze({
  required: false,
  running: false,
  blockOutright: false,
  lastSeenAgoMs: null,
  reason: null,
});

/**
 * Extra signals the heartbeat alone cannot see, each its own trigger for
 * `blockOutright` — see `WebsiteFilterStatus.reason`.
 */
export interface WebsiteFilterContext {
  /** A process from `UNSUPPORTED_BROWSER_EXECUTABLES` is currently running. */
  readonly unsupportedBrowserRunning: boolean;
  /**
   * `chrome.extension.isAllowedIncognitoAccess()`, as last reported by the
   * extension over the bridge. Null means never reported — treated the same
   * as `false`, because an extension that has never said yes cannot be
   * assumed to cover incognito windows.
   */
  readonly incognitoAllowed: boolean | null;
}

export const NO_CONTEXT: WebsiteFilterContext = Object.freeze({
  unsupportedBrowserRunning: false,
  incognitoAllowed: null,
});

export function websiteFilterStatus(
  policy: Policy | null,
  lastSeenMonotonic: number | null,
  nowMonotonic: number,
  context: WebsiteFilterContext = NO_CONTEXT,
  timeoutMs: number = WEBSITE_FILTER_TIMEOUT_MS,
): WebsiteFilterStatus {
  if (policy === null || !capabilitiesFor(policy.lockdown).websiteAllowlist) {
    return NO_WEBSITE_FILTER_NEEDED;
  }

  const lastSeenAgoMs =
    lastSeenMonotonic === null ? null : Math.max(0, nowMonotonic - lastSeenMonotonic);
  const heard = lastSeenAgoMs !== null && lastSeenAgoMs <= timeoutMs;

  // Checked in this order only for which reason gets reported when more than
  // one is true at once; every one of them independently forces the same
  // outright block. `incognitoAllowed !== true` rather than `=== false`: null
  // ("never reported") is treated the same as an explicit no, per this
  // context's own doc comment — an extension that has not said yes cannot be
  // assumed to cover incognito windows.
  const reason: WebsiteFilterStatus['reason'] = !heard
    ? 'unheard'
    : context.unsupportedBrowserRunning
      ? 'unsupported-browser'
      : context.incognitoAllowed !== true
        ? 'incognito-not-covered'
        : null;

  return {
    required: true,
    running: reason === null,
    blockOutright: reason !== null,
    lastSeenAgoMs,
    reason,
  };
}

/** A description of the website filter's state, for the interface's protection panel. */
export function describeWebsiteFilter(status: WebsiteFilterStatus): string | null {
  if (!status.required || status.running) return null;
  switch (status.reason) {
    case 'unheard':
      return status.lastSeenAgoMs === null
        ? 'The website filter is not running — the extension-only rules are unenforced until it is.'
        : 'The website filter stopped responding — the extension-only rules are unenforced until it is back.';
    case 'unsupported-browser':
      return 'An unsupported browser is open. Cloak has no extension for it, so only the denylist protects you there.';
    case 'incognito-not-covered':
      return 'The extension has not been allowed in Incognito, so incognito windows are unfiltered.';
    case null:
      return null;
  }
}
