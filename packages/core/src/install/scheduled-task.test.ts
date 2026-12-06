import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeCommandRunner } from '../enforce/ports.js';
import {
  ScheduledTaskInstaller,
  createTaskArgs,
  deleteTaskArgs,
  endTaskArgs,
  parseTaskStatus,
  queryTaskArgs,
  runTaskArgs,
  taskDefinitionXml,
} from './scheduled-task.js';

const SPEC = {
  name: 'Cloak-Watchdog',
  description: 'Keeps Cloak running across reboots.',
  command: 'C:\\Program Files\\Cloak\\cloak-watchdog.exe',
  args: ['--core=C:\\Program Files\\Cloak\\cloak-core.exe'],
};

describe('taskDefinitionXml', () => {
  it('runs at boot, as SYSTEM, elevated', () => {
    const xml = taskDefinitionXml(SPEC);
    expect(xml).toContain('<BootTrigger>');
    expect(xml).toContain('<UserId>SYSTEM</UserId>');
    expect(xml).toContain('<RunLevel>HighestAvailable</RunLevel>');
  });

  it('pins no execution time limit, not Task Scheduler\u2019s 72-hour default', () => {
    expect(taskDefinitionXml(SPEC)).toContain(
      '<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    );
  });

  it('restarts on failure, defaulting to 1 minute and 3 attempts', () => {
    const xml = taskDefinitionXml(SPEC);
    expect(xml).toContain('<Interval>PT1M</Interval>');
    expect(xml).toContain('<Count>3</Count>');
  });

  it('honours a custom restart interval and count', () => {
    const xml = taskDefinitionXml({
      ...SPEC,
      restartIntervalMinutes: 5,
      restartCount: 10,
    });
    expect(xml).toContain('<Interval>PT5M</Interval>');
    expect(xml).toContain('<Count>10</Count>');
  });

  it('includes the command, and the argument quoted since it contains a space', () => {
    const xml = taskDefinitionXml(SPEC);
    expect(xml).toContain(
      '<Command>C:\\Program Files\\Cloak\\cloak-watchdog.exe</Command>',
    );
    // XML-escaped: the literal text is `"--core=...cloak-core.exe"`.
    expect(xml).toContain(
      '<Arguments>&quot;--core=C:\\Program Files\\Cloak\\cloak-core.exe&quot;</Arguments>',
    );
  });

  it('omits the Arguments element entirely when there are none', () => {
    const xml = taskDefinitionXml({ ...SPEC, args: undefined });
    expect(xml).not.toContain('<Arguments>');
  });

  it('does not quote an argument with no space in it', () => {
    const xml = taskDefinitionXml({
      ...SPEC,
      args: ['--core=C:\\Cloak\\cloak-core.exe'],
    });
    expect(xml).toContain('<Arguments>--core=C:\\Cloak\\cloak-core.exe</Arguments>');
  });

  it('XML-escapes a description containing special characters', () => {
    const xml = taskDefinitionXml({ ...SPEC, description: 'Cloak <core> & "watchdog"' });
    expect(xml).toContain('Cloak &lt;core&gt; &amp; &quot;watchdog&quot;');
    expect(xml).not.toContain('<core>');
  });

  it('declares itself as UTF-16, matching what schtasks /xml expects', () => {
    expect(taskDefinitionXml(SPEC)).toMatch(/^<\?xml version="1.0" encoding="UTF-16"\?>/);
  });
});

describe('argv builders', () => {
  it('create includes the xml path and forces overwrite', () => {
    expect(createTaskArgs('Cloak-Watchdog', 'C:\\temp\\t.xml')).toEqual([
      '/create',
      '/tn',
      'Cloak-Watchdog',
      '/xml',
      'C:\\temp\\t.xml',
      '/f',
    ]);
  });

  it('run/end/delete/query all target the task by name', () => {
    expect(runTaskArgs('X')).toEqual(['/run', '/tn', 'X']);
    expect(endTaskArgs('X')).toEqual(['/end', '/tn', 'X']);
    expect(deleteTaskArgs('X')).toEqual(['/delete', '/tn', 'X', '/f']);
    expect(queryTaskArgs('X')).toEqual(['/query', '/tn', 'X', '/fo', 'list']);
  });
});

describe('parseTaskStatus', () => {
  it('recognises Running', () => {
    expect(parseTaskStatus('TaskName: Cloak-Watchdog\r\nStatus:     Running\r\n')).toBe(
      'running',
    );
  });

  it('recognises Ready, case-insensitively', () => {
    expect(parseTaskStatus('Status:     ready\r\n')).toBe('ready');
  });

  it('is unknown for anything else, rather than guessing', () => {
    expect(parseTaskStatus('Status:     Disabled\r\n')).toBe('unknown');
    expect(parseTaskStatus('no status line at all')).toBe('unknown');
  });
});

describe('ScheduledTaskInstaller.install', () => {
  it('writes a well-formed UTF-16 XML file, then creates and runs the task', async () => {
    let capturedXmlPath: string | undefined;
    let capturedXmlContents: string | undefined;
    class CapturingRunner extends FakeCommandRunner {
      override async run(command: string, args: readonly string[]) {
        if (args[0] === '/create') {
          capturedXmlPath = args[4];
          capturedXmlContents = readFileSync(args[4] ?? '', 'utf16le');
        }
        return super.run(command, args);
      }
    }
    const runner = new CapturingRunner();
    await new ScheduledTaskInstaller(runner).install(SPEC);

    // schtasks rejects UTF-16 without a byte-order mark as "malformed".
    expect(capturedXmlContents?.charCodeAt(0)).toBe(0xfeff);
    expect(capturedXmlContents).toContain('<BootTrigger>');
    expect(capturedXmlContents).toContain(SPEC.command);
    expect(runner.matching('schtasks /create')).toHaveLength(1);
    expect(runner.matching('schtasks /run /tn Cloak-Watchdog')).toHaveLength(1);
    // The temp file is cleaned up once schtasks has read it.
    expect(capturedXmlPath === undefined ? true : !existsSync(capturedXmlPath)).toBe(
      true,
    );
  });

  it('creates before running \u2014 never starts a task that failed to register', async () => {
    const runner = new FakeCommandRunner();
    runner.failWhen.push('/create');
    await expect(new ScheduledTaskInstaller(runner).install(SPEC)).rejects.toThrow();
    expect(runner.matching('/run')).toHaveLength(0);
  });

  it('fails closed when the task registers but will not start', async () => {
    const runner = new FakeCommandRunner();
    runner.failWhen.push('/run');
    await expect(new ScheduledTaskInstaller(runner).install(SPEC)).rejects.toThrow();
  });
});

describe('ScheduledTaskInstaller.uninstall', () => {
  it('ends the running instance, then deletes the task', async () => {
    const runner = new FakeCommandRunner();
    await new ScheduledTaskInstaller(runner).uninstall('Cloak-Watchdog');
    expect(runner.matching('schtasks /end /tn Cloak-Watchdog')).toHaveLength(1);
    expect(runner.matching('schtasks /delete /tn Cloak-Watchdog /f')).toHaveLength(1);
  });

  it('does not treat "nothing was running" as a reason to skip deleting', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('/end', {
      code: 1,
      stdout: '',
      stderr: 'ERROR: The task is not currently running.',
    });
    await new ScheduledTaskInstaller(runner).uninstall('Cloak-Watchdog');
    expect(runner.matching('/delete')).toHaveLength(1);
  });

  it('is idempotent \u2014 a task that no longer exists is not an error', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({
      code: 1,
      stdout: '',
      stderr: 'ERROR: The system cannot find the file specified.',
    });
    await expect(
      new ScheduledTaskInstaller(runner).uninstall('Cloak-Watchdog'),
    ).resolves.toBeUndefined();
  });

  it('throws on a real failure that is not "cannot find"', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('/delete', { code: 1, stdout: '', stderr: 'Access is denied.' });
    await expect(
      new ScheduledTaskInstaller(runner).uninstall('Cloak-Watchdog'),
    ).rejects.toThrow();
  });
});
