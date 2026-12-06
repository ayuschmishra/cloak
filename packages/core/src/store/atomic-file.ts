import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Crash-safe file writing.
 *
 * If the machine loses power midway through persisting session state, the file on
 * disk must be either the old state or the new one — never half of each. A truncated
 * state file would fail its seal, and a session would drop into `failed` for no
 * reason other than bad luck with timing.
 *
 * The sequence is the standard one: write a temp file in the same directory, fsync
 * it so the bytes are really on the platter, then rename over the target. Rename
 * within a directory is atomic on both NTFS and ext4.
 */

export interface FileWriteHooks {
  /** Test seam: throw here to simulate a crash at a specific point. */
  readonly beforeSync?: (() => void) | undefined;
  readonly beforeRename?: (() => void) | undefined;
  readonly afterRename?: (() => void) | undefined;
}

export function writeFileAtomic(
  path: string,
  contents: string,
  hooks: FileWriteHooks = {},
): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });

  // Random rather than time-based: two writes in the same millisecond would
  // otherwise collide, and the wall clock is not a source Cloak reads anyway.
  const tmp = join(dir, `.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);

  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, contents, 0, 'utf8');
    hooks.beforeSync?.();
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }

  try {
    hooks.beforeRename?.();
    renameSync(tmp, path);
    hooks.afterRename?.();
  } catch (err) {
    // Leave the original intact and clean up after ourselves.
    try {
      if (existsSync(tmp)) unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    throw err;
  }
}

export function readFileIfExists(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
