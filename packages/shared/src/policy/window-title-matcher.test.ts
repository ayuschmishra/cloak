import { describe, expect, it } from 'vitest';
import {
  CompiledTitleRules,
  compileTitlePattern,
  isUsableTitlePattern,
  matchesWindowTitle,
} from './window-title-matcher.js';

describe('matching a window title', () => {
  it('wraps the pattern in wildcards exactly where the user put them', () => {
    expect(matchesWindowTitle('YouTube - Google Chrome', ['*YouTube*'])).toBe(true);
    expect(matchesWindowTitle('Gmail - Google Chrome', ['*YouTube*'])).toBe(false);
    // A bare word matches only the whole title, not a title containing it.
    expect(matchesWindowTitle('Steam', ['Steam'])).toBe(true);
    expect(matchesWindowTitle('Steam Library', ['Steam'])).toBe(false);
    expect(matchesWindowTitle('Steam Library', ['Steam*'])).toBe(true);
  });

  it('is case-insensitive, as Cold Turkey says window titles are', () => {
    expect(matchesWindowTitle('watch youtube now', ['*YOUTUBE*'])).toBe(true);
  });

  it('treats regex characters in the pattern as plain text', () => {
    expect(matchesWindowTitle('Prices (USD) [sale]', ['*(USD)*'])).toBe(true);
    expect(matchesWindowTitle('Prices USD sale', ['*(USD)*'])).toBe(false);
    // A dot is a literal dot, not "any character".
    expect(matchesWindowTitle('aXb', ['a.b'])).toBe(false);
    expect(matchesWindowTitle('a.b', ['a.b'])).toBe(true);
  });

  it('never matches a blank title', () => {
    expect(matchesWindowTitle('', ['*'])).toBe(false);
    expect(matchesWindowTitle('   ', ['*game*'])).toBe(false);
  });

  it('matches when any one pattern matches', () => {
    expect(matchesWindowTitle('Discord', ['*Slack*', 'Discord'])).toBe(true);
  });
});

describe('rejecting a pattern that would match everything', () => {
  it('refuses blank, all-wildcard and wildcard-plus-space patterns', () => {
    for (const bad of ['', '   ', '*', '**', '* *', ' * * ']) {
      expect(isUsableTitlePattern(bad)).toBe(false);
      expect(compileTitlePattern(bad)).toBeNull();
    }
  });

  it('keeps a pattern that has any real text in it', () => {
    for (const ok of ['*a*', 'YouTube', 'game *', '*- Private']) {
      expect(isUsableTitlePattern(ok)).toBe(true);
    }
  });
});

describe('CompiledTitleRules', () => {
  it('separates the usable patterns from the ones it had to drop', () => {
    const rules = CompiledTitleRules.compile(['*YouTube*', '*', 'Steam']);
    expect(rules.invalidPatterns).toEqual(['*']);
    expect(rules.matches('watch YouTube')).toBe(true);
    expect(rules.matches('Steam')).toBe(true);
    expect(rules.matches('anything else')).toBe(false);
  });
});
