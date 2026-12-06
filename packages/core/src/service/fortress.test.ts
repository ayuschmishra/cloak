import { afterEach, describe, expect, it } from 'vitest';
import { STUDY_POLICY, CUSTOM_POLICY } from '../policy/defaults.js';
import { ExtensionBridge, authorise, type VisitReport } from './extension-bridge.js';
import { CLOAK_EXTENSION_IDS } from '../enforce/blocklist.js';
import {
  FILTER_TIMEOUT_MS,
  WEBSITE_FILTER_TIMEOUT_MS,
  YOUTUBE_HOSTS,
  describeFilter,
  describeWebsiteFilter,
  filterStatus,
  insistsOnFiltering,
  websiteFilterStatus,
} from './youtube-guard.js';
import { planFor } from './enforcer.js';
import { blockedHostsFor } from '../enforce/hosts.js';
import { FakeMonotonicClock } from '../clock/monotonic-clock.js';

const EXTENSION_ID = 'a'.repeat(32);
const ORIGIN = `chrome-extension://${EXTENSION_ID}`;
const TOKEN = 'a-long-shared-secret';

describe('who may talk to the bridge', () => {
  const expected = { token: TOKEN, allowedExtensionIds: [EXTENSION_ID] };
  const check = (headers: Record<string, string>) => authorise(headers, expected);

  it('accepts the bundled extension with the right token', () => {
    expect(check({ origin: ORIGIN, 'x-cloak-token': TOKEN })).toEqual({ ok: true });
  });

  it('accepts the real, pinned extension id — not just an id-shaped fixture', () => {
    // packages/extension/src/manifest.json's `key` field is the public half of
    // scripts/generate-extension-key.mjs's output; this is the hash of it. A
    // real Chromium loading dist-ext/ derives this same id from that same key —
    // see tests/phase11/website-extension.test.ts, which checks the other
    // direction. If either ever drifts from the other, every real request from
    // the actual extension gets refused here, silently, until someone notices
    // the bridge never sees a heartbeat.
    const real = { token: TOKEN, allowedExtensionIds: CLOAK_EXTENSION_IDS };
    for (const id of CLOAK_EXTENSION_IDS) {
      expect(
        authorise({ origin: `chrome-extension://${id}`, 'x-cloak-token': TOKEN }, real),
      ).toEqual({ ok: true });
    }
  });

  it('refuses a web page, which is the attacker that matters', () => {
    // A localhost server inside a browser is reachable by every site the user
    // visits. Browsers set Origin themselves and forbid script from overriding
    // it, so this check is the one that actually holds against a page.
    for (const origin of [
      'https://example.com',
      'https://www.youtube.com',
      'http://127.0.0.1:47113',
      'null',
    ]) {
      const verdict = check({ origin, 'x-cloak-token': TOKEN });
      expect(verdict.ok).toBe(false);
      expect(verdict.ok === false && verdict.status).toBe(403);
    }
  });

  it('refuses a different extension, even with the token', () => {
    const other = `chrome-extension://${'b'.repeat(32)}`;
    expect(check({ origin: other, 'x-cloak-token': TOKEN }).ok).toBe(false);
  });

  it('refuses something with no Origin at all', () => {
    // curl can omit it; a browser context cannot.
    expect(check({ 'x-cloak-token': TOKEN }).ok).toBe(false);
  });

  it('refuses a wrong or missing token', () => {
    expect(check({ origin: ORIGIN }).ok).toBe(false);
    expect(check({ origin: ORIGIN, 'x-cloak-token': 'wrong' }).ok).toBe(false);
    // Same length as the real one, so this is the comparison and not the length.
    expect(check({ origin: ORIGIN, 'x-cloak-token': 'x'.repeat(TOKEN.length) }).ok).toBe(
      false,
    );
  });

  it('refuses an origin shaped like an extension id but not one', () => {
    for (const origin of [
      'chrome-extension://short',
      `chrome-extension://${'z'.repeat(32)}`, // z is outside the a–p alphabet
      `chrome-extension://${'a'.repeat(31)}`,
    ]) {
      expect(check({ origin, 'x-cloak-token': TOKEN }).ok).toBe(false);
    }
  });

  it('refuses everything when no extension id is trusted yet', () => {
    // The shipped list is empty until Cloak's extension is signed. That is the
    // fail-closed state: nothing can prove it is the filter.
    expect(
      authorise(
        { origin: ORIGIN, 'x-cloak-token': TOKEN },
        { token: TOKEN, allowedExtensionIds: [] },
      ).ok,
    ).toBe(false);
  });
});

