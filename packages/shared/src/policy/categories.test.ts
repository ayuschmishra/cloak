import { describe, expect, it } from 'vitest';
import { CATEGORY_DOMAINS, categoryOf, expandCategories } from './categories.js';
import { WEBSITE_CATEGORIES } from '../types/policy.js';
import { normalizeHost } from './normalize.js';

describe('expandCategories', () => {
  it('flattens several categories into one list', () => {
    const out = expandCategories(['academic', 'reference']);
    expect(out).toContain('arxiv.org');
    expect(out).toContain('wikipedia.org');
  });

  it('de-duplicates domains that appear in more than one category', () => {
    const out = expandCategories(['academic', 'academic']);
    expect(new Set(out).size).toBe(out.length);
  });

  it('returns nothing for no categories', () => {
    expect(expandCategories([])).toEqual([]);
  });

  it('ships the dating, proxies and search-engine bundles (Cold Turkey parity)', () => {
    expect(expandCategories(['dating'])).toContain('tinder.com');
    expect(expandCategories(['proxies'])).toContain('croxyproxy.com');
    // Google is pinned to its search host so the bundle does not also block Gmail.
    const search = expandCategories(['search-engines']);
    expect(search).toContain('www.google.com');
    expect(search).toContain('duckduckgo.com');
    expect(search).not.toContain('google.com');
  });

  it('returns nothing for the blocklist-backed categories', () => {
    // gambling and adult are populated from an imported blocklist at install time,
    // not hardcoded here. Allowlist-first already blocks them at Strict and above.
    expect(expandCategories(['adult'])).toEqual([]);
    expect(expandCategories(['gambling'])).toEqual([]);
  });
});

describe('categoryOf', () => {
  it('finds the category a domain came from', () => {
    expect(categoryOf('arxiv.org')).toBe('academic');
    expect(categoryOf('reddit.com')).toBe('social-media');
  });

  it('is case-insensitive', () => {
    expect(categoryOf('ARXIV.ORG')).toBe('academic');
  });

  it('returns null for something uncategorised', () => {
    expect(categoryOf('some-random-site.example')).toBeNull();
  });
});

describe('category data hygiene', () => {
  it('has an entry for every declared category', () => {
    for (const c of WEBSITE_CATEGORIES) {
      expect(CATEGORY_DOMAINS[c]).toBeDefined();
    }
  });

  it('every seeded domain is parseable, so no category silently ships dead rules', () => {
    for (const [category, domains] of Object.entries(CATEGORY_DOMAINS)) {
      for (const d of domains) {
        expect(normalizeHost(d), `${category}: ${d}`).not.toBeNull();
      }
    }
  });

  it('has no duplicates within a category', () => {
    for (const [category, domains] of Object.entries(CATEGORY_DOMAINS)) {
      expect(new Set(domains).size, category).toBe(domains.length);
    }
  });
});
