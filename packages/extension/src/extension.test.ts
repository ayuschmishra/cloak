import { describe, expect, it } from 'vitest';
import type { WebsitePolicy, YouTubePolicy } from '@cloak/shared';
import {
  PolicyClient,
  SEALED_POLICY,
  SEALED_WEBSITE_POLICY,
  type EffectivePolicy,
  type Fetcher,
} from './policy-client.js';
import { decideNavigation, blockedPageUrl } from './navigation.js';
import { rulesFor, selectorsFor, styleSheetFor, SURFACE_RULES } from './surfaces.js';
import { hostToReport } from './activity.js';
import { VisitReporter, visitUrlFrom } from './visit-reporter.js';

const BLOCKED = 'chrome-extension://abc/blocked.html';

function policy(over: Partial<YouTubePolicy> = {}): YouTubePolicy {
  return {
    enabled: true,
    allowedChannels: ['@3blue1brown'],
    allowedVideos: ['aircAruvnKk'],
    allowedPlaylists: ['PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab'],
    surfaces: {
      shorts: false,
      homeFeed: false,
      recommendations: false,
      trending: false,
      comments: false,
      search: true,
      subscriptions: false,
      liveChat: false,
    },
    blockIfUnfiltered: true,
    ...over,
  };
}

function websitePolicy(over: Partial<WebsitePolicy> = {}): WebsitePolicy {
  return {
    allow: [],
    deny: [],
    allowCategories: [],
    denyCategories: [],
    allowDependencies: false,
    allowLoopback: false,
    allowPrivateNetwork: false,
    defaultAction: 'allow',
    urlRules: [],
    ...over,
  };
}

function effective(
  youtubeOver: Partial<YouTubePolicy> = {},
  websiteOver: Partial<WebsitePolicy> = {},
): EffectivePolicy {
  return { youtube: policy(youtubeOver), website: websitePolicy(websiteOver) };
}

const nav = (url: string, p: EffectivePolicy | null = effective()) =>
  decideNavigation(url, p, { blockedPage: BLOCKED });