describe('the bridge over a real socket', () => {
  let bridge: ExtensionBridge | null = null;
  afterEach(async () => {
    await bridge?.stop();
    bridge = null;
  });

  const start = async (
    policy: () => ReturnType<() => typeof STUDY_POLICY.youtube | null>,
    website: () => ReturnType<() => typeof STUDY_POLICY.websites | null> = () => null,
    onVisit?: (report: VisitReport) => void,
  ) => {
    const clock = new FakeMonotonicClock(1000);
    const b = new ExtensionBridge({
      token: TOKEN,
      clock,
      allowedExtensionIds: [EXTENSION_ID],
      // Port 0 lets the OS pick, so tests never collide with each other or with
      // a real service. Production uses the fixed port, which the extension must
      // know in advance.
      port: 0,
      policy,
      website,
      ...(onVisit === undefined ? {} : { onVisit }),
    });
    await b.start();
    bridge = b;
    return { bridge: b, clock };
  };

  it('serves the policy and records that the filter is alive', async () => {
    const { bridge: b, clock } = await start(
      () => STUDY_POLICY.youtube,
      () => STUDY_POLICY.websites,
    );
    expect(b.lastSeenMonotonic).toBeNull();

    const port = b.boundPort ?? 0;
    clock.advance(500);
    const res = await fetch(`http://127.0.0.1:${String(port)}/policy`, {
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      policy: STUDY_POLICY.youtube,
      website: STUDY_POLICY.websites,
    });
    // Fetching the policy *is* the heartbeat: an extension that is not asking
    // what to block is not filtering anything.
    expect(b.lastSeenMonotonic).toBe(1500);
  });

  it('starts with no opinion on incognito, and records what the extension reports', async () => {
    const { bridge: b } = await start(() => STUDY_POLICY.youtube);
    expect(b.incognitoAllowed).toBeNull();

    const port = b.boundPort ?? 0;
    await fetch(`http://127.0.0.1:${String(port)}/policy`, {
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN, 'x-cloak-incognito': 'true' },
    });
    expect(b.incognitoAllowed).toBe(true);

    await fetch(`http://127.0.0.1:${String(port)}/policy`, {
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN, 'x-cloak-incognito': 'false' },
    });
    expect(b.incognitoAllowed).toBe(false);
  });

  it('treats a missing incognito header on one request as "unchanged", not "reset"', async () => {
    // The header is per-request, but the fact it reports is a standing
    // permission that does not flap request to request. A worker restarting
    // mid-poll and momentarily omitting the header should not make a session
    // that was confirmed covered read as uncovered again for no reason.
    const { bridge: b } = await start(() => STUDY_POLICY.youtube);
    const port = b.boundPort ?? 0;
    await fetch(`http://127.0.0.1:${String(port)}/policy`, {
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN, 'x-cloak-incognito': 'true' },
    });
    expect(b.incognitoAllowed).toBe(true);

    await fetch(`http://127.0.0.1:${String(port)}/policy`, {
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN },
    });
    expect(b.incognitoAllowed).toBe(true);
  });

  it('refuses to treat anything but the literal string "true" as granted', async () => {
    const { bridge: b } = await start(() => STUDY_POLICY.youtube);
    const port = b.boundPort ?? 0;
    for (const value of ['True', 'TRUE', '1', 'yes']) {
      await fetch(`http://127.0.0.1:${String(port)}/policy`, {
        headers: { origin: ORIGIN, 'x-cloak-token': TOKEN, 'x-cloak-incognito': value },
      });
      expect(b.incognitoAllowed).toBe(false);
    }
  });

  it('does not count a refused request as the filter being alive', async () => {
    const { bridge: b } = await start(() => STUDY_POLICY.youtube);
    const port = b.boundPort ?? 0;
    const res = await fetch(`http://127.0.0.1:${String(port)}/policy`, {
      headers: { origin: 'https://example.com' },
    });
    expect(res.status).toBe(403);
    expect(b.lastSeenMonotonic).toBeNull();
  });

  it('says nothing useful in a refusal', async () => {
    const { bridge: b } = await start(() => null);
    const res = await fetch(`http://127.0.0.1:${String(b.boundPort ?? 0)}/policy`, {
      headers: { origin: ORIGIN, 'x-cloak-token': 'wrong' },
    });
    // A refusal that explained itself would be a way to learn the token's length
    // or which extension id is accepted.
    expect(await res.text()).toBe('{"error":"refused"}');
  });

  it('reports no policy when no session is running', async () => {
    const { bridge: b } = await start(() => null);
    const res = await fetch(`http://127.0.0.1:${String(b.boundPort ?? 0)}/policy`, {
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN },
    });
    expect(await res.json()).toEqual({ policy: null, website: null });
  });
});

