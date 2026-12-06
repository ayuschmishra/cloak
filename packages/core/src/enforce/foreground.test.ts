import { describe, expect, it, beforeEach } from 'vitest';
import { FakeCommandRunner } from './ports.js';
import { ForegroundTracker, parseForegroundProcessName } from './foreground.js';

const MIN = 60_000;
let runner: FakeCommandRunner;
let tracker: ForegroundTracker;

beforeEach(() => {
  runner = new FakeCommandRunner();
  tracker = new ForegroundTracker({ runner });
});

/** Scripts the next `powershell` call to answer as if `name` were in the foreground. */
function foreground(name: string | null): void {
  runner.setDefault({ code: 0, stdout: name === null ? '' : `${name}\n` });
}

describe('parseForegroundProcessName', () => {
  it('trims the process name off stdout', () => {
    expect(parseForegroundProcessName('discord.exe\r\n')).toBe('discord.exe');
  });

  it('is null for blank output — no foreground window', () => {
    expect(parseForegroundProcessName('')).toBeNull();
    expect(parseForegroundProcessName('\r\n')).toBeNull();
  });

  it('reads only the first line', () => {
    expect(parseForegroundProcessName('code.exe\r\nnoise\r\n')).toBe('code.exe');
  });
});

describe('the PowerShell command', () => {
  it('P/Invokes GetForegroundWindow and GetWindowThreadProcessId, then resolves the pid', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    const line = runner.commandLines()[0] ?? '';
    expect(line).toContain('powershell');
    expect(line).toContain('Add-Type');
    expect(line).toContain('GetForegroundWindow');
    expect(line).toContain('GetWindowThreadProcessId');
    expect(line).toContain('Get-Process');
  });

  it('runs with no profile and a bypassed execution policy, like every other adapter', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    const call = runner.calls[0];
    expect(call?.args).toEqual(
      expect.arrayContaining([
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
      ]),
    );
  });
});

describe('dwell bookkeeping', () => {
  it('opens a dwell on the first poll and reports nothing yet', async () => {
    foreground('code.exe');
    const completed = await tracker.poll(0, true);
    expect(completed).toBeNull();
  });

  it('reports nothing while the same app stays in the foreground', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    const completed = await tracker.poll(1 * MIN, true);
    expect(completed).toBeNull();
  });

  it('closes the old dwell and opens a new one when the foreground app changes', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    foreground('discord.exe');
    const completed = await tracker.poll(5 * MIN, true);
    expect(completed).toEqual({
      target: 'code.exe',
      startedAtWallClock: 0,
      endedAtWallClock: 5 * MIN,
      incognito: false,
    });

    foreground('discord.exe');
    const stillOpen = await tracker.poll(6 * MIN, true);
    expect(stillOpen).toBeNull();
  });

  it('closes the dwell when the foreground window goes away (lock screen, secure desktop)', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    foreground(null);
    const completed = await tracker.poll(2 * MIN, true);
    expect(completed).toEqual({
      target: 'code.exe',
      startedAtWallClock: 0,
      endedAtWallClock: 2 * MIN,
      incognito: false,
    });
  });

  it('never marks an app entry incognito', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    foreground('discord.exe');
    const completed = await tracker.poll(1 * MIN, true);
    expect(completed?.incognito).toBe(false);
  });
});

describe('a failed read is "no data this tick", not "nothing in the foreground"', () => {
  it('leaves an open dwell untouched when the command fails', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);

    runner.setDefault({ code: 1, stdout: '', stderr: 'boom' });
    const duringFailure = await tracker.poll(1 * MIN, true);
    expect(duringFailure).toBeNull();

    // The dwell that started at 0 is still open — proven by it still being the
    // one that closes, with its original start time intact.
    foreground('discord.exe');
    const completed = await tracker.poll(2 * MIN, true);
    expect(completed).toEqual({
      target: 'code.exe',
      startedAtWallClock: 0,
      endedAtWallClock: 2 * MIN,
      incognito: false,
    });
  });

  it('reports nothing and opens nothing if every read fails from the start', async () => {
    runner.setDefault({ code: 1, stdout: '', stderr: 'boom' });
    const completed = await tracker.poll(0, true);
    expect(completed).toBeNull();
    expect(runner.calls).toHaveLength(1);
  });
});

describe('inactive (no session locked)', () => {
  it('does not run PowerShell at all while inactive', async () => {
    const completed = await tracker.poll(0, false);
    expect(completed).toBeNull();
    expect(runner.calls).toHaveLength(0);
  });

  it('closes an open dwell the moment the session that was tracking it ends', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    const completed = await tracker.poll(3 * MIN, false);
    expect(completed).toEqual({
      target: 'code.exe',
      startedAtWallClock: 0,
      endedAtWallClock: 3 * MIN,
      incognito: false,
    });
  });

  it('stays quiet on the next inactive poll — nothing left to close', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    await tracker.poll(1 * MIN, false);
    const secondInactivePoll = await tracker.poll(2 * MIN, false);
    expect(secondInactivePoll).toBeNull();
    expect(runner.calls).toHaveLength(1);
  });

  it('starts a fresh dwell once active again, with no memory of the one before', async () => {
    foreground('code.exe');
    await tracker.poll(0, true);
    await tracker.poll(1 * MIN, false);

    foreground('code.exe');
    const completed = await tracker.poll(10 * MIN, true);
    expect(completed).toBeNull();
    foreground('discord.exe');
    const secondClose = await tracker.poll(11 * MIN, true);
    expect(secondClose?.startedAtWallClock).toBe(10 * MIN);
  });
});
