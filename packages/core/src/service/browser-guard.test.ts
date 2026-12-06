import { describe, expect, it } from 'vitest';
import { FakeCommandRunner } from '../enforce/ports.js';
import {
  BrowserGuard,
  BrowserKillGuard,
  KILL_COOLDOWN_MS,
  MAX_KILLS_PER_SESSION,
} from './browser-guard.js';
import {
  SUPPORTED_BROWSER_EXECUTABLES,
  UNSUPPORTED_BROWSER_EXECUTABLES,
} from '../enforce/blocklist.js';

const RUNNING = [
  '"explorer.exe","1200","Console","1","50 K"',
  '"chrome.exe","4210","Console","1","300 K"',
  '"firefox.exe","5000","Console","1","400 K"',
].join('\r\n');

describe('BrowserKillGuard — the rate limit, pure', () => {
  it('allows the first kill', () => {
    const g = new BrowserKillGuard();
    expect(g.peek(0)).toEqual({ allowed: true, degraded: false });
  });

  it('refuses a repeat within the cooldown', () => {
    const g = new BrowserKillGuard();
    g.recordKill(0);
    expect(g.peek(KILL_COOLDOWN_MS - 1).allowed).toBe(false);
    expect(g.peek(KILL_COOLDOWN_MS).allowed).toBe(true);
  });

  it('degrades once the session budget is spent, not before', () => {
    const g = new BrowserKillGuard();
    let t = 0;
    for (let i = 0; i < MAX_KILLS_PER_SESSION; i++) {
      expect(g.peek(t)).toEqual({ allowed: true, degraded: false });
      g.recordKill(t);
      t += KILL_COOLDOWN_MS;
    }
    expect(g.degraded).toBe(true);
    expect(g.killCount).toBe(MAX_KILLS_PER_SESSION);
    expect(g.peek(t)).toEqual({ allowed: false, degraded: true });
  });

  it('resets for a new session', () => {
    const g = new BrowserKillGuard();
    g.recordKill(0);
    g.recordKill(KILL_COOLDOWN_MS);
    g.recordKill(KILL_COOLDOWN_MS * 2);
    expect(g.degraded).toBe(true);
    g.reset();
    expect(g.degraded).toBe(false);
    expect(g.killCount).toBe(0);
    expect(g.peek(0).allowed).toBe(true);
  });
});

describe('exit test 5 — an Electron application is never mistaken for a browser', () => {
  // Named, real Electron apps someone doing focused work plausibly has open —
  // Cloak itself is one. None may appear on either browser list: the
  // supported list would make the escalation ladder try to close Cloak's own
  // UI as if it were an unfiltered browser, and the unsupported list would
  // have `isUnsupportedBrowserRunning` treat a code editor as a reason to
  // escalate. The plan's own instruction is a named, closed list rather than
  // "not Chrome, Edge or Brave" precisely so this stays true as both lists grow.
  const ELECTRON_APPS = [
    'cloak.exe',
    'code.exe',
    'discord.exe',
    'slack.exe',
    'obsidian.exe',
    'notion.exe',
    'figma.exe',
    'postman.exe',
    'whatsapp.exe',
    'signal.exe',
    'teams.exe',
  ];

  it('names no Electron app as an unsupported browser', () => {
    for (const exe of ELECTRON_APPS) {
      expect(UNSUPPORTED_BROWSER_EXECUTABLES).not.toContain(exe);
    }
  });

  it('names no Electron app as a supported browser either', () => {
    for (const exe of ELECTRON_APPS) {
      expect(SUPPORTED_BROWSER_EXECUTABLES).not.toContain(exe);
    }
  });

  it('does not report an unsupported browser running when only Electron apps are', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', {
      stdout: ELECTRON_APPS.map(
        (exe, i) => `"${exe}","${String(2000 + i)}","Console","1","100 K"`,
      ).join('\r\n'),
    });
    const g = new BrowserGuard({ runner });
    expect(await g.isUnsupportedBrowserRunning()).toBe(false);
  });
});

describe('BrowserGuard.isUnsupportedBrowserRunning', () => {
  it('is true when a listed unsupported browser is running', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', { stdout: RUNNING }); // includes firefox.exe
    const g = new BrowserGuard({ runner });
    expect(await g.isUnsupportedBrowserRunning()).toBe(true);
  });

  it('is false when only supported browsers and other apps are running', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', {
      stdout: [
        '"explorer.exe","1200","Console","1","50 K"',
        '"chrome.exe","4210","Console","1","300 K"',
        '"msedge.exe","4300","Console","1","300 K"',
      ].join('\r\n'),
    });
    const g = new BrowserGuard({ runner });
    expect(await g.isUnsupportedBrowserRunning()).toBe(false);
  });
});

