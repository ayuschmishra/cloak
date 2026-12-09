import { describe, expect, it } from 'vitest';
import {
  HardeningEnforcer,
  readPrivilegeLine,
  rewritePrivilegeLine,
  parseCommandLines,
} from './hardening.js';
import { EnforcementJournal } from './journal.js';
import { FakeCommandRunner, FakeFileStore, type FileStore } from './ports.js';
import { planFor, type EnforcementPlan } from '../service/enforcer.js';
import { DEEP_WORK_POLICY } from '../policy/defaults.js';
import type { Policy } from '@cloak/shared';

/*
 * Exit tests 1-9 of parity plan phase 9 live here and in
 * `tests/phase9/hardening.test.ts` (the acceptance-level restatement); this
 * file carries the detail — the exact command lines, the "did not exist"
 * restore case, and the privilege .inf editing that has nowhere else to live.
 */

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const ACCOUNT = 'DESKTOP\\asus';

function resolveOk(runner: FakeCommandRunner): void {
  runner.reply('explorer.exe', { code: 0, stdout: `${SID}\t${ACCOUNT}` });
}

// STRICT switches on all five hard blocks (light does not; see lockdown.ts),
// so it is the default fixture throughout — MAXIMUM would do just as well,
// since STRICT's capabilities are a subset MAXIMUM always includes.
function policy(): Policy {
  return { ...DEEP_WORK_POLICY, lockdown: 'strict' };
}

/**
 * A plan with only the named hard-block capabilities on, the other four off —
 * `planFor` cannot express this on its own, since every `LockdownLevel`
 * switches all five together. Used wherever a test cares about one block in
 * isolation and would otherwise have to pick apart command lines shared with
 * another (Task Manager and SettingsPageVisibility both write the registry).
 */
function only(capabilities: Partial<EnforcementPlan['capabilities']>): EnforcementPlan {
  const base = planFor(policy(), 's1');
  return {
    ...base,
    capabilities: {
      ...base.capabilities,
      blockTaskManager: false,
      blockTimeSettings: false,
      blockAccountSettings: false,
      ...capabilities,
    },
  };
}

/** Command lines that are an actual `reg add`/`reg delete`, not merely a `reg query` mentioning the same value name. */
const regWrites = (runner: FakeCommandRunner): string[] =>
  runner
    .commandLines()
    .filter((l) => l.startsWith('reg add') || l.startsWith('reg delete'));

/**
 * Wraps a `FakeFileStore`, recording every write before it happens.
 *
 * `HardeningEnforcer` deletes its `secedit` scratch files the moment it is
 * done with them — correct product behaviour, and exactly what "cleans up its
 * scratch files" below asserts — which means a test cannot read
 * `secedit-import.inf` back *after* `apply()` returns to see what was
 * imported. This is how those tests see it instead: intercepted on the way
 * in, not read back from a file that is already gone by the time they look.
 */
function trackedFiles(files: FakeFileStore): {
  readonly store: FileStore;
  readonly writes: readonly { readonly path: string; readonly contents: string }[];
} {
  const writes: { path: string; contents: string }[] = [];
  return {
    writes,
    store: {
      read: (p) => files.read(p),
      write: (p, c) => {
        writes.push({ path: p, contents: c });
        files.write(p, c);
      },
      exists: (p) => files.exists(p),
      delete: (p) => files.delete(p),
    },
  };
}

function stack(): {
  runner: FakeCommandRunner;
  files: FakeFileStore;
  writes: readonly { readonly path: string; readonly contents: string }[];
  journal: EnforcementJournal;
  hardening: HardeningEnforcer;
} {
  const runner = new FakeCommandRunner();
  const files = new FakeFileStore();
  const tracked = trackedFiles(files);
  const journal = new EnforcementJournal(files, 'journal.log', () => 1_700_000_000_000);
  const hardening = new HardeningEnforcer({
    runner,
    files: tracked.store,
    journal,
    tempDir: 'C:\\tmp',
  });
  return { runner, files, writes: tracked.writes, journal, hardening };
}

