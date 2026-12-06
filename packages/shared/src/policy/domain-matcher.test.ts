import { describe, expect, it } from 'vitest';
import { CompiledWebsitePolicy } from './domain-matcher.js';
import type { WebsitePolicy } from '../types/policy.js';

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

const compile = (over: Partial<WebsitePolicy> = {}): CompiledWebsitePolicy =>
  CompiledWebsitePolicy.compile(policy(over));

const verdict = (p: CompiledWebsitePolicy, host: string): string =>
  p.decide(host).verdict;

describe('allowlist basics', () => {
  const p = compile({ allow: ['github.com', 'arxiv.org'] });

  it.each([
    'github.com',
    'www.github.com',
    'api.github.com',
    'gist.github.com',
    'a.b.c.github.com',
    'https://github.com/user/repo',
    'GitHub.com',
    'github.com.',
    'github.com:443',
  ])('allows %s', (host) => expect(verdict(p, host)).toBe('allow'));

  it.each(['reddit.com', 'youtube.com', 'twitter.com'])('blocks %s', (host) =>
    expect(verdict(p, host)).toBe('block'),
  );

  it('reports which rule allowed it, so the UI can explain the decision', () => {
    expect(p.decide('api.github.com')).toEqual({
      verdict: 'allow',
      reason: 'explicit-allow',
      rule: 'github.com',
    });
  });
});

describe('subdomain confusion — the classic allowlist bypass', () => {
  const p = compile({ allow: ['example.com'] });

  it.each([
    'notexample.com',
    'myexample.com',
    'example.com.attacker.net',
    'example.company.com',
    'exampleXcom.net',
    'wwwexample.com',
  ])('does not let %s through', (host) => {
    expect(verdict(p, host)).toBe('block');
  });

  it('still allows the legitimate subdomains', () => {
    expect(verdict(p, 'www.example.com')).toBe('allow');
    expect(verdict(p, 'deeply.nested.example.com')).toBe('allow');
  });
});

describe('wildcard rules', () => {
  const p = compile({ allow: ['*.example.com'] });

  it('covers subdomains', () => expect(verdict(p, 'www.example.com')).toBe('allow'));
  it('does not cover the apex', () => expect(verdict(p, 'example.com')).toBe('block'));
});

describe('deny beats allow', () => {
  const p = compile({
    allow: ['example.com'],
    deny: ['ads.example.com'],
  });

  it('allows the parent', () => expect(verdict(p, 'example.com')).toBe('allow'));
  it('blocks the specifically denied child', () =>
    expect(verdict(p, 'ads.example.com')).toBe('block'));
  it('blocks below the denied child too', () =>
    expect(verdict(p, 'a.ads.example.com')).toBe('block'));
  it('reports the deny rule', () =>
    expect(p.decide('ads.example.com').reason).toBe('explicit-deny'));
});

describe('IP literals', () => {
  it('never suffix-matches an IP against a shorter IP rule', () => {
    // Regression guard. Label-walking a hostname is correct; label-walking an IP
    // would make the rule `1.1` match 192.168.1.1 and half the internet besides.
    const p = compile({ allow: ['1.1'] });
    expect(verdict(p, '192.168.1.1')).toBe('block');
    expect(verdict(p, '8.8.1.1')).toBe('block');
  });

  it('matches an IP rule exactly', () => {
    const p = compile({ allow: ['8.8.8.8'] });
    expect(verdict(p, '8.8.8.8')).toBe('allow');
    expect(verdict(p, '8.8.8.9')).toBe('block');
  });

  it('does not let a domain rule match an IP', () => {
    const p = compile({ allow: ['com'] });
    expect(verdict(p, '10.0.0.1')).toBe('block');
  });
});

describe('loopback and private network exemptions', () => {
  it('blocks localhost when the exemption is off', () => {
    expect(verdict(compile({}), 'localhost')).toBe('block');
  });

  it('allows localhost when the exemption is on, so local dev servers keep working', () => {
    const p = compile({ allowLoopback: true });
    expect(p.decide('localhost').reason).toBe('loopback-allow');
    expect(verdict(p, '127.0.0.1')).toBe('allow');
    expect(verdict(p, 'http://localhost:8888/notebooks')).toBe('allow');
  });

  it('allows the LAN when that exemption is on', () => {
    const p = compile({ allowPrivateNetwork: true });
    expect(p.decide('192.168.1.1').reason).toBe('private-network-allow');
    expect(verdict(p, '8.8.8.8')).toBe('block');
  });

  it('lets an explicit deny override the loopback exemption', () => {
    const p = compile({ allowLoopback: true, deny: ['localhost'] });
    expect(verdict(p, 'localhost')).toBe('block');
  });
});

