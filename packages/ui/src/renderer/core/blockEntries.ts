import type {
  AppPolicy,
  LockdownLevel,
  WebsiteCategory,
  WebsitePolicy,
  WebsiteUrlRule,
} from '@cloak/shared';
import { WEBSITE_CATEGORIES, capabilitiesFor, displayNameOf } from '@cloak/shared';
import {
  ENTIRE_INTERNET_PATTERN,
  mergeDomains,
  pageRule,
  parseDomainList,
  ruleProblem,
} from './website-rules.js';

/**
 * Cold Turkey's block lists, mapped onto Cloak's policy.
 *
 * Cold Turkey shows one flat list per tab and lets you type anything into it:
 * `reddit.com`, `reddit.com/r/funny`, `*casino*`, `*.*`. Cloak stores the same
 * things in four places (domains, categories, URL rules and the default
 * action), because Windows can enforce a bare domain for every app while only
 * the browser extension can enforce a path or a word. These helpers are the
 * translation in both directions, kept pure so the grammar is tested on its own.
 *
 *   domain          → `deny` / `allow`
 *   domain/path, *  → URL rule
 *   *word*          → URL rule `keyword:word`
 *   *.*             → the entire internet
 *   category: news  → `denyCategories` / `allowCategories`
 */

export type ListSide = 'block' | 'allow';

export interface ListEntry {
  /** Stable for selection; encodes where the entry lives. */
  readonly key: string;
  /** What the person sees, written the way they would type it. */
  readonly label: string;
  /** False for an entry the lockdown level requires. */
  readonly removable: boolean;
  /** Said on hover when the entry cannot be removed, or needs explaining. */
  readonly note?: string;
}

const CATEGORY_PREFIX = 'category: ';

export function categoryLabel(c: WebsiteCategory): string {
  return `${CATEGORY_PREFIX}${c.replace(/-/g, ' ')}`;
}

/** A URL rule written as Cold Turkey would show it. */
export function ruleLabel(pattern: string): string {
  return pattern.startsWith('keyword:') ? `*${pattern.slice(8)}*` : pattern;
}

const same = (a: WebsiteUrlRule, b: WebsiteUrlRule): boolean =>
  a.action === b.action && a.pattern.toLowerCase() === b.pattern.toLowerCase();

const isEverything = (p: string): boolean => p === ENTIRE_INTERNET_PATTERN || p === '*';

/** True when this policy blocks every site not excepted. */
export function blocksEverything(w: WebsitePolicy): boolean {
  return (
    w.defaultAction === 'block' ||
    w.urlRules.some((r) => r.action === 'deny' && isEverything(r.pattern))
  );
}

export function websiteEntries(
  w: WebsitePolicy,
  lockdown: LockdownLevel,
  side: ListSide,
): readonly ListEntry[] {
  const out: ListEntry[] = [];
  const action = side === 'block' ? 'deny' : 'allow';
  if (side === 'block' && blocksEverything(w)) {
    const required = capabilitiesFor(lockdown).websiteAllowlist;
    out.push({
      key: 'everything',
      label: ENTIRE_INTERNET_PATTERN,
      removable: !required,
      note: required
        ? `${lockdown} lockdown always blocks every site that is not in Website Exceptions.`
        : 'The entire internet. Add the sites you still need to Website Exceptions.',
    });
  }
  const domains = side === 'block' ? w.deny : w.allow;
  for (const d of domains) out.push({ key: `d:${d}`, label: d, removable: true });
  for (const r of w.urlRules) {
    if (r.action !== action || (side === 'block' && isEverything(r.pattern))) continue;
    out.push({
      key: `r:${r.pattern}`,
      label: ruleLabel(r.pattern),
      removable: true,
      note: 'Needs the Cloak browser extension.',
    });
  }
  const cats = side === 'block' ? w.denyCategories : w.allowCategories;
  for (const c of cats)
    out.push({ key: `c:${c}`, label: categoryLabel(c), removable: true });
  return out;
}

export function removeWebsiteEntries(
  w: WebsitePolicy,
  lockdown: LockdownLevel,
  side: ListSide,
  keys: ReadonlySet<string>,
): Partial<WebsitePolicy> {
  const action = side === 'block' ? 'deny' : 'allow';
  const drop = (prefix: string, v: string): boolean => keys.has(`${prefix}${v}`);
  const patch: {
    -readonly [K in keyof WebsitePolicy]?: WebsitePolicy[K];
  } = {};
  const removeAll = keys.has('everything') && !capabilitiesFor(lockdown).websiteAllowlist;
  patch.urlRules = w.urlRules.filter(
    (r) =>
      r.action !== action ||
      !(
        drop('r:', r.pattern) ||
        (removeAll && side === 'block' && isEverything(r.pattern))
      ),
  );
  if (removeAll && side === 'block') patch.defaultAction = 'allow';
  if (side === 'block') {
    patch.deny = w.deny.filter((d) => !drop('d:', d));
    patch.denyCategories = w.denyCategories.filter((c) => !drop('c:', c));
  } else {
    patch.allow = w.allow.filter((d) => !drop('d:', d));
    patch.allowCategories = w.allowCategories.filter((c) => !drop('c:', c));
  }
  return patch;
}