describe('resolving the interactive user', () => {
  it('does nothing when nobody is logged in — no runner calls beyond resolution', async () => {
    const { runner, hardening } = stack();
    // Default FakeCommandRunner response is empty stdout, code 0 — which
    // `resolveInteractiveUser` correctly reads as "could not resolve".
    await hardening.apply(planFor(policy(), 's1'));
    expect(runner.matching('reg')).toHaveLength(0);
    expect(runner.matching('secedit')).toHaveLength(0);
  });

  it('makes no registry or secedit calls when every hard-block capability is off', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    const light = { ...DEEP_WORK_POLICY, lockdown: 'light' as const };
    await hardening.apply(planFor(light, 's1'));
    expect(runner.calls).toHaveLength(0); // not even a resolution attempt
  });
});

describe('the Task Manager block', () => {
  it('writes DisableTaskMgr under HKU\\<sid>, never a literal HKCU', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    await hardening.apply(only({ blockTaskManager: true }));

    const writes = regWrites(runner);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toBe(
      `reg add HKU\\${SID}\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\System ` +
        '/v DisableTaskMgr /t REG_DWORD /d 1 /f',
    );
    // Exit test 2: no adapter emits the literal string HKCU anywhere.
    for (const line of runner.commandLines()) expect(line).not.toMatch(/\bHKCU\b/);
  });

  it('restores an absent value by deleting it, not by writing 0', async () => {
    const { runner, hardening, journal } = stack();
    resolveOk(runner);
    runner.reply('reg query', { code: 1, stdout: '', stderr: 'value not found' });
    await hardening.apply(only({ blockTaskManager: true }));
    expect(journal.outstanding()).toHaveLength(1);

    runner.clear();
    await hardening.restore();
    const deletes = regWrites(runner).filter((l) => l.startsWith('reg delete'));
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('DisableTaskMgr');
    expect(journal.outstanding()).toHaveLength(0);
  });

  it('restores a value that existed to exactly what it was', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    runner.reply(
      'reg query',
      // A prior admin-set value of 0 — present, not absent.
      { code: 0, stdout: '    DisableTaskMgr    REG_DWORD    0x0' },
    );
    await hardening.apply(only({ blockTaskManager: true }));

    runner.clear();
    await hardening.restore();
    const taskMgrWrite = regWrites(runner).find((l) => l.includes('DisableTaskMgr'));
    expect(taskMgrWrite).toContain('/d 0x0');
  });

  it('still unblocks Task Manager when the session re-applied mid-way', async () => {
    // The 1-minute session that left Task Manager blocked: a health-tick
    // re-apply read DisableTaskMgr = 1 (Cloak's own write) as the "before"
    // value, and the restore faithfully put the block back.
    const { runner, hardening, journal } = stack();
    resolveOk(runner);
    runner.reply('reg query', { code: 1, stdout: '', stderr: 'value not found' });
    await hardening.apply(only({ blockTaskManager: true }));

    runner.reply('reg query', {
      code: 0,
      stdout: '    DisableTaskMgr    REG_DWORD    0x1\r\n',
    });
    await hardening.apply(only({ blockTaskManager: true }));
    expect(journal.outstanding()).toHaveLength(1);

    runner.clear();
    await hardening.restore();
    const writes = regWrites(runner);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^reg delete .* \/v DisableTaskMgr \/f$/);
  });

  it('re-asserts on the next verify after the value is deleted by hand — exit test 7', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    const plan = only({ blockTaskManager: true });
    await hardening.apply(plan);

    // Simulate the user deleting it: subsequent `reg query` now fails.
    runner.reply('reg query', { code: 1, stdout: '' });
    const health = await hardening.verify(plan);
    expect(health.healthy).toBe(false);
    expect(health.detail).toContain('Task Manager');
  });
});

