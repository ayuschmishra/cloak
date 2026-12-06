import { describe, expect, it } from 'vitest';
import type { AppPolicy, Policy } from '@cloak/shared';
import { planFor } from '../service/enforcer.js';
import { STUDY_POLICY, CUSTOM_POLICY } from '../policy/defaults.js';
import { FakeCommandRunner } from './ports.js';
import {
  WindowGuard,
  buildActionScript,
  decideWindowActions,
  parseWindowList,
  windowGuardWanted,
  type WindowInfo,
} from './window-guard.js';

const planWith = (appsOver: Partial<AppPolicy>, base: Policy = STUDY_POLICY) =>
  planFor({ ...base, apps: { ...base.apps, ...appsOver } }, 'sess-1');

const win = (over: Partial<WindowInfo>): WindowInfo => ({
  pid: 100,
  name: 'discord.exe',
  handle: '66000',
  title: 'Discord',
  ...over,
});

describe('deciding what to do with each window', () => {
  it('closes a window whose title matches, when the action is force-close', () => {
    const plan = planWith({ windowTitles: ['*YouTube*'] });
    const actions = decideWindowActions(
      [win({ name: 'chrome.exe', title: 'YouTube - Google Chrome' })],
      plan,
    );
    expect(actions).toEqual([
      {
        handle: '66000',
        pid: 100,
        name: 'chrome.exe',
        kind: 'close',
        reason: 'window-title',
      },
    ]);
  });

  it('minimises a title-matched window when the action is minimise', () => {
    const plan = planWith({ windowTitles: ['*YouTube*'], blockAction: 'minimize' });
    const [action] = decideWindowActions(
      [win({ name: 'chrome.exe', title: 'watch YouTube' })],
      plan,
    );
    expect(action?.kind).toBe('minimize');
    expect(action?.reason).toBe('window-title');
  });

  it('minimises a blocked app’s window when the action is minimise', () => {
    // Study is an allowlist, so discord.exe is blocked. Minimise, not close.
    const plan = planWith({ blockAction: 'minimize' });
    const [action] = decideWindowActions([win({ name: 'discord.exe' })], plan);
    expect(action).toMatchObject({ kind: 'minimize', reason: 'blocked-app' });
  });

  it('leaves blocked apps to the process sweeper when the action is force-close', () => {
    // Force-close + no title rule: ProcessEnforcer kills them, so nothing here.
    expect(decideWindowActions([win({ name: 'discord.exe' })], planWith({}))).toEqual([]);
  });

  it('never touches a protected program’s window, even a title match', () => {
    const plan = planWith({ windowTitles: ['*'], blockAction: 'minimize' });
    // '*' is dropped as unusable; use a real pattern that matches explorer.
    const plan2 = planWith({ windowTitles: ['*Explorer*'], blockAction: 'minimize' });
    expect(
      decideWindowActions([win({ name: 'explorer.exe', title: 'File Explorer' })], plan2),
    ).toEqual([]);
    // And an allowed, non-protected app is left alone too (Study allows obsidian).
    expect(
      decideWindowActions([win({ name: 'obsidian.exe', title: 'notes.md' })], plan),
    ).toEqual([]);
  });

  it('does nothing at a level that does not terminate apps', () => {
    const plan = planWith({ windowTitles: ['*YouTube*'] }, CUSTOM_POLICY);
    const light = planFor(
      {
        ...CUSTOM_POLICY,
        lockdown: 'light',
        apps: { ...CUSTOM_POLICY.apps, windowTitles: ['*YouTube*'] },
      },
      's',
    );
    expect(decideWindowActions([win({ title: 'YouTube' })], light)).toEqual([]);
    void plan;
  });

  it('ignores a window with no real handle', () => {
    const plan = planWith({ windowTitles: ['Discord'] });
    expect(decideWindowActions([win({ handle: '0' })], plan)).toEqual([]);
    expect(decideWindowActions([win({ handle: '' })], plan)).toEqual([]);
  });

  it('acts on a title match once, not twice, when the app is also blocked', () => {
    const plan = planWith({ windowTitles: ['Discord'], blockAction: 'minimize' });
    const actions = decideWindowActions(
      [win({ name: 'discord.exe', title: 'Discord' })],
      plan,
    );
    expect(actions).toHaveLength(1);
    expect(actions[0]?.reason).toBe('window-title');
  });
});