describe('POST /visit (parity plan phase 13)', () => {
  let bridge: ExtensionBridge | null = null;
  afterEach(async () => {
    await bridge?.stop();
    bridge = null;
  });

  const REPORT = {
    target: 'reddit.com',
    startedAtWallClock: 1_000,
    endedAtWallClock: 6_000,
    incognito: false,
  };

  const startWith = async (onVisit: (report: unknown) => void) => {
    const clock = new FakeMonotonicClock(1000);
    const b = new ExtensionBridge({
      token: TOKEN,
      clock,
      allowedExtensionIds: [EXTENSION_ID],
      port: 0,
      policy: () => null,
      website: () => null,
      onVisit,
    });
    await b.start();
    bridge = b;
    return b;
  };

  const post = (port: number, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${String(port)}/visit`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN, ...headers },
      body: JSON.stringify(body),
    });

  it('accepts a well-formed report and forwards it', async () => {
    const seen: unknown[] = [];
    const b = await startWith((r) => seen.push(r));
    const res = await post(b.boundPort ?? 0, REPORT);
    expect(res.status).toBe(204);
    expect(seen).toEqual([REPORT]);
  });

  it('defaults incognito to false rather than requiring the field', async () => {
    const seen: unknown[] = [];
    const b = await startWith((r) => seen.push(r));
    const { incognito: _drop, ...withoutIncognito } = REPORT;
    await post(b.boundPort ?? 0, withoutIncognito);
    expect(seen).toEqual([{ ...REPORT, incognito: false }]);
  });

  it('refuses the same way /policy does when the origin is wrong', async () => {
    const seen: unknown[] = [];
    const b = await startWith((r) => seen.push(r));
    const res = await fetch(`http://127.0.0.1:${String(b.boundPort ?? 0)}/visit`, {
      method: 'POST',
      headers: { origin: 'https://example.com' },
      body: JSON.stringify(REPORT),
    });
    expect(res.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it('refuses GET on /visit', async () => {
    const seen: unknown[] = [];
    const b = await startWith((r) => seen.push(r));
    const res = await fetch(`http://127.0.0.1:${String(b.boundPort ?? 0)}/visit`, {
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN },
    });
    expect(res.status).toBe(405);
    expect(seen).toEqual([]);
  });

  it('rejects malformed JSON without forwarding anything', async () => {
    const seen: unknown[] = [];
    const b = await startWith((r) => seen.push(r));
    const res = await fetch(`http://127.0.0.1:${String(b.boundPort ?? 0)}/visit`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'x-cloak-token': TOKEN },
      body: 'not json',
    });
    expect(res.status).toBe(400);
    expect(seen).toEqual([]);
  });

  it('rejects a report missing a required field', async () => {
    const seen: unknown[] = [];
    const b = await startWith((r) => seen.push(r));
    const { target: _drop, ...incomplete } = REPORT;
    const res = await post(b.boundPort ?? 0, incomplete);
    expect(res.status).toBe(400);
    expect(seen).toEqual([]);
  });

  it('rejects an oversized body outright', async () => {
    const seen: unknown[] = [];
    const b = await startWith((r) => seen.push(r));
    const res = await post(b.boundPort ?? 0, { ...REPORT, target: 'x'.repeat(10_000) });
    expect(res.status).toBe(413);
    expect(seen).toEqual([]);
  });

  it('never counts a visit report as the policy-filter heartbeat', async () => {
    // Reporting a visit proves the extension can see tabs, not that it is
    // still fetching policy — the one thing the escalation ladder actually
    // needs to know. See the identical reasoning in extension-bridge.ts.
    const b = await startWith(() => undefined);
    expect(b.lastSeenMonotonic).toBeNull();
    await post(b.boundPort ?? 0, REPORT);
    expect(b.lastSeenMonotonic).toBeNull();
  });

  it('works with no onVisit wired up at all', async () => {
    const clock = new FakeMonotonicClock(1000);
    const b = new ExtensionBridge({
      token: TOKEN,
      clock,
      allowedExtensionIds: [EXTENSION_ID],
      port: 0,
      policy: () => null,
      website: () => null,
    });
    await b.start();
    bridge = b;
    const res = await post(b.boundPort ?? 0, REPORT);
    expect(res.status).toBe(204);
  });
});