describe('navigation — YouTube Fortress', () => {
  it('lets an approved video play', () => {
    expect(nav('https://www.youtube.com/watch?v=aircAruvnKk').kind).toBe('allow');
  });

  it('sends a video that is not approved to the blocked page', () => {
    const action = nav('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(action.kind).toBe('block');
    expect(action.kind === 'block' && action.redirectTo).toContain(BLOCKED);
    expect(action.kind === 'block' && action.redirectTo).toContain(
      'target=https%3A%2F%2Fwww.youtube.com',
    );
  });

  it('blocks a shorts URL even when the video itself is approved', () => {
    // An approved lecture reached through Shorts is still Shorts. The surface is
    // checked before the allowlist, or switching Shorts off would mean nothing.
    expect(nav('https://www.youtube.com/shorts/aircAruvnKk').kind).toBe('block');
  });

  it('blocks the home feed and trending', () => {
    expect(nav('https://www.youtube.com/').kind).toBe('block');
    expect(nav('https://www.youtube.com/feed/trending').kind).toBe('block');
  });

  it('honours a surface that is switched on', () => {
    expect(nav('https://www.youtube.com/results?search_query=fourier').kind).toBe(
      'allow',
    );
  });

  it('allows an approved channel and its playlist', () => {
    expect(nav('https://www.youtube.com/@3blue1brown').kind).toBe('allow');
    expect(
      nav('https://www.youtube.com/playlist?list=PLZHQObOWTQDPD3MizzM2xVFitgF8hE_ab')
        .kind,
    ).toBe('allow');
  });

  it('falls through to the website rules when the Fortress is off', () => {
    // decideYouTube returns null for a disabled Fortress, which is the signal to
    // fall through — an unapproved video would have blocked; off, the site is
    // judged the same as any other, by the website policy alone.
    const p = effective({ enabled: false }, { defaultAction: 'block' });
    expect(nav('https://www.youtube.com/watch?v=dQw4w9WgXcQ', p).kind).toBe('block');
    const allowed = effective({ enabled: false }, { defaultAction: 'allow' });
    expect(nav('https://www.youtube.com/watch?v=dQw4w9WgXcQ', allowed).kind).toBe(
      'allow',
    );
  });

  it('does nothing when no session is running', () => {
    expect(nav('https://www.youtube.com/', null).kind).toBe('allow');
  });

  it('carries the reason to the blocked page', () => {
    const url = blockedPageUrl(BLOCKED, 'https://youtu.be/dQw4w9WgXcQ', {
      verdict: 'block',
      reason: 'youtube-unapproved',
      rule: null,
    });
    const params = new URL(url).searchParams;
    expect(params.get('reason')).toBe('youtube-unapproved');
    expect(params.get('target')).toBe('https://youtu.be/dQw4w9WgXcQ');
  });
});

describe('navigation — ordinary websites (parity plan phase 11a)', () => {
  it('decides a non-YouTube site by the website policy', () => {
    const p = effective({}, { allow: ['github.com'], defaultAction: 'block' });
    expect(nav('https://github.com/', p).kind).toBe('allow');
    expect(nav('https://reddit.com/', p).kind).toBe('block');
  });

  it('carves a per-block exception the same way decideWebsite does', () => {
    const p = effective(
      {},
      {
        deny: ['reddit.com'],
        urlRules: [{ pattern: 'reddit.com/r/study/*', action: 'allow' }],
      },
    );
    expect(nav('https://reddit.com/r/funny', p).kind).toBe('block');
    expect(nav('https://reddit.com/r/study/x', p).kind).toBe('allow');
  });

  it('sends a blocked website to the blocked page with its own reason', () => {
    const p = effective({}, { deny: ['reddit.com'] });
    const action = nav('https://reddit.com/', p);
    expect(action.kind).toBe('block');
    expect(action.kind === 'block' && action.decision.reason).toBe('explicit-deny');
    expect(action.kind === 'block' && action.redirectTo).toContain(
      'target=https%3A%2F%2Freddit.com',
    );
  });

  it('blocks malformed input rather than letting it through', () => {
    // Real navigations always carry a real URL; this is the fail-closed answer
    // (R4) for the input the type system cannot rule out.
    expect(nav('not even a url').kind).toBe('block');
  });

  it('leaves browser-internal and extension pages alone', () => {
    // Neither WebsitePolicy nor the Fortress has an opinion on browser chrome,
    // and blocking chrome://extensions would be the extension locking someone
    // out of removing it — a step past this phase's scope, not a side effect
    // of an unrelated feature.
    const p = effective({}, { defaultAction: 'block' });
    for (const url of [
      'chrome://settings',
      'chrome-extension://abc/blocked.html',
      'edge://extensions',
      'about:blank',
      'data:text/html,hi',
    ]) {
      expect(nav(url, p).kind).toBe('allow');
    }
  });

  it('does apply to file:// URLs', () => {
    const p = effective(
      {},
      {
        defaultAction: 'allow',
        urlRules: [{ pattern: 'file:///C:/Downloads/*', action: 'deny' }],
      },
    );
    expect(nav('file:///C:/Downloads/movie.mp4', p).kind).toBe('block');
    expect(nav('file:///C:/Documents/notes.txt', p).kind).toBe('allow');
  });
});

describe('surface hiding', () => {
  it('hides only the surfaces that are switched off', () => {
    const labels = rulesFor(policy()).map((r) => r.surface);
    expect(labels).toContain('homeFeed');
    expect(labels).toContain('recommendations');
    // Search is on in this policy, so its box stays.
    expect(labels).not.toContain('search');
  });

  it('hides nothing when every surface is allowed', () => {
    const open = policy({
      surfaces: {
        shorts: true,
        homeFeed: true,
        recommendations: true,
        trending: true,
        comments: true,
        search: true,
        subscriptions: true,
        liveChat: true,
      },
    });
    expect(rulesFor(open)).toEqual([]);
    expect(styleSheetFor(open)).toBe('');
  });

  it('hides nothing when the Fortress is off', () => {
    expect(rulesFor(policy({ enabled: false }))).toEqual([]);
  });

  it('covers the sidebar and the end-screen cards, not just the feed', () => {
    // The shelf beside an approved lecture is where an approved lecture becomes
    // an afternoon, and the end-screen cards are the same mechanism after it.
    const css = styleSheetFor(policy());
    expect(css).toContain('#related');
    expect(css).toContain('.ytp-endscreen-content');
    expect(css).toContain('display: none !important');
  });

  it('produces a stylesheet, not a script, so it applies before the page paints', () => {
    expect(styleSheetFor(policy())).toMatch(/\{\n {2}display: none !important;\n\}/);
  });

  it('names every surface exactly once', () => {
    const seen = SURFACE_RULES.map((r) => r.surface);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('has no empty selector lists', () => {
    for (const rule of SURFACE_RULES) expect(rule.selectors.length).toBeGreaterThan(0);
  });

  it('flattens to the same selectors the stylesheet carries', () => {
    for (const selector of selectorsFor(policy())) {
      expect(styleSheetFor(policy())).toContain(selector);
    }
  });
});

describe('talking to the service', () => {
  const ok =
    (body: unknown): Fetcher =>
    // eslint-disable-next-line @typescript-eslint/require-await
    async () => ({ ok: true, status: 200, json: async () => body });

  const client = (fetcher: Fetcher, token: string | null = 'secret') =>
    new PolicyClient({
      fetcher,
      // eslint-disable-next-line @typescript-eslint/require-await
      token: async () => token,
    });

  it('sends no incognito header when nothing was asked to report it', async () => {
    const seen: Record<string, string>[] = [];
    const c = client((_url, init) => {
      seen.push(init.headers);
      return ok({ policy: policy(), website: websitePolicy() })(_url, init);
    });
    await c.refresh();
    expect(seen[0]?.['x-cloak-incognito']).toBeUndefined();
  });

  it('reports incognito access as the literal string the bridge expects', async () => {
    const seen: Record<string, string>[] = [];
    const fetcher: Fetcher = (_url, init) => {
      seen.push(init.headers);
      return ok({ policy: policy(), website: websitePolicy() })(_url, init);
    };
    const withIncognito = (allowed: boolean) =>
      new PolicyClient({
        fetcher,
        // eslint-disable-next-line @typescript-eslint/require-await
        token: async () => 'secret',
        // eslint-disable-next-line @typescript-eslint/require-await
        incognitoAllowed: async () => allowed,
      }).refresh();

    await withIncognito(true);
    expect(seen[0]?.['x-cloak-incognito']).toBe('true');
    await withIncognito(false);
    expect(seen[1]?.['x-cloak-incognito']).toBe('false');
  });

  it('filters using the policies the service sends', async () => {
    const c = client(
      ok({ policy: policy(), website: websitePolicy({ allow: ['x.com'] }) }),
    );
    expect((await c.refresh()).kind).toBe('filtering');
    expect(c.effectivePolicy()?.youtube.allowedChannels).toEqual(['@3blue1brown']);
    expect(c.effectivePolicy()?.website.allow).toEqual(['x.com']);
  });

  it('goes idle when the service says no session is running', async () => {
    const c = client(ok({ policy: null, website: null }));
    expect((await c.refresh()).kind).toBe('idle');
    expect(c.effectivePolicy()).toBeNull();
  });

  it('keeps filtering websites when the session has the Fortress switched off', async () => {
    // Fortress-off used to mean the whole extension went idle. That was fine
    // while YouTube was the only surface filtered; now a session with the
    // Fortress off still has a website allowlist, so this must stay 'filtering'
    // — decideYouTube's own null-for-disabled is what lets YouTube fall through
    // to the website rules underneath it (see navigation.ts).
    const c = client(
      ok({ policy: policy({ enabled: false }), website: websitePolicy() }),
    );
    const state = await c.refresh();
    expect(state.kind).toBe('filtering');
  });

  it('SEALS when the service cannot be reached — it does not open up', async () => {
    // The whole fail-closed design. An extension that fell back to "no policy, so
    // allow" would be a filter anyone disables by blocking one localhost port.
    const c = client(() => Promise.reject(new Error('ECONNREFUSED')));
    const state = await c.refresh();
    expect(state.kind).toBe('sealed');
    expect(state.kind === 'sealed' && state.reason).toContain('not reachable');
    expect(c.effectivePolicy()).toEqual({
      youtube: SEALED_POLICY,
      website: SEALED_WEBSITE_POLICY,
    });
  });

  it('refuses every YouTube URL while sealed', async () => {
    const c = client(() => Promise.reject(new Error('ECONNREFUSED')));
    await c.refresh();
    const sealed = c.effectivePolicy();
    for (const url of [
      'https://www.youtube.com/',
      'https://www.youtube.com/watch?v=aircAruvnKk',
      'https://youtu.be/aircAruvnKk',
      'https://www.youtube.com/@3blue1brown',
      'https://www.youtube.com/results?search_query=anything',
    ]) {
      expect(nav(url, sealed).kind).toBe('block');
    }
  });

  it('refuses every ordinary website while sealed too', async () => {
    const c = client(() => Promise.reject(new Error('ECONNREFUSED')));
    await c.refresh();
    const sealed = c.effectivePolicy();
    for (const url of [
      'https://github.com/',
      'https://example.com/',
      'http://localhost/',
    ]) {
      expect(nav(url, sealed).kind).toBe('block');
    }
  });

  it('seals when it was installed without Cloak s managed policy', async () => {
    // No token means a sideloaded copy, or one left behind after an uninstall.
    // It cannot be the filter, so it refuses rather than pretending to be one.
    const c = client(ok({ policy: policy(), website: websitePolicy() }), null);
    const state = await c.refresh();
    expect(state.kind).toBe('sealed');
    expect(state.kind === 'sealed' && state.reason).toContain('managed storage');
  });

  it('seals when the service refuses it', async () => {
    const c = client(
      // eslint-disable-next-line @typescript-eslint/require-await
      async () => ({ ok: false, status: 403, json: async () => ({}) }),
    );
    expect((await c.refresh()).kind).toBe('sealed');
  });

  it('seals on a reply it cannot read', async () => {
    for (const body of [
      null,
      'nope',
      { policy: 42 },
      { policy: { enabled: 'yes' } },
      { policy: policy() }, // no `website` at all
      { policy: policy(), website: 42 },
      { policy: policy(), website: { defaultAction: 'block' } }, // missing allow/deny/urlRules
    ]) {
      const c = client(ok(body));
      expect((await c.refresh()).kind).toBe('sealed');
    }
    const broken = client(
      // eslint-disable-next-line @typescript-eslint/require-await
      async () => ({
        ok: true,
        status: 200,
        json: () => Promise.reject(new Error('not json')),
      }),
    );
    expect((await broken.refresh()).kind).toBe('sealed');
  });

  it('starts sealed, before it has asked anything', () => {
    expect(client(ok({ policy: null, website: null })).state.kind).toBe('sealed');
  });
});

describe('hostToReport (parity plan phase 13)', () => {
  it('reports an ordinary http(s) host', () => {
    expect(hostToReport('https://reddit.com/r/all')).toBe('reddit.com');
    expect(hostToReport('http://example.com/')).toBe('example.com');
  });

  it('reports nothing for browser chrome, other extensions, or non-web schemes', () => {
    for (const url of [
      'chrome://settings/',
      'chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef/blocked.html',
      'about:blank',
      'data:text/plain,hello',
      'file:///C:/Users/me/notes.txt',
    ]) {
      expect(hostToReport(url)).toBeNull();
    }
  });

  it('reports nothing for loopback or private-network addresses', () => {
    for (const url of [
      'http://localhost:3000/',
      'http://127.0.0.1:8080/',
      'http://192.168.1.1/admin',
      'http://router.local/',
    ]) {
      expect(hostToReport(url)).toBeNull();
    }
  });

  it('reports nothing for undefined, empty, or unparseable input', () => {
    expect(hostToReport(undefined)).toBeNull();
    expect(hostToReport('')).toBeNull();
    expect(hostToReport('not a url at all')).toBeNull();
  });

  it('normalises case, the same way the rest of the policy matching does', () => {
    expect(hostToReport('https://Reddit.COM/')).toBe(hostToReport('https://reddit.com/'));
  });
});

describe('visitUrlFrom (parity plan phase 13)', () => {
  it('swaps /policy for /visit on the same host and port', () => {
    expect(visitUrlFrom('http://127.0.0.1:47113/policy')).toBe(
      'http://127.0.0.1:47113/visit',
    );
  });
});

describe('VisitReporter', () => {
  const REPORT = {
    target: 'reddit.com',
    startedAtWallClock: 0,
    endedAtWallClock: 5 * 60_000,
    incognito: false,
  };

  it('posts the report with the token, to the visit URL', async () => {
    const calls: { url: string; init: unknown }[] = [];
    const fetcher: Fetcher = (url, init) => {
      calls.push({ url, init });
      return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) });
    };
    const reporter = new VisitReporter({
      url: 'http://127.0.0.1:47113/visit',
      token: () => Promise.resolve('secret'),
      fetcher,
    });
    await reporter.report(REPORT);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://127.0.0.1:47113/visit');
    const init = calls[0]?.init as {
      headers: Record<string, string>;
      method: string;
      body: string;
    };
    expect(init.method).toBe('POST');
    expect(init.headers['x-cloak-token']).toBe('secret');
    expect(JSON.parse(init.body)).toEqual(REPORT);
  });

  it('sends nothing when there is no token — sealed means no filter to report from', async () => {
    const calls: unknown[] = [];
    const fetcher: Fetcher = (url) => {
      calls.push(url);
      return Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) });
    };
    const reporter = new VisitReporter({ token: () => Promise.resolve(null), fetcher });
    await reporter.report(REPORT);
    expect(calls).toEqual([]);
  });

  it('never throws when the network call fails', async () => {
    const reporter = new VisitReporter({
      token: () => Promise.resolve('secret'),
      fetcher: () => Promise.reject(new Error('ECONNREFUSED')),
    });
    await expect(reporter.report(REPORT)).resolves.toBeUndefined();
  });

  it('never throws when the token lookup itself rejects', async () => {
    const reporter = new VisitReporter({
      token: () => Promise.reject(new Error('storage unavailable')),
      fetcher: () =>
        Promise.resolve({ ok: true, status: 204, json: () => Promise.resolve({}) }),
    });
    await expect(reporter.report(REPORT)).resolves.toBeUndefined();
  });
});
