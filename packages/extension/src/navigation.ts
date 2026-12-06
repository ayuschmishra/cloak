import type { Decision, YouTubeContext } from '@cloak/shared';
import { block, decideWebsite, decideYouTube, isYouTubeUrl } from '@cloak/shared';
import type { EffectivePolicy } from './policy-client.js';

/**
 * What to do about a navigation.
 *
 * The decisions themselves are `decideYouTube` and `decideWebsite` in
 * `@cloak/shared` — the same functions the service uses to explain a block in
 * the history and the same ones the policy preview runs against. That sharing
 * is the point: a filter that decided things its own way would drift from what
 * the interface told the user it would do, and the drift would only ever be
 * discovered by being surprised mid-session.
 *
 * What is left here is: which decision applies (YouTube's Fortress first,
 * ordinary website rules underneath — `decideYouTube` returns `null` to say
 * "not my call" and that is the signal to fall through), the *response* — block
 * or allow, and where a blocked navigation should land — and keeping this
 * extension out of places it has no business: `chrome://`, `chrome-extension://`,
 * `about:` and the like are browser chrome, not a website, and R4's "fail closed
 * for distraction, open for the OS" cuts the other way for those.
 */

/** Schemes `WebsitePolicy` and the Fortress reason about. Everything else — the
 *  browser's own pages, other extensions', `data:`, `blob:` — passes through
 *  untouched, including the redirect to this extension's own blocked page. */
const DECIDABLE_SCHEMES = new Set(['http:', 'https:', 'file:']);

/**
 * `'pass-through'` for a URL this extension has no business judging (browser
 * chrome, another extension, `data:`); `'decide'` for one the policies below
 * should be consulted about; `null` for a string that is not a URL at all —
 * distinct from the other two, because real navigations are never that, and a
 * string a caller cannot even parse is exactly the uncertainty R4 says stays
 * closed rather than being waved through with browser chrome.
 */
function classify(url: string): 'decide' | 'pass-through' | null {
  let scheme: string;
  try {
    scheme = new URL(url).protocol;
  } catch {
    return null;
  }
  return DECIDABLE_SCHEMES.has(scheme) ? 'decide' : 'pass-through';
}

export type NavigationAction =
  | { readonly kind: 'allow' }
  | {
      readonly kind: 'block';
      readonly decision: Decision;
      /** Where to send the tab instead. */
      readonly redirectTo: string;
    };

/**
 * Where a refused navigation goes.
 *
 * The extension's own page, carrying the reason. Three alternatives were worse:
 * cancelling the navigation leaves the previous page up and looks like a broken
 * link; `about:blank` looks like a crash; and sending the tab to a Cloak page on
 * the *web* would need network Cloak has probably just blocked.
 */
export function blockedPageUrl(base: string, target: string, decision: Decision): string {
  const params = new URLSearchParams({
    target,
    reason: decision.reason,
    ...(decision.rule === null ? {} : { rule: decision.rule }),
  });
  return `${base}?${params.toString()}`;
}

export interface NavigationOptions {
  /** `chrome.runtime.getURL('blocked.html')`, or a stand-in in tests. */
  readonly blockedPage: string;
  readonly context?: YouTubeContext | undefined;
}

export function decideNavigation(
  url: string,
  policy: EffectivePolicy | null,
  options: NavigationOptions,
): NavigationAction {
  // No session: nothing this extension enforces is in effect.
  if (policy === null) return { kind: 'allow' };

  const kind = classify(url);
  // Browser chrome, another extension, data:/blob: — not this extension's business.
  if (kind === 'pass-through') return { kind: 'allow' };
  // Not a URL at all. Real navigations are never this; a caller that cannot
  // even parse the target is exactly the uncertainty R4 keeps closed.
  if (kind === null)
    return respond(url, block('malformed-input', url), options.blockedPage);

  if (isYouTubeUrl(url)) {
    const decision = decideYouTube(url, policy.youtube, options.context ?? {});
    // Null means the Fortress is off, or the matcher had nothing to say — either
    // way, the URL falls through to the ordinary website rules below, the same
    // as any other site. A real verdict from the Fortress wins outright.
    if (decision !== null) return respond(url, decision, options.blockedPage);
  }

  return respond(url, decideWebsite(url, policy.website), options.blockedPage);
}

function respond(url: string, decision: Decision, blockedPage: string): NavigationAction {
  if (decision.verdict === 'allow') return { kind: 'allow' };
  return {
    kind: 'block',
    decision,
    redirectTo: blockedPageUrl(blockedPage, url, decision),
  };
}
