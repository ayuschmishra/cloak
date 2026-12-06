import { describe, expect, it } from 'vitest';
import {
  baseDomain,
  hostMatchesRule,
  isIpLiteral,
  isLoopback,
  isPrivateNetwork,
  normalizeHost,
  parseHostRule,
  type NormalizedHost,
} from './normalize.js';

const h = (s: string): NormalizedHost => {
  const r = normalizeHost(s);
  if (r === null) throw new Error(`expected ${s} to normalize`);
  return r;
};

describe('normalizeHost', () => {
  it.each([
    ['example.com', 'example.com'],
    ['EXAMPLE.COM', 'example.com'],
    ['  example.com  ', 'example.com'],
    ['example.com.', 'example.com'],
    ['example.com...', 'example.com'],
    ['https://example.com', 'example.com'],
    ['http://example.com', 'example.com'],
    ['https://example.com/some/path?q=1#frag', 'example.com'],
    ['example.com:8443', 'example.com'],
    ['https://example.com:8443/x', 'example.com'],
    ['https://user:pass@example.com', 'example.com'],
    ['www.EXAMPLE.com/PATH', 'www.example.com'],
    ['ftp://files.example.com', 'files.example.com'],
  ])('normalizes %s → %s', (input, expected) => {
    expect(normalizeHost(input)).toBe(expected);
  });

  it('punycodes internationalised names so rules and requests compare equal', () => {
    const fromUnicode = normalizeHost('münchen.de');
    expect(fromUnicode).toBe('xn--mnchen-3ya.de');
    expect(normalizeHost('xn--mnchen-3ya.de')).toBe(fromUnicode);
  });

  it('strips brackets from IPv6 literals', () => {
    expect(normalizeHost('[::1]')).toBe('::1');
    expect(normalizeHost('https://[2001:db8::1]:8080')).toBe('2001:db8::1');
  });

  it('normalizes shorthand IPv4 the way the browser does', () => {
    expect(normalizeHost('127.1')).toBe('127.0.0.1');
  });

  it.each([
    ['', 'empty'],
    ['   ', 'whitespace only'],
    ['has space.com', 'internal whitespace'],
    ['a..b.com', 'empty label'],
    ['https://', 'scheme with no host'],
    ['/just/a/path', 'path only'],
  ])('rejects %s (%s)', (input) => {
    expect(normalizeHost(input)).toBeNull();
  });
});

describe('parseHostRule', () => {
  it('parses a bare domain', () => {
    expect(parseHostRule('example.com')).toEqual({
      host: 'example.com',
      subdomainsOnly: false,
      source: 'example.com',
    });
  });

  it('parses a subdomain-only wildcard and keeps the original text for display', () => {
    expect(parseHostRule('*.example.com')).toEqual({
      host: 'example.com',
      subdomainsOnly: true,
      source: '*.example.com',
    });
  });

  it('returns null rather than throwing on junk', () => {
    expect(parseHostRule('')).toBeNull();
    expect(parseHostRule('*.')).toBeNull();
    expect(parseHostRule('not a domain')).toBeNull();
  });
});

describe('hostMatchesRule', () => {
  const rule = parseHostRule('example.com')!;
  const wildcard = parseHostRule('*.example.com')!;

  it('matches the apex and every subdomain', () => {
    expect(hostMatchesRule(h('example.com'), rule)).toBe(true);
    expect(hostMatchesRule(h('www.example.com'), rule)).toBe(true);
    expect(hostMatchesRule(h('a.b.c.example.com'), rule)).toBe(true);
  });

  it('does NOT match a domain that merely ends with the same letters', () => {
    // The classic allowlist bypass. If this ever regresses, `notexample.com`
    // and `myexample.com` become reachable in every strict session.
    expect(hostMatchesRule(h('notexample.com'), rule)).toBe(false);
    expect(hostMatchesRule(h('myexample.com'), rule)).toBe(false);
    expect(hostMatchesRule(h('xexample.com'), rule)).toBe(false);
  });

  it('does NOT match when the rule appears as a prefix of a longer domain', () => {
    expect(hostMatchesRule(h('example.com.attacker.net'), rule)).toBe(false);
    expect(hostMatchesRule(h('example.company.com'), rule)).toBe(false);
  });

  it('wildcard covers subdomains but not the apex', () => {
    expect(hostMatchesRule(h('www.example.com'), wildcard)).toBe(true);
    expect(hostMatchesRule(h('example.com'), wildcard)).toBe(false);
  });
});

describe('address classification', () => {
  it.each(['localhost', '127.0.0.1', '127.5.5.5', '::1', 'app.localhost'])(
    '%s is loopback',
    (host) => expect(isLoopback(h(host))).toBe(true),
  );

  it.each(['example.com', '8.8.8.8', '192.168.1.1'])('%s is not loopback', (host) =>
    expect(isLoopback(h(host))).toBe(false),
  );

  it.each(['10.0.0.5', '172.16.4.1', '172.31.255.255', '192.168.1.1', '169.254.1.1'])(
    '%s is private',
    (host) => expect(isPrivateNetwork(h(host))).toBe(true),
  );

  it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '11.0.0.1'])('%s is public', (host) =>
    expect(isPrivateNetwork(h(host))).toBe(false),
  );

  it('treats conventional local TLDs as private', () => {
    expect(isPrivateNetwork(h('printer.local'))).toBe(true);
    expect(isPrivateNetwork(h('nas.lan'))).toBe(true);
  });

  it('identifies IP literals', () => {
    expect(isIpLiteral(h('192.168.1.1'))).toBe(true);
    expect(isIpLiteral(h('::1'))).toBe(true);
    expect(isIpLiteral(h('example.com'))).toBe(false);
  });
});

describe('baseDomain', () => {
  it.each([
    ['www.example.com', 'example.com'],
    ['example.com', 'example.com'],
    ['a.b.c.example.com', 'example.com'],
    ['docs.example.co.uk', 'example.co.uk'],
    ['onlinedegree.iitm.ac.in', 'iitm.ac.in'],
  ])('%s → %s', (input, expected) => {
    expect(baseDomain(h(input))).toBe(expected);
  });

  it('leaves IP literals alone', () => {
    expect(baseDomain(h('192.168.1.1'))).toBe('192.168.1.1');
  });
});