describe('BrowserGuard — finding and closing the right processes', () => {
  function guard(onKilled?: (exes: readonly string[], reason: string) => void) {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', { stdout: RUNNING });
    const g = new BrowserGuard({
      runner,
      graceMs: 5_000,
      ...(onKilled ? { onKilled } : {}),
    });
    return { runner, g };
  }

  it('does nothing when no targets are named', async () => {
    const { runner, g } = guard();
    expect(await g.sweep([], 0, 'unheard')).toEqual([]);
    expect(runner.matching('taskkill')).toHaveLength(0);
  });

  it('does nothing when no named target is actually running', async () => {
    const { runner, g } = guard();
    expect(await g.sweep(['brave.exe'], 0, 'unheard')).toEqual([]);
    expect(runner.matching('taskkill')).toHaveLength(0);
  });

  it('asks a matching process to close before forcing it', async () => {
    const { runner, g } = guard();
    await g.sweep(['chrome.exe'], 0, 'unheard');
    // Without /F: the window gets a close request first, same courtesy
    // ProcessEnforcer already gives a blocked application.
    expect(runner.matching('taskkill /PID 4210')).toEqual(['taskkill /PID 4210']);
  });

  it('forces it only after the grace period, and records exactly one kill', async () => {
    const { runner, g } = guard();
    await g.sweep(['chrome.exe'], 0, 'unheard');
    await g.sweep(['chrome.exe'], 2_000, 'unheard');
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(0);
    expect(g.killCount).toBe(0);

    const killed = await g.sweep(['chrome.exe'], 6_000, 'unheard');
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(1);
    expect(killed.map((p) => p.name)).toEqual(['chrome.exe']);
    expect(g.killCount).toBe(1);
  });

  it('reports which executables were closed and why', async () => {
    const events: [readonly string[], string][] = [];
    const { g } = guard((exes, reason) => events.push([exes, reason]));
    await g.sweep(['chrome.exe', 'firefox.exe'], 0, 'unsupported-browser');
    await g.sweep(['chrome.exe', 'firefox.exe'], 6_000, 'unsupported-browser');
    expect(events).toHaveLength(1);
    expect(new Set(events[0]?.[0])).toEqual(new Set(['chrome.exe', 'firefox.exe']));
    expect(events[0]?.[1]).toBe('unsupported-browser');
  });

  it('never touches an unlisted process, whatever else is running', async () => {
    const { runner, g } = guard();
    await g.sweep(['chrome.exe', 'firefox.exe'], 0, 'unheard');
    await g.sweep(['chrome.exe', 'firefox.exe'], 6_000, 'unheard');
    expect(runner.matching('taskkill /PID 1200')).toHaveLength(0); // explorer.exe
  });

  it('is rate-limited: a second kill inside the cooldown does not happen', async () => {
    const { runner, g } = guard();
    await g.sweep(['chrome.exe'], 0, 'unheard');
    await g.sweep(['chrome.exe'], 6_000, 'unheard'); // kill #1
    expect(g.killCount).toBe(1);

    runner.clear();
    // A fresh instance of the same executable, well inside the cooldown.
    runner.reply('tasklist', {
      stdout: '"chrome.exe","9999","Console","1","300 K"',
    });
    await g.sweep(['chrome.exe'], 6_500, 'unheard');
    await g.sweep(['chrome.exe'], 12_000, 'unheard');
    expect(runner.matching('taskkill')).toHaveLength(0);
    expect(g.killCount).toBe(1);
  });

  it('degrades after three kills — the hosts layer holds the line from there', async () => {
    const { runner, g } = guard();
    let t = 0;
    for (let i = 0; i < MAX_KILLS_PER_SESSION; i++) {
      runner.clear();
      runner.reply('tasklist', {
        stdout: `"chrome.exe","${String(4000 + i)}","Console","1","300 K"`,
      });
      await g.sweep(['chrome.exe'], t, 'unheard');
      await g.sweep(['chrome.exe'], t + 6_000, 'unheard');
      t += KILL_COOLDOWN_MS + 6_000;
    }
    expect(g.degraded).toBe(true);
    expect(g.killCount).toBe(MAX_KILLS_PER_SESSION);

    runner.clear();
    runner.reply('tasklist', { stdout: '"chrome.exe","9000","Console","1","300 K"' });
    await g.sweep(['chrome.exe'], t, 'unheard');
    await g.sweep(['chrome.exe'], t + 6_000, 'unheard');
    expect(runner.matching('taskkill')).toHaveLength(0);
  });

  it('clears a pending ask once the target list empties, rather than force-killing stale state', async () => {
    const { runner, g } = guard();
    await g.sweep(['chrome.exe'], 0, 'unheard'); // asked, not yet forced
    await g.sweep([], 2_000, 'unheard'); // the gap closed on its own
    await g.sweep(['chrome.exe'], 6_000, 'unheard'); // reappears later
    // Treated as a fresh process, not one already past its grace period.
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(0);
  });

  it('resets cleanly for a new session', async () => {
    const { runner, g } = guard();
    await g.sweep(['chrome.exe'], 0, 'unheard');
    await g.sweep(['chrome.exe'], 6_000, 'unheard');
    expect(g.killCount).toBe(1);

    g.reset();
    expect(g.killCount).toBe(0);
    expect(g.degraded).toBe(false);
    runner.clear();
    await g.sweep(['chrome.exe'], 6_001, 'unheard');
    // A fresh ask, not treated as already past grace from the old session.
    expect(runner.matching('taskkill /PID 4210 /F')).toHaveLength(0);
    expect(runner.matching('taskkill /PID 4210')).toHaveLength(1);
  });
});
