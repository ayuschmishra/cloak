import { describe, expect, it } from 'vitest';
import type { WebsitePolicy } from '@cloak/shared';
import {
  addWebsiteEntry,
  blocksEverything,
  removeWebsiteEntries,
  websiteEntries,
} from './blockEntries.js';

const empty: WebsitePolicy = {
  allow: [],
  deny: [],
  allowCategories: [],
  denyCategories: [],
  allowDependencies: true,
  allowLoopback: true,
  allowPrivateNetwork: true,
  defaultAction: 'allow',
  urlRules: [],
};

const apply = (w: WebsitePolicy, patch: Partial<WebsitePolicy>): WebsitePolicy => ({
  ...w,
  ...patch,
});

const add = (w: WebsitePolicy, text: string, side: 'block' | 'allow' = 'block') => {
  const r = addWebsiteEntry(w, 'light', side, text);
  if (!r.ok) throw new Error(r.error);
  return apply(w, r.patch);
};

describe('Cold Turkey’s list grammar', () => {
  it('puts a bare site in the domain list, stripping the scheme and www.', () => {
    expect(add(empty, 'https://www.reddit.com').deny).toEqual(['reddit.com']);
  });

  it('turns a path into a page rule the extension enforces', () => {
    expect(add(empty, 'reddit.com/r/funny').urlRules).toEqual([
      { pattern: 'reddit.com/r/funny', action: 'deny' },
    ]);
  });

  it('turns *word* into a word anywhere in the address', () => {
    expect(add(empty, '*casino*').urlRules).toEqual([
      { pattern: 'keyword:casino', action: 'deny' },
    ]);
    expect(websiteEntries(add(empty, '*casino*'), 'light', 'block')[0]?.label).toBe(
      '*casino*',
    );
  });

  it('treats *.* as the entire internet, and shows it once', () => {
    const w = add(empty, '*.*');
    expect(blocksEverything(w)).toBe(true);
    expect(websiteEntries(w, 'light', 'block').map((e) => e.label)).toEqual(['*.*']);
    // Adding it again changes nothing.
    expect(add(w, '*.*')).toEqual(w);
  });

  it('removes the entire internet at every level — it is always the user’s choice', () => {
    const light = add(empty, '*.*');
    const cleared = apply(
      light,
      removeWebsiteEntries(light, 'light', 'block', new Set(['everything'])),
    );
    expect(blocksEverything(cleared)).toBe(false);

    const strict = { ...empty, defaultAction: 'block' as const };
    const [entry] = websiteEntries(strict, 'strict', 'block');
    expect(entry?.removable).toBe(true);
    const opened = apply(
      strict,
      removeWebsiteEntries(strict, 'strict', 'block', new Set(['everything'])),
    );
    expect(blocksEverything(opened)).toBe(false);
  });

  it('adds exceptions to the allow side', () => {
    const w = add(add(empty, 'github.com', 'allow'), 'reddit.com/r/study/*', 'allow');
    expect(w.allow).toEqual(['github.com']);
    expect(w.urlRules).toEqual([{ pattern: 'reddit.com/r/study/*', action: 'allow' }]);
  });

  it('refuses the entire internet as an exception, and nonsense anywhere', () => {
    expect(addWebsiteEntry(empty, 'light', 'allow', '*.*').ok).toBe(false);
    expect(addWebsiteEntry(empty, 'light', 'block', 'not a site').ok).toBe(false);
  });

  it('folds a duplicate whatever its case', () => {
    expect(add(add(empty, 'GitHub.com'), 'github.com').deny).toEqual(['github.com']);
  });

  it('accepts a named category', () => {
    expect(add(empty, 'category: social media').denyCategories).toEqual(['social-media']);
    expect(addWebsiteEntry(empty, 'light', 'block', 'category: nothing').ok).toBe(false);
  });
});
