import { mkdtempSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeFileStore, RealFileStore } from './ports.js';

/**
 * `FileStore.delete` (parity plan phase 8).
 *
 * The port grew a fourth method because the two callers that need it both clean
 * up: the master reset tears down `reset.json`, and phase 9's `secedit` route
 * leaves an `.inf` and an `.sdb` behind. Writing an empty string instead would
 * leave an artifact for phase 14's byte-identical comparison to find.
 */

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cloak-ports-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('RealFileStore.delete', () => {
  it('removes a file that is there', () => {
    const store = new RealFileStore();
    const path = join(tempDir(), 'reset.json');
    store.write(path, '{}');
    expect(store.exists(path)).toBe(true);

    store.delete(path);

    expect(store.exists(path)).toBe(false);
    expect(existsSync(path)).toBe(false);
  });

  it('says nothing about a path that is not there', () => {
    const store = new RealFileStore();
    expect(() => store.delete(join(tempDir(), 'never-existed.json'))).not.toThrow();
  });

  it('leaves the directory and its other files alone', () => {
    const store = new RealFileStore();
    const dir = tempDir();
    const keep = join(dir, 'keep.json');
    writeFileSync(keep, 'kept', 'utf8');

    store.delete(join(dir, 'gone.json'));

    expect(existsSync(dir)).toBe(true);
    expect(store.read(keep)).toBe('kept');
  });

  it('is idempotent, so a retried teardown is not an error', () => {
    const store = new RealFileStore();
    const path = join(tempDir(), 'twice.json');
    store.write(path, 'x');
    store.delete(path);
    expect(() => store.delete(path)).not.toThrow();
  });
});

describe('FakeFileStore.delete', () => {
  it('removes a file that is there', () => {
    const store = new FakeFileStore({ 'C:\\ProgramData\\Cloak\\reset.json': '{}' });
    store.delete('C:\\ProgramData\\Cloak\\reset.json');
    expect(store.exists('C:\\ProgramData\\Cloak\\reset.json')).toBe(false);
    expect(store.read('C:\\ProgramData\\Cloak\\reset.json')).toBeNull();
  });

  it('says nothing about a path that is not there', () => {
    expect(() => new FakeFileStore().delete('C:\\nowhere')).not.toThrow();
  });

  it('refuses a read-only path, the way a write to one is refused', () => {
    // Tests use `readOnly` to prove the hosts file was not touched. A delete
    // that slipped past it would defeat exactly the assertion it exists for.
    const store = new FakeFileStore({ 'C:\\hosts': '# hosts' });
    store.readOnly.add('C:\\hosts');
    expect(() => store.delete('C:\\hosts')).toThrow(/read-only/);
    expect(store.exists('C:\\hosts')).toBe(true);
  });

  it('leaves its other files alone', () => {
    const store = new FakeFileStore({ a: '1', b: '2' });
    store.delete('a');
    expect(store.read('b')).toBe('2');
    expect([...store.files.keys()]).toEqual(['b']);
  });
});
