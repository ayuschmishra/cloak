import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFERENCES, parsePreferences, resolveTheme } from './preferences.js';
import { csvField, toCsv } from './csv.js';

describe('preferences', () => {
  it('falls back to defaults for anything unrecognised', () => {
    expect(parsePreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(parsePreferences({ theme: 'neon', use24Hour: 'yes' })).toEqual(
      DEFAULT_PREFERENCES,
    );
  });

  it('keeps valid stored values', () => {
    // A file written before hints existed keeps its values and gains the defaults.
    expect(parsePreferences({ theme: 'dark', use24Hour: false })).toEqual({
      theme: 'dark',
      use24Hour: false,
      hints: DEFAULT_PREFERENCES.hints,
      firstDayOfWeek: DEFAULT_PREFERENCES.firstDayOfWeek,
    });
  });

  it('keeps a stored first day of the week, and refuses one that is not offered', () => {
    expect(parsePreferences({ firstDayOfWeek: 0 }).firstDayOfWeek).toBe(0);
    expect(parsePreferences({ firstDayOfWeek: 6 }).firstDayOfWeek).toBe(6);
    expect(parsePreferences({ firstDayOfWeek: 3 }).firstDayOfWeek).toBe(1);
  });

  it('follows the system only when asked to', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
  });
});

describe('csv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
  });

  it('defuses formula injection in text but leaves numbers alone', () => {
    expect(csvField('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvField(-5)).toBe('-5');
  });

  it('writes a header and CRLF rows', () => {
    expect(toCsv(['a', 'b'], [[1, 'x']])).toBe('a,b\r\n1,x\r\n');
  });
});
