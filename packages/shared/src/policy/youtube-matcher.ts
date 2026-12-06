import type { Decision } from '../types/decision.js';
import { allow, block } from '../types/decision.js';
import type { YouTubePolicy, YouTubeSurfaces } from '../types/policy.js';
import { normalizeHost, toUrl } from './normalize.js';

/**
 * YouTube Fortress (blueprint §7).
 *
 * The aim is to turn YouTube from an entertainment platform into a controlled
 * educational resource, which means reasoning about *which part* of YouTube a URL
 * points at, not just whether it is YouTube.
 */

export type YouTubeSurface =
  | 'home'
  | 'watch'
  | 'short'
  | 'embed'
  | 'playlist'
  | 'channel'
  | 'search'
  | 'trending'
  | 'subscriptions'
  | 'library'
  | 'other';

export interface YouTubeTarget {
  readonly surface: YouTubeSurface;
  readonly videoId: string | null;
  readonly playlistId: string | null;
  /** A `UC…` id or an `@handle`, whichever the URL carried. */
  readonly channelRef: string | null;
  /** `music.youtube.com` behaves differently enough to be worth knowing about. */
  readonly isMusic: boolean;
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'youtu.be',
  'www.youtu.be',
]);

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** True if this URL belongs to YouTube at all. */
export function isYouTubeUrl(input: string): boolean {
  const host = normalizeHost(input);
  if (host === null) return false;
  return YOUTUBE_HOSTS.has(host) || host.endsWith('.youtube.com');
}

/**
 * Breaks a YouTube URL into the surface it addresses plus any ids it carries.
 * Returns `null` for non-YouTube URLs.
 */
export function parseYouTubeUrl(input: string): YouTubeTarget | null {
  if (!isYouTubeUrl(input)) return null;

  const url = toUrl(input);
  if (url === null) return null;

  const host = url.hostname.toLowerCase();
  const isMusic = host === 'music.youtube.com';
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const q = url.searchParams;
  const listId = q.get('list');

  const target = (
    surface: YouTubeSurface,
    extra: Partial<Omit<YouTubeTarget, 'surface' | 'isMusic'>> = {},
  ): YouTubeTarget => ({
    surface,
    videoId: extra.videoId ?? null,
    playlistId: extra.playlistId ?? listId,
    channelRef: extra.channelRef ?? null,
    isMusic,
  });

  // youtu.be/<id>
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    const id = path.slice(1);
    return VIDEO_ID.test(id) ? target('watch', { videoId: id }) : target('other');
  }

  if (path === '/' || path === '/feed/what-to-watch') return target('home');

  if (path === '/watch') {
    const v = q.get('v');
    return v !== null && VIDEO_ID.test(v)
      ? target('watch', { videoId: v })
      : target('other');
  }

  if (path.startsWith('/shorts/')) {
    const id = path.slice('/shorts/'.length).split('/')[0] ?? '';
    return VIDEO_ID.test(id) ? target('short', { videoId: id }) : target('other');
  }

  if (path.startsWith('/embed/')) {
    const id = path.slice('/embed/'.length).split('/')[0] ?? '';
    return VIDEO_ID.test(id) ? target('embed', { videoId: id }) : target('other');
  }

  if (path === '/playlist') {
    return listId !== null ? target('playlist', { playlistId: listId }) : target('other');
  }

  if (path.startsWith('/channel/')) {
    const ref = path.slice('/channel/'.length).split('/')[0] ?? '';
    return ref !== '' ? target('channel', { channelRef: ref }) : target('other');
  }

  if (path.startsWith('/@')) {
    const ref = path.slice(1).split('/')[0] ?? '';
    return ref !== '@' ? target('channel', { channelRef: ref }) : target('other');
  }

  if (path.startsWith('/c/') || path.startsWith('/user/')) {
    const ref = path.split('/')[2] ?? '';
    return ref !== '' ? target('channel', { channelRef: ref }) : target('other');
  }

  if (path === '/results') return target('search');
  if (path === '/feed/trending' || path === '/feed/explore') return target('trending');
  if (path === '/feed/subscriptions') return target('subscriptions');
  if (path === '/feed/history' || path === '/feed/library' || path === '/playlists') {
    return target('library');
  }

  return target('other');
}

