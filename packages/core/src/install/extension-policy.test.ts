import { describe, expect, it } from 'vitest';
import { FakeCommandRunner } from '../enforce/ports.js';
import { CLOAK_EXTENSION_IDS } from '../enforce/blocklist.js';
import { BRIDGE_PORT } from '../service/extension-bridge.js';
import {
  bridgeUrlFor,
  deleteExtensionPolicy,
  deleteExtensionPolicyArgs,
  extensionPolicyKeys,
  writeExtensionPolicy,
  writeExtensionPolicyArgs,
} from './extension-policy.js';

const ID = CLOAK_EXTENSION_IDS[0];

describe('extensionPolicyKeys', () => {
  it('covers both Chrome and Edge, keyed on the pinned extension id', () => {
    expect(extensionPolicyKeys()).toEqual([
      `HKLM\\SOFTWARE\\Policies\\Google\\Chrome\\3rdparty\\extensions\\${ID}\\policy`,
      `HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\3rdparty\\extensions\\${ID}\\policy`,
    ]);
  });
});

describe('bridgeUrlFor', () => {
  it('defaults to the real BRIDGE_PORT, not a placeholder', () => {
    expect(bridgeUrlFor()).toBe(`http://127.0.0.1:${String(BRIDGE_PORT)}/policy`);
  });

  it('honours an explicit port', () => {
    expect(bridgeUrlFor(47199)).toBe('http://127.0.0.1:47199/policy');
  });
});

describe('writeExtensionPolicyArgs', () => {
  it('writes bridgeToken and bridgeUrl for both browsers — four reg add calls', () => {
    const calls = writeExtensionPolicyArgs('deadbeef');
    expect(calls).toHaveLength(4);
    expect(calls[0]).toEqual([
      'add',
      `HKLM\\SOFTWARE\\Policies\\Google\\Chrome\\3rdparty\\extensions\\${ID}\\policy`,
      '/v',
      'bridgeToken',
      '/t',
      'REG_SZ',
      '/d',
      'deadbeef',
      '/f',
    ]);
    expect(calls[1]?.[3]).toBe('bridgeUrl');
    expect(calls[1]?.[7]).toBe(bridgeUrlFor());
  });
});

describe('deleteExtensionPolicyArgs', () => {
  it('deletes the whole policy key for both browsers', () => {
    expect(deleteExtensionPolicyArgs()).toEqual([
      [
        'delete',
        `HKLM\\SOFTWARE\\Policies\\Google\\Chrome\\3rdparty\\extensions\\${ID}\\policy`,
        '/f',
      ],
      [
        'delete',
        `HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\3rdparty\\extensions\\${ID}\\policy`,
        '/f',
      ],
    ]);
  });
});

describe('writeExtensionPolicy', () => {
  it('runs all four reg add calls', async () => {
    const runner = new FakeCommandRunner();
    await writeExtensionPolicy('deadbeef', runner);
    expect(runner.matching('reg add')).toHaveLength(4);
    expect(runner.matching('bridgeToken')).toHaveLength(2);
    expect(runner.matching('bridgeUrl')).toHaveLength(2);
  });

  it('fails closed if a reg add call fails', async () => {
    const runner = new FakeCommandRunner();
    runner.failWhen.push('bridgeToken');
    await expect(writeExtensionPolicy('deadbeef', runner)).rejects.toThrow();
  });
});

describe('deleteExtensionPolicy', () => {
  it('runs a delete for both browsers', async () => {
    const runner = new FakeCommandRunner();
    await deleteExtensionPolicy(runner);
    expect(runner.matching('reg delete')).toHaveLength(2);
  });

  it('tolerates a key that was never written — the extension was never loaded in that browser', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({
      code: 1,
      stdout: '',
      stderr: 'ERROR: The system was unable to find the specified registry key.',
    });
    await expect(deleteExtensionPolicy(runner)).resolves.toBeUndefined();
  });

  it('throws on a real failure that is not "unable to find"', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 1, stdout: '', stderr: 'Access is denied.' });
    await expect(deleteExtensionPolicy(runner)).rejects.toThrow();
  });
});
