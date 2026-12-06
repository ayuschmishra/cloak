import { describe, expect, it } from 'vitest';
import { CompiledAppPolicy } from './app-matcher.js';
import {
  basename,
  isProtectedProcess,
  protectedProcessList,
} from './protected-processes.js';
import type { AppPolicy } from '../types/policy.js';

function policy(over: Partial<AppPolicy> = {}): AppPolicy {
  return {
    allow: [],
    deny: [],
    defaultAction: 'block',
    terminateOnLaunch: true,
    allowedBrowsers: [],
    blockAction: 'force-close',
    windowTitles: [],
    ...over,
  };
}
const compile = (o: Partial<AppPolicy> = {}): CompiledAppPolicy =>
  CompiledAppPolicy.compile(policy(o));

describe('basename', () => {
  it.each([
    ['C:\\Program Files\\VS Code\\code.exe', 'code.exe'],
    ['/usr/bin/node', 'node'],
    ['code.exe', 'code.exe'],
    ['"C:\\Program Files\\x\\y.exe"', 'y.exe'],
  ])('%s → %s', (input, expected) => expect(basename(input)).toBe(expected));
});

describe('name rules', () => {
  const p = compile({ allow: ['code.exe', 'obsidian.exe'] });

  it('matches by executable name wherever it lives', () => {
    expect(p.decide('code.exe').verdict).toBe('allow');
    expect(
      p.decide('C:\\Users\\ASUS\\AppData\\Local\\Programs\\VS Code\\code.exe').verdict,
    ).toBe('allow');
  });

  it('is case-insensitive, as Windows paths are', () => {
    expect(p.decide('CODE.EXE').verdict).toBe('allow');
    expect(p.decide('C:\\X\\Code.Exe').verdict).toBe('allow');
  });

  it('blocks what is not listed', () => {
    expect(p.decide('discord.exe').verdict).toBe('block');
  });

  it('does not match a longer name that merely contains the rule', () => {
    expect(p.decide('notcode.exe').verdict).toBe('block');
    expect(p.decide('code.exe.bak').verdict).toBe('block');
  });
});

describe('path rules', () => {
  const p = compile({ allow: ['C:\\Program Files\\Git\\'] });

  it('a trailing separator makes the rule cover the whole directory', () => {
    expect(p.decide('C:\\Program Files\\Git\\bin\\git.exe').verdict).toBe('allow');
    expect(p.decide('C:\\Program Files\\Git\\usr\\bin\\bash.exe').verdict).toBe('allow');
  });

  it('does not leak into a sibling directory with a shared prefix', () => {
    expect(p.decide('C:\\Program Files\\GitHub Desktop\\x.exe').verdict).toBe('block');
  });

  it('accepts forward slashes, because people paste paths from everywhere', () => {
    const q = compile({ allow: ['C:/Tools/'] });
    expect(q.decide('C:\\Tools\\thing.exe').verdict).toBe('allow');
  });
});

describe('deny beats allow', () => {
  const p = compile({ allow: ['chrome.exe'], deny: ['chrome.exe'] });
  it('blocks when a program is on both lists', () => {
    expect(p.decide('chrome.exe').verdict).toBe('block');
  });
});

describe('protected processes', () => {
  it('never blocks the shell, even when explicitly denied', () => {
    // Honouring this would leave the user staring at an empty desktop with no
    // route to the 48-hour reset — design rule R1 failing at its worst.
    const p = compile({ deny: ['explorer.exe'], defaultAction: 'block' });
    expect(p.decide('explorer.exe')).toMatchObject({
      verdict: 'allow',
      reason: 'protected-process',
    });
    expect(p.shouldTerminate('explorer.exe')).toBe(false);
  });

  it.each([
    'winlogon.exe',
    'lsass.exe',
    'csrss.exe',
    'taskmgr.exe',
    'MsMpEng.exe',
    'utilman.exe',
    'cloak-core.exe',
  ])('%s can never be terminated', (exe) => {
    const p = compile({ deny: [exe] });
    expect(isProtectedProcess(exe)).toBe(true);
    expect(p.shouldTerminate(exe)).toBe(false);
  });

  it('protects by basename regardless of path', () => {
    expect(isProtectedProcess('C:\\Windows\\System32\\lsass.exe')).toBe(true);
  });

  it('keeps a recovery route, an accessibility tool and security software on the list', () => {
    const list = protectedProcessList();
    expect(list).toContain('taskmgr.exe');
    expect(list).toContain('narrator.exe');
    expect(list).toContain('msmpeng.exe');
  });

  it('does not protect ordinary applications', () => {
    expect(isProtectedProcess('discord.exe')).toBe(false);
    expect(isProtectedProcess('steam.exe')).toBe(false);
  });
});