/** Channel refs compare case-insensitively for `@handles`, exactly for `UC…` ids. */
function channelMatches(ref: string, allowed: readonly string[]): string | null {
  const isId = ref.startsWith('UC');
  for (const entry of allowed) {
    if (isId ? entry === ref : entry.toLowerCase() === ref.toLowerCase()) return entry;
    // Allow "@handle" to be written with or without the leading @.
    if (
      !isId &&
      entry.replace(/^@/, '').toLowerCase() === ref.replace(/^@/, '').toLowerCase()
    ) {
      return entry;
    }
  }
  return null;
}

/**
 * Context the browser extension can supply that a URL alone cannot provide.
 *
 * A `/watch?v=…` URL does not say which channel published the video. Rather than
 * calling the YouTube Data API — which would break the "zero paid APIs" rule and
 * leak browsing to Google — the extension reads the channel id out of the page and
 * passes it here.
 */
export interface YouTubeContext {
  readonly channelId?: string | undefined;
  readonly channelHandle?: string | undefined;
}

const SURFACE_TOGGLE: Partial<Record<YouTubeSurface, keyof YouTubeSurfaces>> = {
  home: 'homeFeed',
  short: 'shorts',
  search: 'search',
  trending: 'trending',
  subscriptions: 'subscriptions',
};

/**
 * Decides a YouTube URL against the policy.
 *
 * Returns `null` when the Fortress is off or the URL is not YouTube, which tells
 * the caller to fall through to the ordinary website rules.
 */
export function decideYouTube(
  input: string,
  policy: YouTubePolicy,
  context: YouTubeContext = {},
): Decision | null {
  if (!policy.enabled) return null;

  const target = parseYouTubeUrl(input);
  if (target === null) return null;

  const { surfaces } = policy;

  // A surface the user switched off is blocked before any allowlist is consulted:
  // an approved video reached through Shorts is still Shorts.
  const toggle = SURFACE_TOGGLE[target.surface];
  if (toggle !== undefined && !surfaces[toggle]) {
    return block('youtube-surface-blocked', target.surface);
  }

  switch (target.surface) {
    case 'watch':
    case 'short':
    case 'embed': {
      if (target.videoId !== null && policy.allowedVideos.includes(target.videoId)) {
        return allow('youtube-video-allow', target.videoId);
      }
      if (
        target.playlistId !== null &&
        policy.allowedPlaylists.includes(target.playlistId)
      ) {
        return allow('youtube-playlist-allow', target.playlistId);
      }
      const ref = context.channelId ?? context.channelHandle;
      if (ref !== undefined) {
        const hit = channelMatches(ref, policy.allowedChannels);
        if (hit !== null) return allow('youtube-channel-allow', hit);
      }
      return block('youtube-unapproved', target.videoId);
    }

    case 'playlist': {
      if (
        target.playlistId !== null &&
        policy.allowedPlaylists.includes(target.playlistId)
      ) {
        return allow('youtube-playlist-allow', target.playlistId);
      }
      return block('youtube-unapproved', target.playlistId);
    }

    case 'channel': {
      if (target.channelRef !== null) {
        const hit = channelMatches(target.channelRef, policy.allowedChannels);
        if (hit !== null) return allow('youtube-channel-allow', hit);
      }
      return block('youtube-unapproved', target.channelRef);
    }

    case 'home':
      return allow('youtube-surface-allow', 'home');

    case 'search':
    case 'trending':
    case 'subscriptions':
      // The toggle check above already blocked these when switched off.
      return allow('youtube-surface-allow', target.surface);

    case 'library':
    case 'other':
      return block('youtube-unapproved', target.surface);
  }
}