describe('SettingsPageVisibility', () => {
  it('hides the union of both settings pages when both blocks are on', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    await hardening.apply(only({ blockTimeSettings: true, blockAccountSettings: true }));

    const write = regWrites(runner).find((l) => l.includes('SettingsPageVisibility'));
    expect(write).toContain(
      'hide:dateandtime;yourinfo;emailandaccounts;signinoptions;workplace;otherusers',
    );
  });

  it('hides only the time page when the account block alone is off', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    await hardening.apply(only({ blockTimeSettings: true }));

    const write = regWrites(runner).find((l) => l.includes('SettingsPageVisibility'));
    expect(write).toContain('hide:dateandtime');
    expect(write).not.toContain('yourinfo');
  });

  it('bluetooth and every other page are never named — only what phase 9 blocks', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    await hardening.apply(only({ blockTimeSettings: true, blockAccountSettings: true }));
    const write = regWrites(runner).find((l) => l.includes('SettingsPageVisibility'));
    expect(write).not.toContain('bluetooth');
    expect(write).not.toContain('network');
  });

  it('verify reports which named page came back', async () => {
    const { runner, hardening } = stack();
    resolveOk(runner);
    const plan = only({ blockTimeSettings: true, blockAccountSettings: true });
    await hardening.apply(plan);

    runner.reply('reg query', {
      code: 0,
      stdout: '    SettingsPageVisibility    REG_SZ    hide:yourinfo',
    });
    const health = await hardening.verify(plan);
    expect(health.healthy).toBe(false);
    expect(health.detail).toContain('dateandtime');
  });
});

describe('the SeSystemtimePrivilege block', () => {
  const inf = (members: string) =>
    `[Unicode]\nUnicode=yes\n[Version]\nsignature="$CHICAGO$"\nRevision=1\n` +
    `[Privilege Rights]\nSeSystemtimePrivilege = ${members}\n`;

  it('removes the resolved SID when it is directly listed', async () => {
    const { runner, files, writes, hardening } = stack();
    resolveOk(runner);
    files.write('C:\\tmp\\secedit-export.inf', inf(`*${SID},*S-1-5-32-544`));

    await hardening.apply(only({ blockTimeSettings: true }));

    const imported = writes.find((w) => w.path === 'C:\\tmp\\secedit-import.inf');
    expect(imported).toBeDefined();
    expect(readPrivilegeLine(imported?.contents ?? '', 'SeSystemtimePrivilege')).toEqual([
      '*S-1-5-32-544',
    ]);
    expect(runner.matching('secedit /configure')).toHaveLength(1);
  });

  it('does nothing when the SID is only present via group membership — the admin-account case', async () => {
    const { runner, files, hardening } = stack();
    resolveOk(runner);
    // Administrators group only — the resolved user's own SID is not listed,
    // which is the common shape on a single-user admin machine.
    files.write('C:\\tmp\\secedit-export.inf', inf('*S-1-5-32-544'));

    await hardening.apply(only({ blockTimeSettings: true }));

    // No second export/import round-trip for a removal that would remove
    // nothing: apply() checks `hadIt` before ever calling `#importUserRights`.
    expect(runner.matching('secedit /configure')).toHaveLength(0);
  });

  it('cleans up its scratch files whether or not there was anything to change', async () => {
    const { runner, files, hardening } = stack();
    resolveOk(runner);
    files.write('C:\\tmp\\secedit-export.inf', inf('*S-1-5-32-544'));
    await hardening.apply(only({ blockTimeSettings: true }));
    expect(files.exists('C:\\tmp\\secedit-export.inf')).toBe(false);
  });

  it('restore re-adds the SID only when apply actually removed it', async () => {
    const { runner, files, writes, hardening, journal } = stack();
    resolveOk(runner);
    files.write('C:\\tmp\\secedit-export.inf', inf(`*${SID},*S-1-5-32-544`));
    await hardening.apply(only({ blockTimeSettings: true }));
    expect(journal.outstanding()).toHaveLength(1);

    runner.clear();
    files.write('C:\\tmp\\secedit-export.inf', inf('*S-1-5-32-544'));
    await hardening.restore();

    const imported = writes.findLast((w) => w.path === 'C:\\tmp\\secedit-import.inf');
    expect(imported).toBeDefined();
    expect(
      [...readPrivilegeLine(imported?.contents ?? '', 'SeSystemtimePrivilege')].sort(),
    ).toEqual([`*${SID}`, '*S-1-5-32-544'].sort());
  });
});

