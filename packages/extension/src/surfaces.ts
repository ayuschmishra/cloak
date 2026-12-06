import type { YouTubePolicy, YouTubeSurfaces } from '@cloak/shared';

/**
 * Which parts of a YouTube page to remove.
 *
 * Navigation blocking handles whole URLs — a Shorts link, a disallowed video.
 * It cannot do anything about the shelf of recommendations *inside* an approved
 * lecture, and that shelf is where an approved lecture turns into an afternoon.
 * So the content script removes surfaces from pages the user is allowed to be on.
 *
 * ## Removed, not hidden behind a scroll
 *
 * Each rule is a CSS selector and the elements it matches are hidden outright.
 * Greying them out or collapsing them would leave the thumbnails visible, and a
 * thumbnail is the entire mechanism — the point is not to make the next video
 * inconvenient, it is to make it not exist.
 *
 * ## Why selectors and not an API
 *
 * YouTube has no supported way to ask for a feed-free page. The alternative is
 * the Data API, which costs a key, leaks browsing history to Google, and breaks
 * the blueprint's local-first rule. Selectors are brittle against redesigns, and
 * that brittleness is handled by failing visibly: the extension reports which
 * rules matched nothing, so a redesign shows up as "the shorts rule stopped
 * matching" rather than as shorts quietly coming back.
 */

export interface SurfaceRule {
  /** Which policy switch turns this on. */
  readonly surface: keyof YouTubeSurfaces;
  /** What it is, for the diagnostics. */
  readonly label: string;
  /** Elements to hide when the switch is off. */
  readonly selectors: readonly string[];
  /**
   * True when the surface can legitimately be absent from a page.
   *
   * Comments do not exist on a channel page, so a comments rule matching nothing
   * there is normal. The home feed missing from the home page is not.
   */
  readonly optional: boolean;
}

export const SURFACE_RULES: readonly SurfaceRule[] = Object.freeze([
  {
    surface: 'homeFeed',
    label: 'home feed',
    selectors: ['ytd-browse[page-subtype="home"] #contents', 'ytd-rich-grid-renderer'],
    optional: true,
  },
  {
    surface: 'shorts',
    label: 'shorts shelf',
    selectors: [
      'ytd-rich-shelf-renderer[is-shorts]',
      'ytd-reel-shelf-renderer',
      'ytd-guide-entry-renderer a[title="Shorts"]',
      'ytm-shorts-lockup-view-model',
    ],
    optional: true,
  },
  {
    surface: 'recommendations',
    label: 'sidebar recommendations',
    selectors: [
      '#related',
      'ytd-watch-next-secondary-results-renderer',
      'ytd-compact-video-renderer',
      '.ytp-endscreen-content',
      '.ytp-ce-element',
    ],
    optional: true,
  },
  {
    surface: 'trending',
    label: 'trending',
    selectors: ['ytd-guide-entry-renderer a[title="Trending"]'],
    optional: true,
  },
  {
    surface: 'comments',
    label: 'comments',
    selectors: ['#comments', 'ytd-comments'],
    optional: true,
  },
  {
    surface: 'search',
    label: 'search box',
    selectors: ['ytd-searchbox', '#search-form'],
    optional: true,
  },
  {
    surface: 'subscriptions',
    label: 'subscriptions',
    selectors: ['ytd-guide-entry-renderer a[title="Subscriptions"]'],
    optional: true,
  },
  {
    surface: 'liveChat',
    label: 'live chat',
    selectors: ['ytd-live-chat-frame', '#chat'],
    optional: true,
  },
]);

/** The rules that apply, given a policy. */
export function rulesFor(policy: YouTubePolicy): readonly SurfaceRule[] {
  if (!policy.enabled) return [];
  return SURFACE_RULES.filter((rule) => !policy.surfaces[rule.surface]);
}

/** Every selector that should be hidden, flattened. */
export function selectorsFor(policy: YouTubePolicy): readonly string[] {
  return rulesFor(policy).flatMap((rule) => rule.selectors);
}

/**
 * The stylesheet the content script injects.
 *
 * CSS rather than JavaScript removal for the first pass, because it applies
 * before the elements exist. YouTube builds its feed after load; a script that
 * deleted nodes would run first and find nothing, then have to race the page for
 * the rest of the session. A rule in a stylesheet simply applies to whatever
 * appears, including everything appended later.
 */
export function styleSheetFor(policy: YouTubePolicy): string {
  const selectors = selectorsFor(policy);
  if (selectors.length === 0) return '';
  return `${selectors.join(',\n')} {\n  display: none !important;\n}\n`;
}
