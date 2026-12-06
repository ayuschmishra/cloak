import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeFileStore, RealFileStore } from '@cloak/core';

/**
 * PHASE 8 — exit test 15.
 *
 * > `FileStore.delete` removes `reset.json` with no residue, and is safe to call
 * > on a path that is not there.
 *
 * Two callers need it and neither can do without it. The master reset tears down
 * `reset.json` when a countdown is cancelled or completed, and phase 9's
 * `secedit` route leaves an `.inf` and an `.sdb` in a temp directory. The
 * alternative — writing an empty string — leaves a file behind, and phase 14
 * compares the machine byte for byte against how it was found.
 *
 * "No residue" is the load-bearing half of this test, and it is why the real
 * store is exercised against a real temp directory rather than only the fake.
 */

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cloak-phase8-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe('phase 8 exit test 15: FileStore.delete removes reset.json with no residue', () => {
  it('leaves nothing on disk where the file was', () => {
    const store = new RealFileStore();
    const dir = tempDir();
    const reset = join(dir, 'reset.json');
    store.write(reset, JSON.stringify({ payload: { startedWall: 1 }, seal: 'abc' }));

    store.delete(reset);

    expect(store.exists(reset)).toBe(false);
    expect(existsSync(reset)).toBe(false);
  });

  it('leaves the containing directory intact, with its other files', () => {
    // `reset.json` lives beside nothing today, but phase 9 deletes temp files
    // out of directories that hold others. Deleting a sibling is not licence to
    // take the directory with it.
    const store = new RealFileStore();
    const dir = tempDir();
    const sibling = join(dir, 'state.json');
    writeFileSync(sibling, '{"keep":true}', 'utf8');
    store.write(join(dir, 'reset.json'), '{}');

    store.delete(join(dir, 'reset.json'));

    expect(existsSync(dir)).toBe(true);
    expect(store.read(sibling)).toBe('{"keep":true}');
  });

  it('is safe to call on a path that is not there', () => {
    // The teardown path runs on cancel, on completion, and at startup after a
    // crash. It cannot know whether the file exists, and must not fail closed
    // over a file that is already gone — this is the exit, and the exit fails
    // open.
    const store = new RealFileStore();
    expect(() => store.delete(join(tempDir(), 'reset.json'))).not.toThrow();
  });

  it('is safe to call twice, so a retried teardown is not a failure', () => {
    const store = new RealFileStore();
    const reset = join(tempDir(), 'reset.json');
    store.write(reset, '{}');

    store.delete(reset);

    expect(() => store.delete(reset)).not.toThrow();
    expect(existsSync(reset)).toBe(false);
  });

  it('is safe to call on a path whose directory does not exist', () => {
    const store = new RealFileStore();
    const path = join(tempDir(), 'no', 'such', 'dir', 'reset.json');
    expect(() => store.delete(path)).not.toThrow();
  });
});

describe('phase 8 exit test 15: the fake behaves the same way', () => {
  /*
   * Every other test in this phase drives the fake, so a fake that disagreed
   * with the real store would let the whole phase pass over behaviour the
   * product does not have.
   */
  it('removes the file and reports it gone', () => {
    const store = new FakeFileStore({ 'C:\\ProgramData\\Cloak\\reset.json': '{}' });

    store.delete('C:\\ProgramData\\Cloak\\reset.json');

    expect(store.exists('C:\\ProgramData\\Cloak\\reset.json')).toBe(false);
    expect(store.read('C:\\ProgramData\\Cloak\\reset.json')).toBeNull();
  });

  it('is safe to call on a path that is not there', () => {
    expect(() =>
      new FakeFileStore().delete('C:\\ProgramData\\Cloak\\reset.json'),
    ).not.toThrow();
  });

  it('still refuses a path a test has marked read-only', () => {
    // Tests prove the hosts file was untouched by marking it read-only. A
    // delete that ignored the mark would quietly defeat that assertion.
    const store = new FakeFileStore({
      'C:\\Windows\\System32\\drivers\\etc\\hosts': '#',
    });
    store.readOnly.add('C:\\Windows\\System32\\drivers\\etc\\hosts');

    expect(() => store.delete('C:\\Windows\\System32\\drivers\\etc\\hosts')).toThrow();
    expect(store.exists('C:\\Windows\\System32\\drivers\\etc\\hosts')).toBe(true);
  });
});