describe('windowGuardWanted', () => {
  it('is on for a title rule or the minimise action, off otherwise', () => {
    expect(windowGuardWanted(planWith({ windowTitles: ['*game*'] }))).toBe(true);
    expect(windowGuardWanted(planWith({ blockAction: 'minimize' }))).toBe(true);
    expect(windowGuardWanted(planWith({}))).toBe(false);
    // An only-invalid title list is not a rule.
    expect(windowGuardWanted(planWith({ windowTitles: ['*'] }))).toBe(false);
    // Light does not terminate apps.
    expect(
      windowGuardWanted(
        planFor(
          {
            ...CUSTOM_POLICY,
            lockdown: 'light',
            apps: { ...CUSTOM_POLICY.apps, windowTitles: ['*game*'] },
          },
          's',
        ),
      ),
    ).toBe(false);
  });
});

describe('parsing the window list', () => {
  it('reads pid, name, handle and a title that may contain tabs', () => {
    const stdout = [
      '7800\tchrome.exe\t132090\tYouTube - Google Chrome',
      '9100\tgame.exe\t44210\tTab\tInside\tTitle',
      'junk line',
      '',
    ].join('\r\n');
    expect(parseWindowList(stdout)).toEqual([
      {
        pid: 7800,
        name: 'chrome.exe',
        handle: '132090',
        title: 'YouTube - Google Chrome',
      },
      { pid: 9100, name: 'game.exe', handle: '44210', title: 'Tab\tInside\tTitle' },
    ]);
  });
});

describe('building the action script', () => {
  it('is null when there is nothing to do', () => {
    expect(buildActionScript([])).toBeNull();
  });

  it('emits ShowWindow for a minimise and PostMessage for a close, with the handle', () => {
    const script = buildActionScript([
      { handle: '111', pid: 1, name: 'a.exe', kind: 'minimize', reason: 'blocked-app' },
      { handle: '222', pid: 2, name: 'b.exe', kind: 'close', reason: 'window-title' },
    ]);
    expect(script).toContain('ShowWindow([IntPtr]111, 6)');
    expect(script).toContain('PostMessage([IntPtr]222, 0x0010');
    expect(script).toContain('user32.dll');
  });
});

describe('the window guard over a fake runner', () => {
  const guard = (plan = planWith({ windowTitles: ['*YouTube*'] })) => {
    const runner = new FakeCommandRunner();
    runner.reply('MainWindowHandle', {
      stdout: '7800\tchrome.exe\t132090\tYouTube - Google Chrome\r\n',
    });
    const acted: string[] = [];
    const g = new WindowGuard({ runner, onActed: (p) => acted.push(p.name) });
    return { runner, g, acted, plan };
  };

  it('enumerates windows then acts, and reports what it touched', async () => {
    const { runner, g, acted, plan } = guard();
    await g.apply(plan);
    const result = await g.sweep();

    expect(result).toEqual([{ name: 'chrome.exe', pid: 7800 }]);
    expect(acted).toEqual(['chrome.exe']);
    const lines = runner.commandLines();
    expect(lines.some((l) => l.includes('MainWindowHandle'))).toBe(true);
    expect(lines.some((l) => l.includes('PostMessage'))).toBe(true);
  });

  it('spawns nothing when the plan needs no window work', async () => {
    const { runner, g } = guard(planWith({}));
    await g.apply(planWith({}));
    expect(await g.sweep()).toEqual([]);
    expect(runner.commandLines()).toEqual([]);
  });

  it('stops after restore', async () => {
    const { runner, g, plan } = guard();
    await g.apply(plan);
    await g.restore();
    expect(await g.sweep()).toEqual([]);
    expect(runner.commandLines()).toEqual([]);
  });

  it('does nothing when the window list cannot be read', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('MainWindowHandle', { code: 1, stderr: 'denied' });
    const g = new WindowGuard({ runner });
    await g.apply(planWith({ windowTitles: ['*YouTube*'] }));
    expect(await g.sweep()).toEqual([]);
    // It asked for the list, but issued no action.
    expect(runner.commandLines().some((l) => l.includes('PostMessage'))).toBe(false);
  });
});
