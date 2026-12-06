import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { coreEntryPoint } from './service.js';

/**
 * Finding the service on disk.
 *
 * Everything else about `ServiceLink` needs a real socket and a real process,
 * and `scripts/check-transport.mjs` exercises it that way against a real core.
 * What is worth testing without one is the path search, because it is the piece
 * whose failure looks exactly like "the service is not installed" while the file
 * sits two directories away.
 *
 * Every path here is built with `join` rather than written out, on both sides of
 * the comparison. The first version of this file spelled them with forward
 * slashes and passed on Linux and failed on Windows, which is the same mistake
 * the phase 7a journal assertion made: a separator is not part of what is being
 * tested, so it must not be part of what is asserted.
 */
describe('finding the built core', () => {
  const present = (...paths: string[]) => {
    const set = new Set(paths);
    return (p: string) => set.has(p);
  };

  const repo = join('/', 'repo');
  const built = join(repo, 'packages', 'core', 'dist', 'service', 'main.js');

  it('finds it from a development build output directory', () => {
    // electron-vite puts the main bundle in packages/ui/out/main.
    const from = join(repo, 'packages', 'ui', 'out', 'main');
    expect(coreEntryPoint(false, from, present(built))).toBe(built);
  });

  it('finds it from the repository root', () => {
    expect(coreEntryPoint(false, repo, present(built))).toBe(built);
  });

  it('finds it from a deeply nested start, within the search limit', () => {
    const deep = join(repo, 'a', 'b', 'c', 'd');
    expect(coreEntryPoint(false, deep, present(built))).toBe(built);
  });

  it('does not walk up for ever', () => {
    const tooDeep = join('/', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k');
    expect(coreEntryPoint(false, tooDeep, present(built))).toBeUndefined();
  });

  it('returns undefined rather than a path that is not there', () => {
    // The caller says "there is no built core" in words. A path that does not
    // exist would be reported as a failure to start something that was never
    // there, which sends the reader looking in the wrong place.
    const from = join(repo, 'packages', 'ui', 'out', 'main');
    expect(coreEntryPoint(false, from, present())).toBeUndefined();
  });
});

describe('finding it in a packaged application', () => {
  const original = (process as { resourcesPath?: string }).resourcesPath;
  afterEach(() => {
    if (original === undefined)
      delete (process as { resourcesPath?: string }).resourcesPath;
    else (process as { resourcesPath?: string }).resourcesPath = original;
  });

  const withResources = (path: string): void => {
    (process as { resourcesPath?: string }).resourcesPath = path;
  };

  it('looks beside the packaged resources first', () => {
    const res = join('/', 'app', 'resources');
    withResources(res);
    const packaged = join(res, 'core', 'service', 'main.js');
    const repoCopy = join('/', 'repo', 'packages', 'core', 'dist', 'service', 'main.js');
    // Both present: the packaged one wins, because a packaged build finding a
    // developer's checkout would run whatever happened to be built there.
    const exists = (p: string) => p === packaged || p === repoCopy;
    expect(coreEntryPoint(true, join('/', 'repo'), exists)).toBe(packaged);
  });

  it('does not crash outside Electron, where resourcesPath does not exist', () => {
    delete (process as { resourcesPath?: string }).resourcesPath;
    const built = join('/', 'repo', 'packages', 'core', 'dist', 'service', 'main.js');
    // `check-transport.mjs` runs this module as plain Node so it can exercise the
    // link against a real service without a display. Reading `resourcesPath`
    // unguarded threw there.
    expect(() =>
      coreEntryPoint(true, join('/', 'repo'), (p) => p === built),
    ).not.toThrow();
    expect(coreEntryPoint(true, join('/', 'repo'), (p) => p === built)).toBe(built);
  });
});
