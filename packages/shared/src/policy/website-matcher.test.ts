import { describe, expect, it } from 'vitest';
import {
  CompiledWebsiteRules,
  allowRuleHosts,
  decideWebsite,
  hostOnlySinkableDenyHosts,
} from './website-matcher.js';
import type { WebsitePolicy, WebsiteUrlRule } from '../types/policy.js';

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

const rule = (pattern: string, action: WebsiteUrlRule['action']): WebsiteUrlRule => ({
  pattern,
  action,
});

function verdict(p: WebsitePolicy, url: string): string {
  return decideWebsite(url, p).verdict;
}

describe('host-only rules — unchanged behaviour from domain-matcher.ts', () => {
  it('an explicit allow covers the apex and its subdomains', () => {
    const p = policy({ allow: ['github.com'] });
    expect(verdict(p, 'github.com')).toBe('allow');
    expect(verdict(p, 'gist.github.com')).toBe('allow');
    expect(verdict(p, 'notgithub.com')).toBe('block');
  });

  it('deny beats allow when nothing more specific is written', () => {
    const p = policy({ allow: ['example.com'], deny: ['example.com'] });
    expect(verdict(p, 'example.com')).toBe('block');
  });

  it('falls through to defaultAction when nothing matches', () => {
    expect(verdict(policy({ defaultAction: 'block' }), 'example.com')).toBe('block');
    expect(verdict(policy({ defaultAction: 'allow' }), 'example.com')).toBe('allow');
  });

  it('blocks malformed input rather than ignoring it', () => {
    const d = decideWebsite('', policy());
    expect(d.verdict).toBe('block');
    expect(d.reason).toBe('malformed-input');
  });

  it('honours loopback and private-network exemptions', () => {
    const p = policy({ allowLoopback: true, allowPrivateNetwork: true });
    expect(verdict(p, 'localhost')).toBe('allow');
    expect(verdict(p, '192.168.1.1')).toBe('allow');
    expect(verdict(p, '8.8.8.8')).toBe('block');
  });

  it('an explicit deny still overrides the loopback exemption', () => {
    const p = policy({ allowLoopback: true, deny: ['localhost'] });
    expect(verdict(p, 'localhost')).toBe('block');
  });

  it('never suffix-matches an IP literal — the classic allowlist bypass', () => {
    // '1.1' must not swallow '192.168.1.1' just because the string ends that way.
    const denied = policy({ defaultAction: 'allow', deny: ['1.1'] });
    expect(verdict(denied, '192.168.1.1')).toBe('allow');
    expect(verdict(denied, '1.1')).toBe('block');

    const allowed = policy({ defaultAction: 'block', allow: ['1.1'] });
    expect(verdict(allowed, '192.168.1.1')).toBe('block');

    // Same guard for a urlRules host pattern, including the subdomains-only form.
    const urlRuleDenied = policy({
      defaultAction: 'allow',
      urlRules: [rule('*.1.1', 'deny')],
    });
    expect(verdict(urlRuleDenied, '192.168.1.1')).toBe('allow');
  });

  it('expands categories and dependencies the same way domain-matcher.ts does', () => {
    const p = policy({ allow: ['github.com'], allowDependencies: true });
    // githubassets.com is a per-site dependency of github.com.
    expect(verdict(p, 'githubassets.com')).toBe('allow');
    // fonts.gstatic.com is a universal dependency.
    expect(verdict(p, 'fonts.gstatic.com')).toBe('allow');
  });
});

describe('per-block exceptions — most-specific-match-wins', () => {
  it('a narrower allow path carves an exception out of a broader host deny', () => {
    const p = policy({
      deny: ['reddit.com'],
      urlRules: [rule('reddit.com/r/study/*', 'allow')],
    });
    expect(verdict(p, 'https://reddit.com/r/study/x')).toBe('allow');
    expect(verdict(p, 'https://reddit.com/r/funny/x')).toBe('block');
    expect(verdict(p, 'https://www.reddit.com/r/study/x')).toBe('allow');
  });

  it('a narrower deny path carves an exception out of a broader host allow', () => {
    const p = policy({
      allow: ['example.com'],
      urlRules: [rule('example.com/ads/*', 'deny')],
    });
    expect(verdict(p, 'https://example.com/blog')).toBe('allow');
    expect(verdict(p, 'https://example.com/ads/x')).toBe('block');
  });

  it('a path-scoped rule always outranks a path-less rule on the same host', () => {
    // Even a very long path-less deny loses to a short path-scoped allow.
    const p = policy({
      deny: ['averyveryverylonghostnamethatisstillshorterthanthepathbelow.example'],
      urlRules: [
        rule(
          'averyveryverylonghostnamethatisstillshorterthanthepathbelow.example/x',
          'allow',
        ),
      ],
    });
    expect(
      verdict(
        p,
        'https://averyveryverylonghostnamethatisstillshorterthanthepathbelow.example/x',
      ),
    ).toBe('allow');
  });

  it('ties between an allow and a deny of equal specificity fail closed', () => {
    const p = policy({
      urlRules: [rule('example.com', 'allow'), rule('example.com', 'deny')],
    });
    expect(verdict(p, 'https://example.com/')).toBe('block');
  });
});

