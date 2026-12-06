import { describe, expect, it } from 'vitest';
import { decideYouTube, isYouTubeUrl, parseYouTubeUrl } from './youtube-matcher.js';
import type { YouTubePolicy, YouTubeSurfaces } from '../types/policy.js';

const ALL_OFF: YouTubeSurfaces = {
  shorts: false,
  homeFeed: false,
  recommendations: false,
  trending: false,
  comments: false,
  search: false,
  subscriptions: false,
  liveChat: false,
};

function policy(over: Partial<YouTubePolicy> = {}): YouTubePolicy {
  return {
    enabled: true,
    allowedChannels: [],
    allowedVideos: [],
    allowedPlaylists: [],
    surfaces: ALL_OFF,
    blockIfUnfiltered: true,
    ...over,
  };
}

const VID = 'aircAruvnKk'; // a real 11-char id shape
const VID2 = 'dQw4w9WgXcQ';

describe('isYouTubeUrl', () => {
  it.each([
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtu.be/abc',
    'https://www.youtube.com/watch?v=x',
    'youtube-nocookie.com',
  ])('recognises %s', (u) => expect(isYouTubeUrl(u)).toBe(true));

  it.each(['notyoutube.com', 'youtube.com.evil.net', 'evil-youtube.com', 'vimeo.com'])(
    'does not mistake %s for YouTube',
    (u) => expect(isYouTubeUrl(u)).toBe(false),
  );
});

describe('parseYouTubeUrl', () => {
  it.each([
    ['https://www.youtube.com/', 'home'],
    [`https://www.youtube.com/watch?v=${VID}`, 'watch'],
    [`https://youtu.be/${VID}`, 'watch'],
    [`https://www.youtube.com/shorts/${VID}`, 'short'],
    [`https://www.youtube.com/embed/${VID}`, 'embed'],
    ['https://www.youtube.com/playlist?list=PLabc', 'playlist'],
    ['https://www.youtube.com/channel/UCabc123', 'channel'],
    ['https://www.youtube.com/@3blue1brown', 'channel'],
    ['https://www.youtube.com/c/veritasium', 'channel'],
    ['https://www.youtube.com/user/somebody', 'channel'],
    ['https://www.youtube.com/results?search_query=cats', 'search'],
    ['https://www.youtube.com/feed/trending', 'trending'],
    ['https://www.youtube.com/feed/subscriptions', 'subscriptions'],
    ['https://www.youtube.com/feed/history', 'library'],
  ])('%s → %s', (url, surface) => {
    expect(parseYouTubeUrl(url)?.surface).toBe(surface);
  });

  it('extracts ids', () => {
    expect(parseYouTubeUrl(`https://youtu.be/${VID}`)?.videoId).toBe(VID);
    expect(parseYouTubeUrl(`https://www.youtube.com/shorts/${VID}`)?.videoId).toBe(VID);
    expect(parseYouTubeUrl('https://www.youtube.com/playlist?list=PLx')?.playlistId).toBe(
      'PLx',
    );
    expect(parseYouTubeUrl('https://www.youtube.com/@3blue1brown')?.channelRef).toBe(
      '@3blue1brown',
    );
  });

  it('flags YouTube Music', () => {
    expect(parseYouTubeUrl('https://music.youtube.com/')?.isMusic).toBe(true);
  });

  it('returns null for non-YouTube URLs', () => {
    expect(parseYouTubeUrl('https://vimeo.com/123')).toBeNull();
  });

  it('treats a malformed video id as an unknown surface rather than a video', () => {
    expect(parseYouTubeUrl('https://www.youtube.com/watch?v=tooshort')?.surface).toBe(
      'other',
    );
  });
});