describe('is the filter running', () => {
  const now = 100_000;

  it('says nothing is needed when the Fortress is off', () => {
    expect(filterStatus(CUSTOM_POLICY, null, now).required).toBe(false);
    expect(describeFilter(filterStatus(CUSTOM_POLICY, null, now))).toBeNull();
  });

  it('counts a recent check-in as running', () => {
    const status = filterStatus(STUDY_POLICY, now - 5_000, now);
    expect(status).toMatchObject({ required: true, running: true, blockOutright: false });
    expect(describeFilter(status)).toBeNull();
  });

  it('counts silence as gone, once past the timeout', () => {
    expect(filterStatus(STUDY_POLICY, now - FILTER_TIMEOUT_MS, now).running).toBe(true);
    expect(filterStatus(STUDY_POLICY, now - FILTER_TIMEOUT_MS - 1, now).running).toBe(
      false,
    );
  });

  it('treats never having heard from it as gone', () => {
    const status = filterStatus(STUDY_POLICY, null, now);
    expect(status.running).toBe(false);
    expect(status.lastSeenAgoMs).toBeNull();
    expect(describeFilter(status)).toMatch(/not running/);
  });
});

describe('what happens when the filter is gone', () => {
  it('blocks YouTube outright when the policy says it would rather', () => {
    // STUDY has blockIfUnfiltered on. An unfiltered YouTube is worse than none.
    expect(insistsOnFiltering(STUDY_POLICY)).toBe(true);
    expect(filterStatus(STUDY_POLICY, null, 0).blockOutright).toBe(true);
  });

  it('leaves it unfiltered when the policy would rather have that', () => {
    const lenient = {
      ...STUDY_POLICY,
      youtube: { ...STUDY_POLICY.youtube, blockIfUnfiltered: false },
    };
    expect(insistsOnFiltering(lenient)).toBe(false);
    const status = filterStatus(lenient, null, 0);
    expect(status.blockOutright).toBe(false);
    expect(describeFilter(status)).toMatch(/unfiltered for this session/);
  });

  it('overrides that at Maximum, which cannot have a hole a checkbox opens', () => {
    const maximum = {
      ...STUDY_POLICY,
      lockdown: 'maximum' as const,
      youtube: { ...STUDY_POLICY.youtube, blockIfUnfiltered: false },
    };
    expect(insistsOnFiltering(maximum)).toBe(true);
  });

  it('puts every YouTube host into the hosts file — the fail-closed case', () => {
    // The exit test for this phase. Not just youtube.com: sinking that alone
    // leaves m.youtube.com and youtu.be working, which is a block that looks
    // like it worked and did not.
    const filtered = blockedHostsFor(planFor(STUDY_POLICY, 'sess-1', false));
    const unfiltered = blockedHostsFor(planFor(STUDY_POLICY, 'sess-1', true));

    for (const host of YOUTUBE_HOSTS) {
      expect(filtered).not.toContain(host);
      expect(unfiltered).toContain(host);
    }
    expect(unfiltered).toContain('www.youtube.com');
    expect(unfiltered).toContain('youtu.be');
    expect(unfiltered).toContain('googlevideo.com');
  });

  it('is not exempted by an allowlist entry for youtube.com', () => {
    // "Allow youtube.com" means "allow the filtered YouTube", and when the filter
    // is gone there isn't one. The escalation is applied after the allowlist for
    // exactly this reason.
    const allowsYouTube = {
      ...STUDY_POLICY,
      websites: { ...STUDY_POLICY.websites, allow: ['youtube.com'] },
    };
    const hosts = blockedHostsFor(planFor(allowsYouTube, 'sess-1', true));
    expect(hosts).toContain('youtube.com');
  });

  it('leaves the hosts file alone again once the filter comes back', () => {
    const before = blockedHostsFor(planFor(STUDY_POLICY, 'sess-1', false));
    const during = blockedHostsFor(planFor(STUDY_POLICY, 'sess-1', true));
    const after = blockedHostsFor(planFor(STUDY_POLICY, 'sess-1', false));
    expect(after).toEqual(before);
    expect(during.length).toBeGreaterThan(before.length);
  });
});

