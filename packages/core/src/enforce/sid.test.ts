import { describe, expect, it } from 'vitest';
import { resolveInteractiveUser, parseResolution } from './sid.js';
import { FakeCommandRunner } from './ports.js';

describe('parseResolution', () => {
  it('reads the SID and account off the last line', () => {
    expect(
      parseResolution('S-1-5-21-1111111111-2222222222-3333333333-1001\tDESKTOP\\asus'),
    ).toEqual({
      sid: 'S-1-5-21-1111111111-2222222222-3333333333-1001',
      account: 'DESKTOP\\asus',
    });
  });

  it('rejects a well-known SID', () => {
    // SYSTEM (S-1-5-18) matching the pattern would repeat the exact HKCU
    // mistake this module exists to avoid — writing to a hive nothing reads.
    expect(parseResolution('S-1-5-18\tNT AUTHORITY\\SYSTEM')).toBeNull();
  });

  it('rejects malformed output', () => {
    expect(parseResolution('')).toBeNull();
    expect(parseResolution('not-a-sid\tsomeone')).toBeNull();
    expect(parseResolution('S-1-5-21-1-2-3-1001')).toBeNull(); // no tab, no account
  });

  it('takes the last non-empty line, tolerating leading noise', () => {
    expect(
      parseResolution(
        '\nWARNING: something unrelated\nS-1-5-21-1-2-3-1001\tDOMAIN\\bob\n',
      ),
    ).toEqual({ sid: 'S-1-5-21-1-2-3-1001', account: 'DOMAIN\\bob' });
  });
});

describe('resolveInteractiveUser', () => {
  it('returns null when the command fails', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 1, stdout: '', stderr: 'no explorer.exe' });
    expect(await resolveInteractiveUser(runner)).toBeNull();
  });

  it('parses a successful resolution', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({
      code: 0,
      stdout: 'S-1-5-21-1-2-3-1001\tDESKTOP\\asus\r\n',
      stderr: '',
    });
    expect(await resolveInteractiveUser(runner)).toEqual({
      sid: 'S-1-5-21-1-2-3-1001',
      account: 'DESKTOP\\asus',
    });
  });

  it('asks through powershell, not a shell built-in', async () => {
    const runner = new FakeCommandRunner();
    await resolveInteractiveUser(runner);
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.command).toBe('powershell');
  });

  it('asks for the console user before the explorer.exe owner (B37)', async () => {
    // Two accounts signed in: the first explorer.exe may be the background one.
    const runner = new FakeCommandRunner();
    await resolveInteractiveUser(runner);
    const script = runner.calls[0]?.args.at(-1) ?? '';
    const consoleAt = script.indexOf('Win32_ComputerSystem');
    const explorerAt = script.indexOf('explorer.exe');
    expect(consoleAt).toBeGreaterThanOrEqual(0);
    expect(explorerAt).toBeGreaterThan(consoleAt);
  });
});
