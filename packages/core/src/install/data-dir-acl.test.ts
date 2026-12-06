import { describe, expect, it } from 'vitest';
import { FakeCommandRunner } from '../enforce/ports.js';
import { restrictDataDir, restrictDataDirArgs } from './data-dir-acl.js';

describe('restrictDataDirArgs', () => {
  it('breaks inheritance and grants Administrators and SYSTEM full control', () => {
    expect(restrictDataDirArgs('C:\\ProgramData\\Cloak')).toEqual([
      'C:\\ProgramData\\Cloak',
      '/inheritance:r',
      '/grant:r',
      'Administrators:(OI)(CI)F',
      'SYSTEM:(OI)(CI)F',
    ]);
  });

  it('grants apply to subdirectories and files created later (OI)(CI)', () => {
    const args = restrictDataDirArgs('C:\\ProgramData\\Cloak');
    expect(args.some((a) => a.includes('(OI)(CI)F'))).toBe(true);
  });
});

describe('restrictDataDir', () => {
  it('runs icacls with the expected arguments', async () => {
    const runner = new FakeCommandRunner();
    await restrictDataDir('C:\\ProgramData\\Cloak', runner);
    expect(runner.matching('icacls C:\\ProgramData\\Cloak /inheritance:r')).toHaveLength(
      1,
    );
  });

  it('fails closed when icacls refuses', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 5, stdout: '', stderr: 'Access is denied.' });
    await expect(restrictDataDir('C:\\ProgramData\\Cloak', runner)).rejects.toThrow();
  });
});
