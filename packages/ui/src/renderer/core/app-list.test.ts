import { describe, expect, it } from 'vitest';
import { appListText, mergeApps, parseAppList } from './app-list.js';

describe('parseAppList', () => {
  it('reads exe names, full paths and folder paths, ignoring junk', () => {
    const r = parseAppList(
      [
        '# my blocked apps',
        'discord.exe',
        'C:\\Program Files\\Steam\\steam.exe',
        'C:\\Games\\',
        '',
        'just some words',
        '"spotify.exe"',
      ].join('\n'),
    );
    expect(r.entries).toEqual([
      'discord.exe',
      'C:\\Program Files\\Steam\\steam.exe',
      'C:\\Games\\',
      'spotify.exe',
    ]);
    expect(r.skipped).toBe(1);
  });

  it('drops duplicates case-insensitively', () => {
    expect(parseAppList('Discord.exe\ndiscord.exe').entries).toEqual(['Discord.exe']);
  });
});

describe('mergeApps', () => {
  it('adds only what is new, ignoring case', () => {
    expect(mergeApps(['Discord.exe'], ['discord.exe', 'steam.exe'])).toEqual({
      next: ['Discord.exe', 'steam.exe'],
      added: 1,
    });
  });
});

describe('appListText', () => {
  it('writes one per line with a trailing newline, or nothing when empty', () => {
    expect(appListText(['a.exe', 'b.exe'])).toBe('a.exe\r\nb.exe\r\n');
    expect(appListText([])).toBe('');
  });
});