describe('parseCommandLines', () => {
  it('splits PID, name and the rest of the line as the command line', () => {
    expect(
      parseCommandLines(
        '1234\tcontrol.exe\tcontrol.exe timedate.cpl\r\n' +
          '5678\tmmc.exe\t"C:\\Windows\\System32\\mmc.exe" lusrmgr.msc\r\n',
      ),
    ).toEqual([
      { pid: 1234, name: 'control.exe', commandLine: 'control.exe timedate.cpl' },
      {
        pid: 5678,
        name: 'mmc.exe',
        commandLine: '"C:\\Windows\\System32\\mmc.exe" lusrmgr.msc',
      },
    ]);
  });

  it('ignores malformed lines rather than throwing', () => {
    expect(parseCommandLines('garbage\n\n1234\t\t')).toEqual([]);
  });
});

describe('rewritePrivilegeLine', () => {
  it('adds a line under the section header when the privilege had none', () => {
    const bare = '[Privilege Rights]\n';
    const out = rewritePrivilegeLine(bare, 'SeSystemtimePrivilege', () => ['*S-1-2-3']);
    expect(readPrivilegeLine(out, 'SeSystemtimePrivilege')).toEqual(['*S-1-2-3']);
  });
});

describe('the scoped sweep — control.exe and mmc.exe by command line', () => {
  it('closes control.exe only when it is actually timedate.cpl', async () => {
    const { runner, hardening } = stack();
    runner.reply('Win32_Process', {
      code: 0,
      stdout: '111\tcontrol.exe\tcontrol.exe timedate.cpl',
    });
    await hardening.apply(planFor(policy(), 's1'));
    const acted = await hardening.sweep(0);
    expect(acted).toEqual([{ name: 'control.exe', pid: 111 }]);
  });

  it('leaves control.exe alone for an unrelated applet — the printer queue, for instance', async () => {
    const { runner, hardening } = stack();
    runner.reply('Win32_Process', {
      code: 0,
      stdout: '111\tcontrol.exe\tcontrol.exe printers',
    });
    await hardening.apply(planFor(policy(), 's1'));
    expect(await hardening.sweep(0)).toEqual([]);
  });

  it('closes mmc.exe for lusrmgr.msc under blockAccountSettings', async () => {
    const { runner, hardening } = stack();
    runner.reply('Win32_Process', {
      code: 0,
      stdout: '222\tmmc.exe\tmmc.exe C:\\Windows\\System32\\lusrmgr.msc',
    });
    await hardening.apply(planFor(policy(), 's1'));
    expect(await hardening.sweep(0)).toEqual([{ name: 'mmc.exe', pid: 222 }]);
  });

  it('leaves mmc.exe alone for an unrelated snap-in', async () => {
    const { runner, hardening } = stack();
    runner.reply('Win32_Process', {
      code: 0,
      stdout: '222\tmmc.exe\tmmc.exe devmgmt.msc',
    });
    await hardening.apply(planFor(policy(), 's1'));
    expect(await hardening.sweep(0)).toEqual([]);
  });

  it('sweeps nothing once restore has run', async () => {
    const { runner, hardening } = stack();
    runner.reply('Win32_Process', {
      code: 0,
      stdout: '111\tcontrol.exe\tcontrol.exe timedate.cpl',
    });
    await hardening.apply(planFor(policy(), 's1'));
    await hardening.restore();
    expect(await hardening.sweep(0)).toEqual([]);
  });
});