describe('keyword rules', () => {
  it('blocks any URL containing the keyword, case-insensitively', () => {
    const p = policy({
      defaultAction: 'allow',
      urlRules: [rule('keyword:exam', 'deny')],
    });
    expect(verdict(p, 'https://site.test/final-EXAM-answers')).toBe('block');
    expect(verdict(p, 'https://site.test/blog')).toBe('allow');
  });

  it('a specific host allow beats a keyword deny', () => {
    const p = policy({
      defaultAction: 'allow',
      urlRules: [rule('keyword:study', 'deny'), rule('trusted-study-site.com', 'allow')],
    });
    expect(verdict(p, 'https://trusted-study-site.com/study/x')).toBe('allow');
    expect(verdict(p, 'https://other.com/study/x')).toBe('block');
  });

  it('does not match a keyword against a file:// URL', () => {
    const p = policy({
      defaultAction: 'allow',
      urlRules: [rule('keyword:secret', 'deny')],
    });
    expect(verdict(p, 'file:///C:/docs/secret-notes.txt')).toBe('allow');
  });
});

describe('file:// rules', () => {
  it('matches a local-file glob and nothing else', () => {
    const p = policy({
      defaultAction: 'allow',
      urlRules: [rule('file:///C:/Downloads/*', 'deny')],
    });
    expect(verdict(p, 'file:///C:/Downloads/movie.mp4')).toBe('block');
    expect(verdict(p, 'file:///C:/Documents/movie.mp4')).toBe('allow');
    expect(verdict(p, 'https://example.com/Downloads/x')).toBe('allow');
  });
});

describe('TLD and blanket wildcards', () => {
  it('`example.*` matches the name on any single-label TLD, apex and subdomains', () => {
    const p = policy({ urlRules: [rule('example.*', 'allow')] });
    expect(verdict(p, 'https://example.com')).toBe('allow');
    expect(verdict(p, 'https://example.org')).toBe('allow');
    expect(verdict(p, 'https://www.example.io')).toBe('allow');
    expect(verdict(p, 'https://notexample.com')).toBe('block');
  });

  it('a bare `*` or `*.*` matches every host', () => {
    const p1 = policy({ defaultAction: 'block', urlRules: [rule('*', 'allow')] });
    expect(verdict(p1, 'https://anything.example')).toBe('allow');
    const p2 = policy({ defaultAction: 'block', urlRules: [rule('*.*', 'allow')] });
    expect(verdict(p2, 'https://anything.example')).toBe('allow');
  });

  it('a specific deny beats the blanket allow wildcard', () => {
    const p = policy({
      urlRules: [rule('*', 'allow'), rule('distracting.example', 'deny')],
    });
    expect(verdict(p, 'https://distracting.example')).toBe('block');
    expect(verdict(p, 'https://anything-else.example')).toBe('allow');
  });

  it('`*.example.com` matches only subdomains, not the apex', () => {
    const p = policy({ urlRules: [rule('*.example.com', 'allow')] });
    expect(verdict(p, 'https://www.example.com')).toBe('allow');
    expect(verdict(p, 'https://example.com')).toBe('block');
  });

  it('a `*` mid-label globs the host exactly, without widening to subdomains', () => {
    const p = policy({ urlRules: [rule('ex*le.com', 'allow')] });
    expect(verdict(p, 'https://example.com')).toBe('allow');
    expect(verdict(p, 'https://sub.example.com')).toBe('block');
  });
});

describe('search-keyword and path globs together', () => {
  it('a query-string glob only matches when the query is present', () => {
    const p = policy({
      defaultAction: 'allow',
      urlRules: [rule('*.google.com/search*q=*games*', 'deny')],
    });
    expect(verdict(p, 'https://www.google.com/search?q=free+games')).toBe('block');
    expect(verdict(p, 'https://www.google.com/search?q=homework+help')).toBe('allow');
  });
});

