import type { LockdownLevel, WebsitePolicy, WebsiteUrlRule } from '@cloak/shared';
import {
  CompiledWebsiteRules,
  allowRuleHosts,
  baseDomain,
  capabilitiesFor,
  expandCategories,
  normalizeHost,
} from '@cloak/shared';

/**
 * Builders and parsers for the website rules the extension enforces beyond
 * plain domains. Pure, so the grammar they emit is tested against the real
 * matcher (`website-rules.test.ts`) rather than trusted by eye.
 */

/** A page or path rule as typed, minus a pasted `http(s)://`. Null when blank. */
export function pageRule(
  text: string,
  action: WebsiteUrlRule['action'],
): WebsiteUrlRule | null {
  const pattern = text.trim().replace(/^https?:\/\//i, '');
  return pattern === '' ? null : { pattern, action };
}

/**
 * Why a rule should not be added, in the user's words, or null when it is fine.
 *
 * Checked with the same compiler the extension and the core's validator use, so
 * the screen refuses exactly what saving would refuse — before the round trip.
 */
export function ruleProblem(rule: WebsiteUrlRule): string | null {
  const compiled = CompiledWebsiteRules.compile({
    allow: [],
    deny: [],
    allowCategories: [],
    denyCategories: [],
    allowDependencies: false,
    allowLoopback: false,
    allowPrivateNetwork: false,
    defaultAction: 'allow',
    urlRules: [rule],
  });
  if (compiled.invalidRules.length > 0) {
    return `“${rule.pattern}” is not a pattern Cloak can understand.`;
  }
  // A whole site belongs in the Blocked list, which Windows enforces for every
  // app; as a URL rule it would only ever be enforced inside the browser.
  if (
    rule.action === 'deny' &&
    !rule.pattern.startsWith('keyword:') &&
    !/[/*]/.test(rule.pattern)
  ) {
    return 'To block a whole site, add it to the Blocked list above — that one is also enforced outside the browser. This box is for pages and paths.';
  }
  return null;
}

/** Folds imported domains into a list, case-insensitively. */
export function mergeDomains(
  existing: readonly string[],
  incoming: readonly string[],
): { next: readonly string[]; added: number } {
  const seen = new Set(existing.map((d) => d.toLowerCase()));
  const next = [...existing];
  for (const d of incoming) {
    if (seen.has(d)) continue;
    seen.add(d);
    next.push(d);
  }
  return { next, added: next.length - existing.length };
}

/**
 * The exceptions that cannot open, because Windows blocks their whole site first.
 *
 * Mirrors the hosts layer (`blockedHostsFor` in core's `enforce/hosts.ts`). At an
 * allowlist level a running extension is handed those sites, so nothing is
 * shadowed there. Below one, a domain in the Blocked list or a blocked category
 * is sunk with its `www.` form for every app, and no URL rule can reach inside it.
 */
export function shadowedExceptions(
  websites: WebsitePolicy,
  lockdown: LockdownLevel,
): readonly WebsiteUrlRule[] {
  if (capabilitiesFor(lockdown).websiteAllowlist) return [];

  const allowed = new Set<string>();
  for (const a of websites.allow) {
    const host = normalizeHost(a.replace(/^\*\./, ''));
    if (host !== null) {
      allowed.add(host);
      allowed.add(baseDomain(host));
    }
  }
  const sunk = new Set<string>();
  for (const d of [...websites.deny, ...expandCategories(websites.denyCategories)]) {
    const host = normalizeHost(d.replace(/^\*\./, ''));
    if (host === null || allowed.has(host) || allowed.has(baseDomain(host))) continue;
    sunk.add(host);
    sunk.add(`www.${host}`);
  }

  return websites.urlRules.filter((rule) => {
    const named = allowRuleHosts({ ...websites, urlRules: [rule] })[0];
    const host = named === undefined ? null : normalizeHost(named);
    return host !== null && sunk.has(host);
  });
}

/** One-click entries. Adult sites use the `.xxx` convention; the rest of that category is `adult` in the lists. */
export const ADULT_SITES_PATTERN = '*.xxx';
/** Every website. Only meaningful as a deny rule with allow exceptions under it. */
export const ENTIRE_INTERNET_PATTERN = '*.*';

export const MAX_IMPORT_ENTRIES = 5000;

/** Blocks any search whose query contains the phrase. Spaces stand for "anything". */
export function searchRule(
  phrase: string,
  action: WebsiteUrlRule['action'] = 'deny',
): WebsiteUrlRule | null {
  const words = phrase.trim().replace(/\s+/g, '*');
  if (words === '') return null;
  return { pattern: `*.*/*q=*${words}*`, action };
}

/** Matches any URL containing the text anywhere. */
export function urlContainsRule(
  text: string,
  action: WebsiteUrlRule['action'] = 'deny',
): WebsiteUrlRule | null {
  const t = text.trim();
  return t === '' ? null : { pattern: `keyword:${t}`, action };
}

export function describeRule(rule: WebsiteUrlRule): string {
  const p = rule.pattern;
  if (p === ENTIRE_INTERNET_PATTERN || p === '*') return 'The entire internet';
  if (p === ADULT_SITES_PATTERN) return 'All adult websites (.xxx)';
  if (p.startsWith('keyword:')) return `URLs containing “${p.slice(8)}”`;
  const search = /^\*\.\*\/\*q=\*(.+)\*$/.exec(p);
  if (search?.[1] !== undefined) {
    return `Searches containing “${search[1].replace(/\*/g, ' ')}”`;
  }
  return p;
}

export interface ImportResult {
  readonly domains: readonly string[];
  /** Lines that were not a usable domain, so the user can be told rather than guessing. */
  readonly skipped: number;
  /** True when the input was cut at {@link MAX_IMPORT_ENTRIES}. */
  readonly truncated: boolean;
}

/**
 * Reads a plain-text list, one domain or URL per line. Blank lines and `#`
 * comments are ignored; a scheme, `www.`, port and path are stripped down to
 * the host, since a hosts-level rule can only be a host.
 */
export function parseDomainList(text: string): ImportResult {
  const seen = new Set<string>();
  let skipped = 0;
  let truncated = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const host = line
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .replace(/^www\./i, '')
      .split(/[/?#:\s]/)[0]
      ?.toLowerCase();
    if (host === undefined || !/^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(host)) {
      skipped++;
      continue;
    }
    if (seen.size >= MAX_IMPORT_ENTRIES) {
      truncated = true;
      break;
    }
    seen.add(host);
  }
  return { domains: [...seen], skipped, truncated };
}
