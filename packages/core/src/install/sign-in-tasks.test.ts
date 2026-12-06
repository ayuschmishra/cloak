import { describe, expect, it } from 'vitest';
import { signInTaskName } from '@cloak/shared';
import { FakeCommandRunner } from '../enforce/ports.js';
import { removeSignInTasks, signInTaskNamesIn } from './sign-in-tasks.js';

/** What `schtasks /query /fo csv /nh` prints: one quoted row per task, any folder. */
const LISTING = [
  '"\\Cloak-Watchdog","N/A","Running"',
  `"\\${signInTaskName('PC\\ayush')}","N/A","Ready"`,
  `"\\${signInTaskName('PC\\guest')}","N/A","Running"`,
  '"\\Microsoft\\Windows\\Defrag\\ScheduledDefrag","N/A","Ready"',
  '"\\Vendor\\Cloak-Interface-PC_ayush","N/A","Ready"',
  '',
].join('\r\n');

describe('finding the sign-in tasks', () => {
  it('picks out every account’s task in the root folder, and nothing else', () => {
    expect(signInTaskNamesIn(LISTING)).toEqual([
      'Cloak-Interface-PC_ayush',
      'Cloak-Interface-PC_guest',
    ]);
  });

  it('finds none in a listing without any', () => {
    expect(signInTaskNamesIn('"\\Cloak-Watchdog","N/A","Running"\r\n')).toEqual([]);
    expect(signInTaskNamesIn('')).toEqual([]);
  });
});

describe('removing them at uninstall', () => {
  it('ends and deletes each one, and only those', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('/query', { stdout: LISTING });
    const removed = await removeSignInTasks(runner);
    expect(removed).toEqual(['Cloak-Interface-PC_ayush', 'Cloak-Interface-PC_guest']);
    expect(runner.commandLines()).toEqual([
      'schtasks /query /fo csv /nh',
      'schtasks /end /tn Cloak-Interface-PC_ayush',
      'schtasks /delete /tn Cloak-Interface-PC_ayush /f',
      'schtasks /end /tn Cloak-Interface-PC_guest',
      'schtasks /delete /tn Cloak-Interface-PC_guest /f',
    ]);
  });

  it('never touches the background task the service runs under', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('/query', { stdout: LISTING });
    await removeSignInTasks(runner);
    expect(runner.matching('Cloak-Watchdog')).toEqual([]);
  });

  it('gives up quietly when the tasks cannot be listed', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('/query', { code: 1, stderr: 'ERROR: Access is denied.' });
    expect(await removeSignInTasks(runner)).toEqual([]);
    expect(runner.matching('/delete')).toEqual([]);
  });

  it('never throws, so the uninstaller’s later steps still run', async () => {
    const broken = {
      run: () => Promise.reject(new Error('spawn schtasks ENOENT')),
    };
    await expect(removeSignInTasks(broken)).resolves.toEqual([]);
  });

  it('reports only the tasks it actually removed', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('/query', { stdout: LISTING });
    runner.failWhen.push('/delete /tn Cloak-Interface-PC_guest');
    expect(await removeSignInTasks(runner)).toEqual(['Cloak-Interface-PC_ayush']);
  });
});
