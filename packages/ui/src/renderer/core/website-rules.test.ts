import { describe, expect, it } from 'vitest';
import {
  CompiledWebsiteRules,
  type WebsitePolicy,
  type WebsiteUrlRule,
} from '@cloak/shared';
import {
  ADULT_SITES_PATTERN,
  ENTIRE_INTERNET_PATTERN,
  describeRule,
  mergeDomains,
  pageRule,
  parseDomainList,
  ruleProblem,
  searchRule,
  shadowedExceptions,
  urlContainsRule,
} from './website-rules.js';

function policy(urlRules: WebsiteUrlRule[], defaultAction: 'allow' | 'block' = 'allow') {
  const p: WebsitePolicy = {
    allow: [],
    deny: [],
    allowCategories: [],
    denyCategories: [],
    allowDependencies: false,
    allowLoopback: false,
    allowPrivateNetwork: false,
    defaultAction,
    urlRules,
  };
  return CompiledWebsiteRules.compile(p);
}

const verdict = (rules: WebsiteUrlRule[], url: string) =>
  policy(rules).decide(url).verdict;

describe('rule builders emit patterns the real matcher understands', () => {
  it('searchRule blocks a matching query and nothing else', () => {
    const r = searchRule('cat videos');
    expect(r).not.toBeNull();
    const compiled = policy([r!]);
    expect(compiled.invalidRules).toEqual([]);
    expect(
      compiled.decide('https://www.google.com/search?q=funny+cat+videos').verdict,
    ).toBe('block');
    expect(compiled.decide('https://www.google.com/search?q=weather').verdict).toBe(
      'allow',
    );
  });

  it('urlContainsRule matches anywhere in the URL', () => {
    const r = urlContainsRule('reddit');
    expect(verdict([r!], 'https://old.reddit.com/r/all')).toBe('block');
    expect(verdict([r!], 'https://example.com')).toBe('allow');
  });

  it('adult-site and entire-internet entries compile', () => {
    for (const pattern of [ADULT_SITES_PATTERN, ENTIRE_INTERNET_PATTERN]) {
      expect(policy([{ pattern, action: 'deny' }]).invalidRules).toEqual([]);
    }
    expect(
      verdict([{ pattern: ADULT_SITES_PATTERN, action: 'deny' }], 'https://site.xxx/'),
    ).toBe('block');
    expect(
      verdict([{ pattern: ADULT_SITES_PATTERN, action: 'deny' }], 'https://site.com/'),
    ).toBe('allow');
  });

  it('an exception under the whole internet wins by being more specific', () => {
    const rules: WebsiteUrlRule[] = [
      { pattern: ENTIRE_INTERNET_PATTERN, action: 'deny' },
      { pattern: 'wikipedia.org', action: 'allow' },
    ];
    expect(verdict(rules, 'https://en.wikipedia.org/wiki/Cat')).toBe('allow');
    expect(verdict(rules, 'https://news.example.com/')).toBe('block');
  });

  it('refuses blank input', () => {
    expect(searchRule('   ')).toBeNull();
    expect(urlContainsRule('')).toBeNull();
  });
});

describe('describeRule', () => {
  it('reads patterns back in plain words', () => {
    expect(describeRule(searchRule('cat videos')!)).toBe(
      'Searches containing “cat videos”',
    );
    expect(describeRule(urlContainsRule('reddit')!)).toBe('URLs containing “reddit”');
    expect(describeRule({ pattern: '*.*', action: 'deny' })).toBe('The entire internet');
    expect(describeRule({ pattern: 'a.com/x/*', action: 'deny' })).toBe('a.com/x/*');
  });
});

describe('parseDomainList', () => {
  it('strips schemes, www, paths, ports, comments and duplicates', () => {
    const r = parseDomainList(
      [
        '# my list',
        'https://www.Reddit.com/r/all',
        'reddit.com',
        'news.site.org:8080/x',
        '',
        'nonsense',
      ].join('\n'),
    );
    expect(r.domains).toEqual(['reddit.com', 'news.site.org']);
    expect(r.skipped).toBe(1);
    expect(r.truncated).toBe(false);
  });

  it('caps a huge list at 5000 and says so', () => {
    const text = Array.from({ length: 5003 }, (_, i) => `site${String(i)}.com`).join(
      '\n',
    );
    const r = parseDomainList(text);
    expect(r.domains).toHaveLength(5000);
    expect(r.truncated).toBe(true);
  });
});

describe('pageRule and ruleProblem', () => {
  it('drops a pasted scheme and refuses blank input', () => {
    expect(pageRule(' https://reddit.com/r/study/* ', 'allow')).toEqual({
      pattern: 'reddit.com/r/study/*',
      action: 'allow',
    });
    expect(pageRule('  ', 'deny')).toBeNull();
  });

  it('accepts paths, exceptions and the builders’ output', () => {
    expect(ruleProblem({ pattern: 'reddit.com/r/funny/*', action: 'deny' })).toBeNull();
    expect(ruleProblem({ pattern: 'old.reddit.com', action: 'allow' })).toBeNull();
    expect(ruleProblem(searchRule('poker')!)).toBeNull();
    expect(ruleProblem(urlContainsRule('casino')!)).toBeNull();
  });

  it('sends a bare site to the Blocked list rather than accepting it here', () => {
    expect(ruleProblem({ pattern: 'reddit.com', action: 'deny' })).toMatch(
      /Blocked list/,
    );
  });

  it('refuses what the real compiler cannot parse', () => {
    expect(ruleProblem({ pattern: 'exa mple.com/x', action: 'deny' })).toMatch(
      /not a pattern/,
    );
  });
});

describe('mergeDomains', () => {
  it('adds only what is new, ignoring case', () => {
    expect(mergeDomains(['Reddit.com'], ['reddit.com', 'x.com'])).toEqual({
      next: ['Reddit.com', 'x.com'],
      added: 1,
    });
  });
});

describe('shadowedExceptions — mirrors the hosts layer', () => {
  const websites = (over: Partial<WebsitePolicy>): WebsitePolicy => ({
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
  });
  const study = { pattern: 'reddit.com/r/study/*', action: 'allow' as const };

  it('flags an exception inside a blocked domain at Light', () => {
    const w = websites({ deny: ['reddit.com'], urlRules: [study] });
    expect(shadowedExceptions(w, 'light')).toEqual([study]);
  });

  it('flags the www. form too, since the hosts layer sinks both', () => {
    const www = { pattern: 'www.reddit.com/r/study/*', action: 'allow' as const };
    expect(
      shadowedExceptions(websites({ deny: ['reddit.com'], urlRules: [www] }), 'light'),
    ).toEqual([www]);
  });

  it('flags nothing at an allowlist level, where a running extension is handed the site', () => {
    const w = websites({ deny: ['reddit.com'], urlRules: [study] });
    expect(shadowedExceptions(w, 'strict')).toEqual([]);
  });

  it('flags nothing when the site is blocked only by an advanced rule', () => {
    const w = websites({
      urlRules: [{ pattern: '*.*', action: 'deny' }, study],
    });
    expect(shadowedExceptions(w, 'light')).toEqual([]);
  });

  it('ignores deny rules and unrelated hosts', () => {
    const w = websites({
      deny: ['reddit.com'],
      urlRules: [
        { pattern: 'reddit.com/r/funny/*', action: 'deny' },
        { pattern: 'news.example.com/x', action: 'allow' },
      ],
    });
    expect(shadowedExceptions(w, 'light')).toEqual([]);
  });
});
