import { describe, expect, it } from 'vitest';
import { FakeCommandRunner } from '../enforce/ports.js';
import {
  InteractiveSessionProbe,
  parseExplorerSessions,
} from '../enforce/interactive-sessions.js';
import { AutostartWatcher, BOOT_GRACE_MS, WAKE_GAP_MS } from './autostart-watcher.js';

const MIN = 60_000;
const LONG_UP = 3 * 60 * MIN;

/** Ticks and looks, fifteen seconds apart, the way the daemon drives it. */
function drive(watcher: AutostartWatcher, start = 1_700_000_000_000) {
  let now = start;
  return {
    look(sessions: readonly number[], uptimeMs = LONG_UP, afterMs = 15_000) {
      now += afterMs;
      watcher.tick(now);
      return watcher.observe({ sessions, uptimeMs });
    },
    tickOnly(afterMs = 15_000) {
      now += afterMs;
      watcher.tick(now);
    },
  };
}

describe('noticing a sign-in', () => {
  it('fires when a desktop session appears', () => {
    const d = drive(new AutostartWatcher());
    expect(d.look([])).toBeNull(); // boot, nobody signed in
    expect(d.look([])).toBeNull();
    expect(d.look([1])).toBe('sign-in');
    expect(d.look([1])).toBeNull(); // still the same session
  });

  it('fires again for a sign-out and a fresh sign-in, and for a second user', () => {
    const d = drive(new AutostartWatcher());
    d.look([1]);
    expect(d.look([])).toBeNull(); // signed out
    expect(d.look([2])).toBe('sign-in');
    expect(d.look([2, 3])).toBe('sign-in'); // fast user switching
  });

  it('does not count someone already signed in when it first looks', () => {
    expect(drive(new AutostartWatcher()).look([1])).toBeNull();
  });

  it('does count them shortly after boot, when an automatic sign-in can be first', () => {
    expect(drive(new AutostartWatcher()).look([1], 40_000)).toBe('sign-in');
    expect(drive(new AutostartWatcher()).look([1], BOOT_GRACE_MS + 1)).toBeNull();
  });

  it('starts over after a reset, so switching the feature on fires nothing', () => {
    const w = new AutostartWatcher();
    const d = drive(w);
    d.look([1]);
    w.reset();
    expect(d.look([1])).toBeNull();
  });
});

describe('noticing a wake from sleep', () => {
  it('fires when the gap between ticks says the computer slept', () => {
    const d = drive(new AutostartWatcher());
    d.look([1]);
    expect(d.look([1], LONG_UP, 45 * MIN)).toBe('wake');
    expect(d.look([1])).toBeNull();
  });

  it('ignores an ordinary late tick', () => {
    const d = drive(new AutostartWatcher());
    d.look([1]);
    expect(d.look([1], LONG_UP, WAKE_GAP_MS - 1)).toBeNull();
  });

  it('does not wake for a locked-out machine with nobody signed in', () => {
    const d = drive(new AutostartWatcher());
    d.look([]);
    expect(d.look([], LONG_UP, 45 * MIN)).toBeNull();
  });

  it('remembers a wake across looks that failed, and reports it once', () => {
    const d = drive(new AutostartWatcher());
    d.look([1]);
    d.tickOnly(30 * MIN); // the gap, on a tick whose look failed
    expect(d.look([1])).toBe('wake');
    expect(d.look([1])).toBeNull();
  });

  it('never fires for a clock moved backwards', () => {
    const d = drive(new AutostartWatcher());
    d.look([1]);
    expect(d.look([1], LONG_UP, -60 * MIN)).toBeNull();
  });

  it('calls a new desktop after a long gap a sign-in, not a wake', () => {
    const d = drive(new AutostartWatcher());
    d.look([]);
    expect(d.look([1], LONG_UP, 8 * 60 * MIN)).toBe('sign-in');
  });
});

describe('reading the desktop sessions from tasklist', () => {
  it('reads each explorer.exe’s session number', () => {
    const out = [
      '"explorer.exe","8124","Console","1","187,452 K"',
      '"explorer.exe","9930","RDP-Tcp#0","3","98,004 K"',
      '"Explorer.EXE","9931","Console","1","1,024 K"',
    ].join('\r\n');
    expect(parseExplorerSessions(out)).toEqual([1, 3]);
  });

  it('reads Windows’ "no tasks" line as nobody', () => {
    expect(
      parseExplorerSessions(
        'INFO: No tasks are running which match the specified criteria.\r\n',
      ),
    ).toEqual([]);
  });

  it('asks for exactly explorer.exe, and says "unknown" when it cannot ask', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', { stdout: '"explorer.exe","8124","Console","1","1 K"' });
    const probe = new InteractiveSessionProbe({ runner });
    expect(await probe.sessions()).toEqual([1]);
    expect(runner.commandLines()).toEqual([
      'tasklist /FI IMAGENAME eq explorer.exe /FO CSV /NH',
    ]);

    const failing = new FakeCommandRunner();
    failing.reply('tasklist', { code: 1, stderr: 'ERROR: Access denied' });
    expect(await new InteractiveSessionProbe({ runner: failing }).sessions()).toBeNull();
  });
});
