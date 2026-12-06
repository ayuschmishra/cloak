/**
 * Phase 11a exit test 1: path, wildcard, keyword and `*.*`-with-exceptions
 * cases against `decideWebsite`, including the `notexample.com` subdomain
 * trap Phase 1 already caught once.
 *
 * The exhaustive suite lives next to the code —
 * `packages/shared/src/policy/website-matcher.test.ts` — the same split
 * phase 9 and phase 10 use for their own exit test 1: the fine detail (every
 * wildcard form, every tier of the specificity scale, the IP-literal
 * suffix-match guard) is a unit-test's job. This file restates the exit test
 * at the level the plan states it, so a reader of `PARITY_PLAN.md` can find
 * the one file that answers "is exit test 1 satisfied" without reading the
 * whole matcher's test suite.
 */
import { describe, expect, it } from 'vitest';
import { decideWebsite, type WebsitePolicy } from '@cloak/shared';

function policy(over: Partial<WebsitePolicy> = {}): WebsitePolicy {
  return {
    allow: [],
    deny: [],
    allowCategories: [],
    denyCategories: [],
    allowDependencies: false,
    allowLoopback: false,
    allowPrivateNetwork: false,
    defaultAction: 'block',
    urlRules: [],
    ...over,
  };
}

function verdict(p: WebsitePolicy, url: string): string {
  return decideWebsite(url, p).verdict;
}

describe('exit test 1 — decideWebsite', () => {
  it('the notexample.com subdomain trap', () => {
    // The exact bypass phase 1's host matcher was built to close: a suffix
    // match without a dot boundary would let "notexample.com" ride in on an
    // allow rule for "example.com". Restated here because a URL-rule host or
    // a TLD wildcard is a second, independent place the same mistake could
    // have been reintroduced.
    const allow = policy({ allow: ['example.com'] });
    expect(verdict(allow, 'https://notexample.com')).toBe('block');
    expect(verdict(allow, 'https://example.com')).toBe('allow');

    const tldWildcard = policy({ urlRules: [{ pattern: 'example.*', action: 'allow' }] });
    expect(verdict(tldWildcard, 'https://notexample.com')).toBe('block');
    expect(verdict(tldWildcard, 'https://example.com')).toBe('allow');
  });

  it('path rules', () => {
    const p = policy({
      allow: ['example.com'],
      urlRules: [{ pattern: 'example.com/admin/*', action: 'deny' }],
    });
    expect(verdict(p, 'https://example.com/blog')).toBe('allow');
    expect(verdict(p, 'https://example.com/admin/danger')).toBe('block');
  });

  it('a `*` wildcard in any position', () => {
    const midLabel = policy({ urlRules: [{ pattern: 'ex*le.com', action: 'allow' }] });
    expect(verdict(midLabel, 'https://example.com')).toBe('allow');

    const midPath = policy({
      defaultAction: 'allow',
      urlRules: [{ pattern: 'example.com/*/secret', action: 'deny' }],
    });
    expect(verdict(midPath, 'https://example.com/a/secret')).toBe('block');
    expect(verdict(midPath, 'https://example.com/a/b/secret')).toBe('block');
    expect(verdict(midPath, 'https://example.com/a/notsecret')).toBe('allow');
  });

  it('keyword rules', () => {
    const p = policy({
      defaultAction: 'allow',
      urlRules: [{ pattern: 'keyword:exam-portal', action: 'deny' }],
    });
    expect(verdict(p, 'https://cheat.example/exam-portal/answers')).toBe('block');
    expect(verdict(p, 'https://cheat.example/other')).toBe('allow');
  });

  it('`*.*` as "everything", with an exception carved out of it', () => {
    const p = policy({
      defaultAction: 'block',
      urlRules: [
        { pattern: '*.*', action: 'deny' },
        { pattern: 'nptel.ac.in', action: 'allow' },
      ],
    });
    expect(verdict(p, 'https://reddit.com')).toBe('block');
    expect(verdict(p, 'https://nptel.ac.in')).toBe('allow');
  });

  it('file:// rules', () => {
    const p = policy({
      defaultAction: 'allow',
      urlRules: [{ pattern: 'file:///C:/Downloads/*', action: 'deny' }],
    });
    expect(verdict(p, 'file:///C:/Downloads/movie.mp4')).toBe('block');
    expect(verdict(p, 'file:///C:/Documents/notes.txt')).toBe('allow');
  });
});