export type AddResult =
  | { readonly ok: true; readonly patch: Partial<WebsitePolicy> }
  | { readonly ok: false; readonly error: string };

/** What one typed line means, in Cold Turkey's grammar. */
export function addWebsiteEntry(
  w: WebsitePolicy,
  lockdown: LockdownLevel,
  side: ListSide,
  raw: string,
): AddResult {
  const text = raw
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^www\./i, '');
  if (text === '') return { ok: false, error: 'Type a website first.' };
  const action = side === 'block' ? 'deny' : 'allow';

  if (isEverything(text)) {
    if (side === 'allow') {
      return {
        ok: false,
        error: 'Everything can’t be an exception — remove the block instead.',
      };
    }
    if (blocksEverything(w)) return { ok: true, patch: {} };
    return {
      ok: true,
      patch: {
        urlRules: [...w.urlRules, { pattern: ENTIRE_INTERNET_PATTERN, action: 'deny' }],
      },
    };
  }

  const cat = text.toLowerCase().startsWith('category:')
    ? (text.slice(9).trim().replace(/\s+/g, '-') as WebsiteCategory)
    : null;
  if (cat !== null) {
    if (!WEBSITE_CATEGORIES.includes(cat)) {
      return { ok: false, error: `There is no “${text.slice(9).trim()}” category.` };
    }
    return { ok: true, patch: addCategories(w, side, [cat]) };
  }

  // *word* — any address containing the word.
  const word = /^\*([^*./\s][^*/\s]*)\*$/.exec(text);
  if (word?.[1] !== undefined && !word[1].includes('.')) {
    return addRule(w, { pattern: `keyword:${word[1]}`, action });
  }

  // A path or a wildcard: only the extension can see it.
  if (/[/*?]/.test(text)) {
    const rule = pageRule(text, action);
    if (rule === null) return { ok: false, error: 'Type a website first.' };
    return addRule(w, rule);
  }

  const parsed = parseDomainList(text);
  const domain = parsed.domains[0];
  if (domain === undefined) {
    return { ok: false, error: `“${text}” isn’t a website Cloak can block.` };
  }
  const list = side === 'block' ? w.deny : w.allow;
  const { next } = mergeDomains(list, [domain]);
  return { ok: true, patch: side === 'block' ? { deny: next } : { allow: next } };
}

function addRule(w: WebsitePolicy, rule: WebsiteUrlRule): AddResult {
  const problem = ruleProblem(rule);
  if (problem !== null && rule.action === 'deny' && !/[/*]/.test(rule.pattern)) {
    // A bare host as a deny rule belongs in the domain list instead.
    return { ok: true, patch: { deny: mergeDomains(w.deny, [rule.pattern]).next } };
  }
  if (problem !== null) return { ok: false, error: problem };
  if (w.urlRules.some((r) => same(r, rule))) return { ok: true, patch: {} };
  return { ok: true, patch: { urlRules: [...w.urlRules, rule] } };
}

export function addCategories(
  w: WebsitePolicy,
  side: ListSide,
  cats: readonly WebsiteCategory[],
): Partial<WebsitePolicy> {
  const list = side === 'block' ? w.denyCategories : w.allowCategories;
  const next = [...new Set([...list, ...cats])];
  return side === 'block' ? { denyCategories: next } : { allowCategories: next };
}

/** One line per entry, as Cold Turkey's Export writes it. */
export function exportLines(entries: readonly ListEntry[]): string {
  return entries.map((e) => e.label).join('\r\n') + (entries.length > 0 ? '\r\n' : '');
}

// ── applications ───────────────────────────────────────────────────────────

const TITLE_PREFIX = 'title: ';

export function appEntries(apps: AppPolicy, side: ListSide): readonly ListEntry[] {
  if (side === 'allow') {
    return apps.allow.map((a) => ({
      key: `a:${a}`,
      label: displayNameOf(a),
      removable: true,
      note: a,
    }));
  }
  return [
    ...apps.deny.map((a) => ({
      key: `a:${a}`,
      label: displayNameOf(a),
      removable: true,
      note: a.endsWith('\\') ? 'Every program in this folder.' : a,
    })),
    ...apps.windowTitles.map((t) => ({
      key: `t:${t}`,
      label: `${TITLE_PREFIX}${t}`,
      removable: true,
      note: 'Windows whose title matches this.',
    })),
  ];
}

export function removeAppEntries(
  apps: AppPolicy,
  side: ListSide,
  keys: ReadonlySet<string>,
): Partial<AppPolicy> {
  if (side === 'allow') return { allow: apps.allow.filter((a) => !keys.has(`a:${a}`)) };
  return {
    deny: apps.deny.filter((a) => !keys.has(`a:${a}`)),
    windowTitles: apps.windowTitles.filter((t) => !keys.has(`t:${t}`)),
  };
}
