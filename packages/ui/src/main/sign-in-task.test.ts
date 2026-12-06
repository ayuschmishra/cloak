import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { signInTaskName } from '@cloak/shared';
import { DEFAULT_APP_SETTINGS } from '../shell/app-settings.js';
import { SettingsFile } from './settings-file.js';
import { SignInTask, signInTaskXml, type Run, type RunResult } from './sign-in-task.js';

const TASK = signInTaskName('DESKTOP-1\\ayush');

/**
 * Nothing here touches Windows. The task's definition and every `schtasks`
 * command line are asserted against a recording runner; registering a real
 * task belongs to an installed build, on purpose — a test that left a real
 * sign-in task behind would change what the machine does at the next sign-in.
 */
const spec = {
  exePath: 'C:\\Program Files\\Cloak\\Cloak.exe',
  userId: 'DESKTOP-1\\ayush',
  args: ['--start-in-tray'],
};

describe('the sign-in task definition', () => {
  const xml = signInTaskXml(spec);

  it('triggers at this user’s sign-in, elevated and interactive', () => {
    expect(xml).toMatch(/<LogonTrigger>[\s\S]*<UserId>DESKTOP-1\\ayush<\/UserId>/);
    expect(xml).toContain('<LogonType>InteractiveToken</LogonType>');
    expect(xml).toContain('<RunLevel>HighestAvailable</RunLevel>');
  });

  it('overrides the defaults that would quietly break a window', () => {
    expect(xml).toContain('<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>');
    expect(xml).toContain(
      '<DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    );
    expect(xml).toContain('<Priority>4</Priority>');
  });

  it('runs Cloak with the tray flag only when asked to', () => {
    expect(xml).toContain('<Command>C:\\Program Files\\Cloak\\Cloak.exe</Command>');
    expect(xml).toContain('<Arguments>--start-in-tray</Arguments>');
    expect(signInTaskXml({ ...spec, args: [] })).not.toContain('<Arguments>');
  });

  it('escapes what it embeds', () => {
    expect(signInTaskXml({ ...spec, userId: 'A&B\\<x>' })).toContain(
      '<UserId>A&amp;B\\&lt;x&gt;</UserId>',
    );
  });
});

describe('registering and removing it', () => {
  const recorder = (result: Partial<RunResult> = {}) => {
    const calls: (readonly string[])[] = [];
    const run: Run = (command, args) => {
      calls.push([command, ...args]);
      return Promise.resolve({ code: 0, stdout: '', stderr: '', ...result });
    };
    const removed: string[] = [];
    const task = new SignInTask({
      name: TASK,
      run,
      writeTemp: () => 'C:\\Temp\\cloak-sign-in.xml',
      removeTemp: (p) => removed.push(p),
    });
    return { task, calls, removed };
  };

  it('creates from the definition file, replacing any older one, then cleans up', async () => {
    const { task, calls, removed } = recorder();
    await task.register(spec);
    expect(calls).toEqual([
      ['schtasks', '/create', '/tn', TASK, '/xml', 'C:\\Temp\\cloak-sign-in.xml', '/f'],
    ]);
    expect(removed).toEqual(['C:\\Temp\\cloak-sign-in.xml']);
  });

  it('reports a refusal in Windows’ own words, and still cleans up', async () => {
    const { task, removed } = recorder({ code: 1, stderr: 'ERROR: Access is denied.' });
    await expect(task.register(spec)).rejects.toThrow(/Access is denied/);
    expect(removed).toHaveLength(1);
  });

  it('treats removing a task that is not there as done', async () => {
    const { task } = recorder({
      code: 1,
      stderr: 'ERROR: The system cannot find the file specified.',
    });
    await expect(task.unregister()).resolves.toBeUndefined();
  });

  it('reports any other refusal to remove it', async () => {
    const { task } = recorder({ code: 1, stderr: 'ERROR: Access is denied.' });
    await expect(task.unregister()).rejects.toThrow(/Access is denied/);
  });

  it('asks Windows whether it is registered', async () => {
    expect(await recorder().task.registered()).toBe(true);
    expect(await recorder({ code: 1 }).task.registered()).toBe(false);
  });
});

describe('the settings file', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir !== null) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('round-trips, and reads a missing or broken file as the defaults', () => {
    dir = mkdtempSync(join(tmpdir(), 'cloak-ui-settings-'));
    const path = join(dir, 'nested', 'settings.json');
    const file = new SettingsFile(path);
    expect(file.load()).toEqual(DEFAULT_APP_SETTINGS);

    file.save({ ...DEFAULT_APP_SETTINGS, closeToTray: false });
    expect(file.load().closeToTray).toBe(false);
    const onDisk = JSON.parse(readFileSync(path, 'utf8')) as { closeToTray: unknown };
    expect(onDisk.closeToTray).toBe(false);

    writeFileSync(path, '{ not json');
    expect(file.load()).toEqual(DEFAULT_APP_SETTINGS);
  });
});
