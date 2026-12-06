import { describe, expect, it } from 'vitest';
import { ACCENTS, accentFor, accentVar, isAccent } from './accents.js';

describe('categorical accents', () => {
  it('offers five distinct identity colours', () => {
    expect(new Set(ACCENTS).size).toBe(5);
    expect(ACCENTS).toContain('orange');
    expect(ACCENTS).toContain('violet');
  });

  it('recognises its own names and rejects the semantic tones', () => {
    expect(isAccent('blue')).toBe(true);
    // Tones mean good/bad; accents mean *which*. Mixing them would let a profile
    // colour read as a status.
    expect(isAccent('attention')).toBe(false);
    expect(isAccent('focus')).toBe(false);
  });

  it('maps a known accent to its variable', () => {
    expect(accentVar('violet')).toBe('var(--cat-violet)');
  });

  it('gives an unknown name a stable colour rather than none', () => {
    const first = accentVar('Thesis Writing');
    expect(first).toMatch(/^var\(--cat-[a-z]+\)$/);
    expect(accentVar('Thesis Writing')).toBe(first);
    expect(accentVar(undefined)).toMatch(/^var\(--cat-[a-z]+\)$/);
  });

  it('spreads names across the palette rather than piling onto one', () => {
    const names = ['Study', 'Deep Work', 'Coding', 'Research', 'Side Project', 'Reading'];
    const used = new Set(names.map((n) => accentFor(n)));
    expect(used.size).toBeGreaterThan(1);
  });
});
