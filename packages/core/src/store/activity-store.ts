import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseActivityEntry, type ActivityEntry } from '@cloak/shared';
import { readFileIfExists, writeFileAtomic } from './atomic-file.js';
import { readSealed } from './migrate.js';
import { isSealedShape, seal } from './seal.js';

/**
 * Per-site and per-app time (parity plan phase 13) — its own file, deliberately
 * separate from `SessionStore`'s `journal.log`.
 *
 * `journal.log` is low-volume: a handful of lifecycle lines per session
 * (break-start, break-end, session-completed). Activity entries are not —
 * dozens of tab switches and app-focus changes in a single session — and
 * `journal.log` is read in full on every `history.list`/`stats.weekly` call.
 * Mixing the two would make an unrelated read path slower for every session
 * ever recorded, in exchange for nothing: nothing that reads `journal.log`
 * needs a single entry this file carries, and nothing that reads this file
 * needs a single entry `journal.log` carries.
 *
 * Same shape as `journal.log` otherwise: one sealed JSON line per entry,
 * append-only in the common case, so a crash mid-write costs at most the one
 * line being appended — never the file. `readSealed` is used on the way back
 * in for the same reason `SessionStore.readJournal` uses it on a line that
 * carries no policy: a version this build does not yet have a reason to bump
 * is still *recognised* rather than silently dropped.
 */

export class ActivityStore {
  readonly #path: string;
  readonly #key: Buffer;

  constructor(directory: string, key: Buffer) {
    this.#path = join(directory, 'activity.log');
    this.#key = key;
    mkdirSync(directory, { recursive: true });
  }

  get path(): string {
    return this.#path;
  }

  /** Appends one sealed line. Never rewrites what is already there. */
  append(entry: ActivityEntry): void {
    const sealed = seal(entry, this.#key);
    appendFileSync(this.#path, `${JSON.stringify(sealed)}\n`, 'utf8');
  }

  /**
   * Reads every entry, skipping any line that fails its seal.
   *
   * A damaged line loses that one dwell rather than the whole activity
   * history — the same tolerance `SessionStore.readJournal` gives a torn
   * line, for the same reason: the failure mode of a stats screen showing
   * slightly less data is far better than the service refusing to start.
   */
  readAll(): { readonly entries: readonly ActivityEntry[]; readonly skipped: number } {
    const raw = readFileIfExists(this.#path);
    if (raw === null) return { entries: [], skipped: 0 };

    const entries: ActivityEntry[] = [];
    let skipped = 0;
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!isSealedShape(parsed)) {
          skipped++;
          continue;
        }
        const entry = parseActivityEntry(readSealed<unknown>(parsed, this.#key).payload);
        if (entry === null) {
          skipped++;
          continue;
        }
        entries.push(entry);
      } catch {
        skipped++;
      }
    }
    return { entries, skipped };
  }

  /**
   * Deletes entries, permanently. `before` omitted clears everything;
   * otherwise every entry that *ended* before it — an entry straddling the
   * cutoff is kept whole rather than left with an invented, truncated
   * duration, the same "count it once, on the side it belongs to" reasoning
   * `types/stats.ts` already uses for a session crossing midnight.
   *
   * Rewrites the file with only the surviving lines' original bytes —
   * untouched, reseal included — rather than re-encoding them, so a partial
   * clear can never itself corrupt an entry it was not asked to touch.
   *
   * Returns how many were removed, so the caller (and the person who asked
   * for this) can see that something real happened.
   */
  clear(before?: number): number {
    const raw = readFileIfExists(this.#path);
    if (raw === null) return 0;

    const kept: string[] = [];
    let deleted = 0;
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue;
      const survives = ((): boolean => {
        if (before === undefined) return false;
        try {
          const parsed: unknown = JSON.parse(line);
          if (!isSealedShape(parsed)) return false; // a damaged line is cleared too
          const entry = parseActivityEntry(
            readSealed<unknown>(parsed, this.#key).payload,
          );
          return entry !== null && entry.endedAtWallClock >= before;
        } catch {
          return false;
        }
      })();
      if (survives) kept.push(line);
      else deleted++;
    }

    writeFileAtomic(this.#path, kept.length === 0 ? '' : `${kept.join('\n')}\n`);
    return deleted;
  }
}
