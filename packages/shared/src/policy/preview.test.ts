import { describe, expect, it } from 'vitest';
import { looksLikeExecutable, preview, previewOne } from './preview.js';
import type { Policy } from '../types/policy.js';
import { DEFAULT_BREAK_POLICY } from '../types/breaks.js';
import { DEFAULT_LOCK } from '../types/lock.js';

const policy = (over: Partial<Policy> = {}): Policy => ({
  websites: {
    allow: ['github.com', 'docs.python.org'],
    deny: ['reddit.com'],
    allowCategories: [],
    denyCategories: [],
    allowDependencies: true,
    allowLoopback: true,
    allowPrivateNetwork: false,
    defaultAction: 'block',
    urlRules: [],
  },
  apps: {
    allow: ['code.exe'],
    deny: ['steam.exe'],
    defaultAction: 'allow',
    terminateOnLaunch: false,
    allowedBrowsers: ['chrome.exe'],
    blockAction: 'force-close',
    windowTitles: [],
  },
  youtube: {
    enabled: false,
    allowedChannels: [],
    allowedVideos: [],
    allowedPlaylists: [],
    surfaces: {
      shorts: false,
      homeFeed: false,
      recommendations: false,
      trending: false,
      comments: false,
      search: true,
      subscriptions: true,
      liveChat: false,
    },
    blockIfUnfiltered: true,
  },
  lockdown: 'strict',
  breaks: DEFAULT_BREAK_POLICY,
  lock: DEFAULT_LOCK,
  ...over,
});

describe('telling an executable from an address', () => {
  it('is the .exe suffix and nothing else', () => {
    expect(looksLikeExecutable('steam.exe')).toBe(true);
    expect(looksLikeExecutable('C:\\Games\\Steam\\steam.EXE')).toBe(true);
    expect(looksLikeExecutable('  code.exe  ')).toBe(true);
    expect(looksLikeExecutable('github.com')).toBe(false);
    expect(looksLikeExecutable('localhost')).toBe(false);
    // Not "contains .exe": a hostname is allowed to have one in it.
    expect(looksLikeExecutable('exe.example.com')).toBe(false);
    expect(looksLikeExecutable('https://exe.com/steam.exe/docs')).toBe(false);
  });
});

describe('previewing a policy', () => {
  it('routes each sample to the rules that would actually decide it', () => {
    const out = preview(policy(), ['github.com', 'steam.exe', 'reddit.com']);
    expect(out.map((r) => r.kind)).toEqual(['website', 'application', 'website']);
  });

  it('agrees with the website rules', () => {
    const out = preview(policy(), ['github.com', 'reddit.com', 'example.org']);
    expect(out.map((r) => r.decision.verdict)).toEqual(['allow', 'block', 'block']);
    expect(out[0]!.decision.reason).toBe('explicit-allow');
    expect(out[1]!.decision.reason).toBe('explicit-deny');
    expect(out[2]!.decision.reason).toBe('default-block');
  });

  it('agrees with the application rules', () => {
    const out = preview(policy(), ['code.exe', 'steam.exe', 'notepad.exe']);
    expect(out.map((r) => r.decision.verdict)).toEqual(['allow', 'block', 'allow']);
  });

  it('leaves YouTube to the website rules when the Fortress is off', () => {
    const [r] = preview(policy(), ['https://www.youtube.com/watch?v=abc']);
    expect(r!.kind).toBe('website');
  });

  it('sends YouTube through the Fortress when it is on', () => {
    const p = policy({
      youtube: { ...policy().youtube, enabled: true, allowedChannels: ['@3blue1brown'] },
    });
    const [shorts, home] = preview(p, [
      'https://www.youtube.com/shorts/x',
      'https://www.youtube.com/',
    ]);
    expect(shorts!.kind).toBe('youtube');
    expect(shorts!.decision.verdict).toBe('block');
    expect(home!.kind).toBe('youtube');
  });

  it('trims what it is given, and reports the trimmed target', () => {
    const [r] = preview(policy(), ['  github.com  ']);
    expect(r!.target).toBe('github.com');
    expect(r!.decision.verdict).toBe('allow');
  });

  it('answers rather than throwing on nonsense', () => {
    const out = preview(policy(), ['', '://', 'http://', '   ']);
    expect(out).toHaveLength(4);
    for (const r of out) expect(r.decision.verdict).toBe('block');
  });

  it('returns one result per sample, in order, including duplicates', () => {
    const out = preview(policy(), ['github.com', 'github.com', 'reddit.com']);
    expect(out.map((r) => r.target)).toEqual(['github.com', 'github.com', 'reddit.com']);
  });

  it('gives the same answer one at a time as in a batch', () => {
    // The two entry points must not be able to disagree — that is the whole
    // reason previewOne delegates instead of repeating the routing.
    const samples = ['github.com', 'steam.exe', 'https://www.youtube.com/shorts/x', ''];
    const p = policy({ youtube: { ...policy().youtube, enabled: true } });
    expect(samples.map((s) => previewOne(p, s))).toEqual(preview(p, samples));
  });
});