describe('categories', () => {
  const p = compile({ allowCategories: ['academic'] });

  it('expands a category into concrete rules', () => {
    expect(verdict(p, 'arxiv.org')).toBe('allow');
    expect(verdict(p, 'scholar.google.com')).toBe('allow');
    expect(p.decide('arxiv.org').reason).toBe('category-allow');
  });

  it('leaves other sites blocked', () => expect(verdict(p, 'reddit.com')).toBe('block'));

  it('supports deny categories for denylist-style policies', () => {
    const light = compile({ defaultAction: 'allow', denyCategories: ['social-media'] });
    expect(verdict(light, 'reddit.com')).toBe('block');
    expect(light.decide('reddit.com').reason).toBe('category-deny');
    expect(verdict(light, 'anything-else.com')).toBe('allow');
  });
});

describe('dependency domains', () => {
  it('leaves a site visually broken when dependencies are off', () => {
    const p = compile({ allow: ['github.com'], allowDependencies: false });
    expect(verdict(p, 'github.githubassets.com')).toBe('block');
  });

  it('permits the supporting hosts when they are on', () => {
    const p = compile({ allow: ['github.com'], allowDependencies: true });
    expect(verdict(p, 'github.githubassets.com')).toBe('allow');
    expect(verdict(p, 'avatars.githubusercontent.com')).toBe('allow');
    expect(p.decide('githubassets.com').reason).toBe('dependency-allow');
  });

  it('resolves dependencies via the base domain of a subdomain rule', () => {
    const p = compile({ allow: ['docs.google.com'], allowDependencies: true });
    expect(verdict(p, 'fonts.gstatic.com')).toBe('allow');
  });

  it('does not cascade — a dependency does not drag in its own dependencies', () => {
    const p = compile({ allow: ['github.com'], allowDependencies: true });
    // ghcr.io is a github dependency; nothing ghcr depends on should be pulled in.
    expect(verdict(p, 'reddit.com')).toBe('block');
    expect(verdict(p, 'redditstatic.com')).toBe('block');
  });

  it('never widens to a general-purpose origin host', () => {
    // Allowing *.amazonaws.com or *.cloudfront.net would front arbitrary sites
    // and punch straight through the allowlist.
    const p = compile({ allow: ['github.com'], allowDependencies: true });
    expect(verdict(p, 'anything.amazonaws.com')).toBe('block');
    expect(verdict(p, 'anything.cloudfront.net')).toBe('block');
  });
});

describe('default action', () => {
  it('blocks the unmatched under an allowlist policy', () => {
    expect(compile({}).decide('whatever.com')).toEqual({
      verdict: 'block',
      reason: 'default-block',
      rule: null,
    });
  });

  it('allows the unmatched under a denylist policy', () => {
    expect(compile({ defaultAction: 'allow' }).decide('whatever.com').verdict).toBe(
      'allow',
    );
  });
});

describe('malformed input fails closed', () => {
  const p = compile({ defaultAction: 'allow' });

  it.each(['', '   ', 'not a host', '/etc/passwd', 'a..b.com'])(
    'blocks %s even though the default is allow',
    (input) => {
      // Design rule R4: an unparseable host is exactly the shape a bypass takes,
      // so uncertainty stays closed regardless of the default action.
      expect(p.decide(input)).toMatchObject({
        verdict: 'block',
        reason: 'malformed-input',
      });
    },
  );
});

describe('rule hygiene', () => {
  it('collects unparseable rules instead of silently dropping them', () => {
    const p = compile({ allow: ['github.com', 'not a domain', ''] });
    expect(p.invalidRules).toContain('not a domain');
    expect(verdict(p, 'github.com')).toBe('allow');
  });

  it('exposes the effective allowlist so the user can see what was really permitted', () => {
    const p = compile({ allow: ['github.com'], allowDependencies: true });
    const hosts = p.effectiveAllowList().map((r) => r.host);
    expect(hosts).toContain('github.com');
    expect(hosts).toContain('ghcr.io');
    expect(p.effectiveAllowList().some((r) => r.origin === 'dependency')).toBe(true);
  });
});

describe('performance shape', () => {
  it('stays fast with a large allowlist', () => {
    const many = Array.from({ length: 5000 }, (_, i) => `site-${i}.example`);
    const p = compile({ allow: many });
    const start = performance.now();
    for (let i = 0; i < 20_000; i++) p.decide('deeply.nested.site-4999.example');
    const elapsed = performance.now() - start;
    // Lookup is O(labels), not O(rules); 20k decisions should be far under a second.
    expect(elapsed).toBeLessThan(1000);
  });
});