describe('phase 9 conditional unprotection', () => {
  it('leaves the floor exactly as it was when no unprotect is given', () => {
    // Every call site before phase 9, and any call not evaluating a hardening
    // plan, omits the second argument entirely.
    expect(isProtectedProcess('taskmgr.exe')).toBe(true);
    expect(isProtectedProcess('control.exe')).toBe(true);
    expect(isProtectedProcess('systemsettings.exe')).toBe(true);
    expect(isProtectedProcess('mmc.exe')).toBe(true);
  });

  it('unprotects taskmgr.exe only while blockTaskManager is on', () => {
    expect(isProtectedProcess('taskmgr.exe', { blockTaskManager: true })).toBe(false);
    expect(isProtectedProcess('taskmgr.exe', { blockTaskManager: false })).toBe(true);
    expect(isProtectedProcess('taskmgr.exe', { blockTimeSettings: true })).toBe(true);
  });

  it('unprotects control.exe only under blockTimeSettings, not blockAccountSettings', () => {
    expect(isProtectedProcess('control.exe', { blockTimeSettings: true })).toBe(false);
    expect(isProtectedProcess('control.exe', { blockAccountSettings: true })).toBe(true);
  });

  it('unprotects systemsettings.exe and mmc.exe under either settings capability', () => {
    for (const name of ['systemsettings.exe', 'mmc.exe']) {
      expect(isProtectedProcess(name, { blockTimeSettings: true })).toBe(false);
      expect(isProtectedProcess(name, { blockAccountSettings: true })).toBe(false);
      expect(isProtectedProcess(name, {})).toBe(true);
    }
  });

  it('regedit.exe stays protected whatever is on — decision 5', () => {
    expect(
      isProtectedProcess('regedit.exe', {
        blockTaskManager: true,
        blockTimeSettings: true,
        blockAccountSettings: true,
      }),
    ).toBe(true);
  });

  it('winlogon, csrss and lsass stay protected even with every hardening capability on', () => {
    const everything = {
      blockTaskManager: true,
      blockTimeSettings: true,
      blockAccountSettings: true,
    };
    for (const exe of ['winlogon.exe', 'csrss.exe', 'lsass.exe']) {
      expect(isProtectedProcess(exe, everything)).toBe(true);
    }
  });

  it('is restored the moment the capability goes back off', () => {
    expect(isProtectedProcess('taskmgr.exe', { blockTaskManager: true })).toBe(false);
    expect(isProtectedProcess('taskmgr.exe', { blockTaskManager: false })).toBe(true);
  });

  it('threads through CompiledAppPolicy.decide and .shouldTerminate', () => {
    const p = compile({ deny: ['taskmgr.exe'], terminateOnLaunch: true });
    // Unprotected nowhere: the deny rule cannot reach it, because the floor
    // still applies without an unprotect argument.
    expect(p.decide('taskmgr.exe').verdict).toBe('allow');
    expect(p.decide('taskmgr.exe').reason).toBe('protected-process');
    expect(p.shouldTerminate('taskmgr.exe')).toBe(false);

    // With the capability on, the floor narrows and the user's own deny rule
    // is what decides it instead.
    expect(p.decide('taskmgr.exe', { blockTaskManager: true }).verdict).toBe('block');
    expect(p.shouldTerminate('taskmgr.exe', { blockTaskManager: true })).toBe(true);
  });
});

describe('termination', () => {
  it('does not terminate when the policy only warns', () => {
    const p = compile({ deny: ['discord.exe'], terminateOnLaunch: false });
    expect(p.decide('discord.exe').verdict).toBe('block');
    expect(p.shouldTerminate('discord.exe')).toBe(false);
  });

  it('terminates a blocked app when the policy says to', () => {
    const p = compile({ deny: ['discord.exe'], terminateOnLaunch: true });
    expect(p.shouldTerminate('discord.exe')).toBe(true);
  });

  it('never terminates an allowed app', () => {
    const p = compile({ allow: ['code.exe'], terminateOnLaunch: true });
    expect(p.shouldTerminate('code.exe')).toBe(false);
  });
});

describe('default action and hygiene', () => {
  it('allows the unlisted under a denylist policy', () => {
    expect(compile({ defaultAction: 'allow' }).decide('anything.exe').verdict).toBe(
      'allow',
    );
  });

  it('blocks empty input', () => {
    expect(compile({ defaultAction: 'allow' }).decide('   ').reason).toBe(
      'malformed-input',
    );
  });

  it('collects unparseable rules', () => {
    expect(compile({ allow: ['code.exe', '  '] }).invalidRules).toHaveLength(1);
  });
});