describe('the Fortress and the hosts file agree about who governs YouTube', () => {
  it('leaves YouTube reachable while the filter is running', () => {
    // The bug this test exists for: `youtube.com` is a seeded distraction, and
    // under an allowlist policy every seeded distraction is sunk in the hosts
    // file. The shipped Study profile turns the Fortress on and approves four
    // channels — while sinking youtube.com — so 3Blue1Brown was unreachable in
    // the profile that explicitly allows it. The feature could not have worked
    // in the configuration it ships in.
    const hosts = blockedHostsFor(planFor(STUDY_POLICY, 'sess-1', false));
    expect(STUDY_POLICY.youtube.enabled).toBe(true);
    expect(hosts).not.toContain('youtube.com');
    expect(hosts).not.toContain('www.youtube.com');
    expect(hosts).not.toContain('youtu.be');
    // Everything else on the distraction list is still sunk.
    expect(hosts).toContain('reddit.com');
  });

  it('still sinks YouTube when the Fortress is off', () => {
    const off = {
      ...STUDY_POLICY,
      youtube: { ...STUDY_POLICY.youtube, enabled: false },
    };
    expect(blockedHostsFor(planFor(off, 'sess-1', false))).toContain('youtube.com');
  });

  it('has no state where YouTube is both unreachable and expected to be filtered', () => {
    // The two branches are exhaustive on purpose. A third state — sunk at the
    // hosts file while the extension believes it is filtering — would be a
    // session that reports a working Fortress over a site the browser cannot
    // even resolve.
    for (const blockOutright of [false, true]) {
      const plan = planFor(STUDY_POLICY, 'sess-1', blockOutright);
      const sunk = blockedHostsFor(plan).includes('youtube.com');
      const filterExpected = plan.policy.youtube.enabled && !blockOutright;
      expect(sunk && filterExpected).toBe(false);
    }
  });
});

