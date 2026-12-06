import { describe, expect, it } from 'vitest';
import { FakeCommandRunner } from '../enforce/ports.js';
import { dpapiProtectScript, dpapiUnprotectScript, protect, unprotect } from './dpapi.js';

/**
 * Stands in for real DPAPI: base64 is not encryption, but it is a real,
 * reversible transform driven entirely by parsing the script text this
 * module actually generates — so a bug in how the hex/base64 payload is
 * embedded in the script shows up as a broken round trip here, the same as
 * it would against real `powershell.exe`.
 */
class FakeDpapiRunner extends FakeCommandRunner {
  override async run(command: string, args: readonly string[]) {
    const script = args[args.length - 1] ?? '';
    if (script.includes('::Protect(')) {
      const hex = /\$__hex = '([0-9a-f]*)'/i.exec(script)?.[1] ?? '';
      return { code: 0, stdout: Buffer.from(hex, 'hex').toString('base64'), stderr: '' };
    }
    if (script.includes('::Unprotect(')) {
      const base64 = /FromBase64String\('([^']*)'\)/.exec(script)?.[1] ?? '';
      return {
        code: 0,
        stdout: Buffer.from(base64, 'base64').toString('hex'),
        stderr: '',
      };
    }
    return super.run(command, args);
  }
}

describe('dpapiProtectScript / dpapiUnprotectScript', () => {
  it('loads System.Security before using ProtectedData', () => {
    const script = dpapiProtectScript('ab'.repeat(32));
    expect(script.indexOf('Add-Type -AssemblyName System.Security')).toBeLessThan(
      script.indexOf('ProtectedData'),
    );
  });

  it('uses LocalMachine scope, not CurrentUser', () => {
    expect(dpapiProtectScript('aa')).toContain('DataProtectionScope]::LocalMachine');
    expect(dpapiUnprotectScript('AA==')).toContain('DataProtectionScope]::LocalMachine');
  });

  it('converts hex to bytes with a PowerShell-5.1-compatible loop, not [Convert]::FromHexString', () => {
    const script = dpapiProtectScript('ab'.repeat(32));
    expect(script).not.toContain('FromHexString');
    expect(script).toContain('[Convert]::ToByte(');
  });

  it('converts bytes back to hex without [Convert]::ToHexString', () => {
    const script = dpapiUnprotectScript('AA==');
    expect(script).not.toContain('ToHexString');
    expect(script).toContain(".ToString('x2')");
  });

  it('single-quotes the payload safely even if it somehow contained a quote', () => {
    // Base64/hex never contain a quote in practice, but the escaping is cheap
    // insurance against a future caller that hands this something else.
    const script = dpapiUnprotectScript("a'b");
    expect(script).toContain("a''b");
  });
});

describe('protect / unprotect', () => {
  it('round-trips a secret through the fake PowerShell transform', async () => {
    const runner = new FakeDpapiRunner();
    const secret = Buffer.from('ab'.repeat(32), 'hex');
    const blob = await protect(secret, runner);
    expect(blob).not.toBe(secret.toString('hex'));
    const unwrapped = await unprotect(blob, runner);
    expect(unwrapped.equals(secret)).toBe(true);
  });

  it('throws when the PowerShell call itself fails', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 1, stdout: '', stderr: 'Access is denied' });
    await expect(protect(Buffer.from('aa'.repeat(32), 'hex'), runner)).rejects.toThrow();
    await expect(unprotect('AA==', runner)).rejects.toThrow();
  });

  it('throws rather than returning garbage when unprotect produces non-hex output', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 0, stdout: 'not hex output', stderr: '' });
    await expect(unprotect('AA==', runner)).rejects.toThrow();
  });

  it('throws rather than returning an empty blob when protect produces no output', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 0, stdout: '', stderr: '' });
    await expect(protect(Buffer.from('aa'.repeat(32), 'hex'), runner)).rejects.toThrow();
  });
});