describe('invalid patterns are reported, not silently dropped', () => {
  it('surfaces an unparseable urlRules pattern in invalidRules', () => {
    const compiled = CompiledWebsiteRules.compile(
      policy({
        urlRules: [rule('', 'deny'), rule('keyword:', 'deny'), rule('*.', 'deny')],
      }),
    );
    expect(compiled.invalidRules).toEqual(['', 'keyword:', '*.']);
  });

  it('still decides other, valid rules when one entry is invalid', () => {
    const p = policy({
      urlRules: [rule('keyword:', 'deny'), rule('example.com', 'allow')],
    });
    expect(verdict(p, 'https://example.com')).toBe('allow');
  });
});

describe('decision reasons', () => {
  it('labels a url-rule match distinctly from an explicit host match', () => {
    const p = policy({ urlRules: [rule('example.com/blog/*', 'allow')] });
    const d = decideWebsite('https://example.com/blog/x', p);
    expect(d.reason).toBe('url-rule-allow');
    expect(d.rule).toBe('example.com/blog/*');
  });

  it('labels a plain deny as explicit-deny, not url-rule-deny', () => {
    const d = decideWebsite('https://example.com', policy({ deny: ['example.com'] }));
    expect(d.reason).toBe('explicit-deny');
  });
});

describe('CompiledWebsiteRules.compile — reuse across many decisions', () => {
  it('gives the same answers as decideWebsite for a batch of URLs', () => {
    const p = policy({
      allow: ['github.com'],
      urlRules: [rule('github.com/settings/*', 'deny')],
    });
    const compiled = CompiledWebsiteRules.compile(p);
    const samples = ['https://github.com/', 'https://github.com/settings/danger'];
    for (const s of samples) {
      expect(compiled.decide(s)).toEqual(decideWebsite(s, p));
    }
  });
});

describe('hostOnlySinkableDenyHosts — what the hosts-file layer can fall back to', () => {
  it('extracts a plain host and a subdomains-only host, unchanged', () => {
    const p = policy({
      urlRules: [rule('reddit.com', 'deny'), rule('*.instagram.com', 'deny')],
    });
    expect(hostOnlySinkableDenyHosts(p)).toEqual(['reddit.com', '*.instagram.com']);
  });

  it('ignores allow entries — this is only ever a deny fallback', () => {
    const p = policy({ urlRules: [rule('reddit.com', 'allow')] });
    expect(hostOnlySinkableDenyHosts(p)).toEqual([]);
  });

  it('leaves out anything a hosts entry cannot express', () => {
    const p = policy({
      urlRules: [
        rule('reddit.com/r/funny/*', 'deny'), // a path
        rule('keyword:exam', 'deny'), // a keyword
        rule('file:///C:/x/*', 'deny'), // a file:// glob
        rule('example.*', 'deny'), // any-TLD — many hosts, not one
        rule('*', 'deny'), // blanket
        rule('*.*', 'deny'), // blanket
        rule('ex*le.com', 'deny'), // a surgical mid-label glob
      ],
    });
    expect(hostOnlySinkableDenyHosts(p)).toEqual([]);
  });

  it('is silent on an empty or all-allow policy', () => {
    expect(hostOnlySinkableDenyHosts(policy())).toEqual([]);
  });
});

describe('allowRuleHosts — which hosts an exception lives on', () => {
  it('names the host of a path-scoped, a host-only and a subdomains-only allow', () => {
    const p = policy({
      urlRules: [
        rule('reddit.com/r/study/*', 'allow'),
        rule('https://Docs.Example.org/guide', 'allow'),
        rule('wikipedia.org', 'allow'),
        rule('*.notion.so', 'allow'),
      ],
    });
    expect(allowRuleHosts(p)).toEqual([
      'reddit.com',
      'docs.example.org',
      'wikipedia.org',
      'notion.so',
    ]);
  });

  it('ignores deny entries', () => {
    expect(
      allowRuleHosts(policy({ urlRules: [rule('reddit.com/r/x/*', 'deny')] })),
    ).toEqual([]);
  });

  it('names no host for keywords, files and wildcards that cover many hosts', () => {
    const p = policy({
      urlRules: [
        rule('keyword:study', 'allow'),
        rule('file:///C:/notes/*', 'allow'),
        rule('example.*', 'allow'),
        rule('*', 'allow'),
        rule('*.*/*q=*', 'allow'),
        rule('ex*le.com/x', 'allow'),
      ],
    });
    expect(allowRuleHosts(p)).toEqual([]);
  });
});