describe('websiteFilterStatus (parity plan phase 11b)', () => {
  const now = 100_000;
  // A context that reports everything fine except what a test overrides —
  // most tests below are about ONE gap, and would otherwise all fail on the
  // unrelated "incognito never reported" default (see the dedicated test for
  // that default's own behaviour, further down).
  const CLEAN = { unsupportedBrowserRunning: false, incognitoAllowed: true };

  it('says nothing is needed below Strict — Light is a denylist, not a promise', () => {
    expect(websiteFilterStatus(CUSTOM_POLICY, null, now, CLEAN).required).toBe(false);
    expect(websiteFilterStatus(CUSTOM_POLICY, null, now, CLEAN).blockOutright).toBe(
      false,
    );
    expect(
      describeWebsiteFilter(websiteFilterStatus(CUSTOM_POLICY, null, now, CLEAN)),
    ).toBeNull();
  });

  it('is required at Strict — no checkbox to defer to, unlike the Fortress', () => {
    const status = websiteFilterStatus(STUDY_POLICY, now - 1, now, CLEAN);
    expect(status.required).toBe(true);
    expect(status.running).toBe(true);
    expect(status.blockOutright).toBe(false);
  });

  it('counts silence past the timeout as gone', () => {
    const recent = websiteFilterStatus(
      STUDY_POLICY,
      now - WEBSITE_FILTER_TIMEOUT_MS,
      now,
      CLEAN,
    );
    expect(recent.running).toBe(true);
    const stale = websiteFilterStatus(
      STUDY_POLICY,
      now - WEBSITE_FILTER_TIMEOUT_MS - 1,
      now,
      CLEAN,
    );
    expect(stale.running).toBe(false);
    expect(stale.blockOutright).toBe(true);
    expect(stale.reason).toBe('unheard');
    expect(describeWebsiteFilter(stale)).toMatch(/stopped responding/);
  });

  it('treats never having heard from it as gone', () => {
    const status = websiteFilterStatus(STUDY_POLICY, null, now, CLEAN);
    expect(status.blockOutright).toBe(true);
    expect(status.reason).toBe('unheard');
    expect(describeWebsiteFilter(status)).toMatch(/not running/);
  });

  it('blocks outright when an unsupported browser is open, heartbeat aside', () => {
    const status = websiteFilterStatus(STUDY_POLICY, now, now, {
      unsupportedBrowserRunning: true,
      incognitoAllowed: true,
    });
    expect(status.running).toBe(false);
    expect(status.blockOutright).toBe(true);
    expect(status.reason).toBe('unsupported-browser');
    expect(describeWebsiteFilter(status)).toMatch(/unsupported browser/);
  });

  it('blocks outright when incognito access was explicitly refused', () => {
    const status = websiteFilterStatus(STUDY_POLICY, now, now, {
      unsupportedBrowserRunning: false,
      incognitoAllowed: false,
    });
    expect(status.blockOutright).toBe(true);
    expect(status.reason).toBe('incognito-not-covered');
    expect(describeWebsiteFilter(status)).toMatch(/Incognito/);
  });

  it('treats "never reported" the same as "not granted" for incognito — R4', () => {
    // The default context (`NO_CONTEXT`) is exactly this: an extension build
    // that predates incognito reporting, or one that has not made its first
    // report yet, looks identical to one that was asked and said no. Assuming
    // the friendlier answer for an unconfirmed permission is the opposite of
    // fail-closed, so this is deliberate, not an oversight to fix later.
    const status = websiteFilterStatus(STUDY_POLICY, now, now);
    expect(status.blockOutright).toBe(true);
    expect(status.reason).toBe('incognito-not-covered');
  });

  it('reports the heartbeat reason over the others when more than one is true', () => {
    const status = websiteFilterStatus(STUDY_POLICY, null, now, {
      unsupportedBrowserRunning: true,
      incognitoAllowed: false,
    });
    expect(status.reason).toBe('unheard');
  });
});