describe('decideYouTube', () => {
  it('falls through when the Fortress is off', () => {
    expect(decideYouTube('https://youtube.com/', policy({ enabled: false }))).toBeNull();
  });

  it('falls through for non-YouTube URLs', () => {
    expect(decideYouTube('https://github.com', policy())).toBeNull();
  });

  it('allows an explicitly approved video', () => {
    const p = policy({ allowedVideos: [VID] });
    expect(decideYouTube(`https://youtu.be/${VID}`, p)).toMatchObject({
      verdict: 'allow',
      reason: 'youtube-video-allow',
    });
  });

  it('blocks an unapproved video', () => {
    const p = policy({ allowedVideos: [VID] });
    expect(decideYouTube(`https://www.youtube.com/watch?v=${VID2}`, p)?.verdict).toBe(
      'block',
    );
  });

  it('allows a video whose channel is approved, using context from the page', () => {
    // The URL alone cannot say who published the video, and calling the YouTube
    // Data API would break the zero-paid-API rule, so the extension supplies it.
    const p = policy({ allowedChannels: ['UC3blue'] });
    expect(
      decideYouTube(`https://www.youtube.com/watch?v=${VID2}`, p, {
        channelId: 'UC3blue',
      }),
    ).toMatchObject({ verdict: 'allow', reason: 'youtube-channel-allow' });
  });

  it('blocks the same video with no channel context', () => {
    const p = policy({ allowedChannels: ['UC3blue'] });
    expect(decideYouTube(`https://www.youtube.com/watch?v=${VID2}`, p)?.verdict).toBe(
      'block',
    );
  });

  it('matches handles case-insensitively and with or without the @', () => {
    const p = policy({ allowedChannels: ['@3Blue1Brown'] });
    expect(
      decideYouTube(`https://www.youtube.com/watch?v=${VID2}`, p, {
        channelHandle: '3blue1brown',
      })?.verdict,
    ).toBe('allow');
    expect(decideYouTube('https://www.youtube.com/@3blue1brown', p)?.verdict).toBe(
      'allow',
    );
  });

  it('compares UC channel ids exactly', () => {
    const p = policy({ allowedChannels: ['UCabcDEF'] });
    expect(decideYouTube('https://www.youtube.com/channel/UCABCdef', p)?.verdict).toBe(
      'block',
    );
    expect(decideYouTube('https://www.youtube.com/channel/UCabcDEF', p)?.verdict).toBe(
      'allow',
    );
  });

  it('blocks Shorts even when the video itself is approved', () => {
    // A whitelisted video reached through the Shorts player is still Shorts:
    // the surface toggle is checked before any allowlist.
    const p = policy({ allowedVideos: [VID], surfaces: { ...ALL_OFF, shorts: false } });
    expect(decideYouTube(`https://www.youtube.com/shorts/${VID}`, p)).toMatchObject({
      verdict: 'block',
      reason: 'youtube-surface-blocked',
    });
  });

  it('permits Shorts when the surface is switched on and the video is approved', () => {
    const p = policy({ allowedVideos: [VID], surfaces: { ...ALL_OFF, shorts: true } });
    expect(decideYouTube(`https://www.youtube.com/shorts/${VID}`, p)?.verdict).toBe(
      'allow',
    );
  });

  it.each([
    ['https://www.youtube.com/', 'homeFeed' as const],
    ['https://www.youtube.com/results?search_query=x', 'search' as const],
    ['https://www.youtube.com/feed/trending', 'trending' as const],
    ['https://www.youtube.com/feed/subscriptions', 'subscriptions' as const],
  ])('%s follows its surface toggle', (url, key) => {
    expect(decideYouTube(url, policy())?.verdict).toBe('block');
    const on = policy({ surfaces: { ...ALL_OFF, [key]: true } });
    expect(decideYouTube(url, on)?.verdict).toBe('allow');
  });

  it('allows an approved playlist and the videos reached through it', () => {
    const p = policy({ allowedPlaylists: ['PLcourse'] });
    expect(
      decideYouTube('https://www.youtube.com/playlist?list=PLcourse', p)?.verdict,
    ).toBe('allow');
    expect(
      decideYouTube(`https://www.youtube.com/watch?v=${VID2}&list=PLcourse`, p)?.verdict,
    ).toBe('allow');
  });

  it('blocks history and library', () => {
    expect(decideYouTube('https://www.youtube.com/feed/history', policy())?.verdict).toBe(
      'block',
    );
  });

  it('governs embeds by the same rules as watch pages', () => {
    const p = policy({ allowedVideos: [VID] });
    expect(decideYouTube(`https://www.youtube.com/embed/${VID}`, p)?.verdict).toBe(
      'allow',
    );
    expect(decideYouTube(`https://www.youtube.com/embed/${VID2}`, p)?.verdict).toBe(
      'block',
    );
  });

  it('does not let youtube-nocookie be a side door', () => {
    const p = policy({ allowedVideos: [VID] });
    expect(
      decideYouTube(`https://www.youtube-nocookie.com/embed/${VID2}`, p)?.verdict,
    ).toBe('block');
  });
});
