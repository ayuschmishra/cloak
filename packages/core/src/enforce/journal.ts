import { systemWallClock } from '../clock/wall-clock.js';
import type { FileStore } from './ports.js';

/**
 * What was changed, written down before it is changed.
 *
 * Design rule R3. Every adapter records how to undo a mutation *before* making
 * it, so the answer to "the machine was rebooted mid-apply, what now?" is a file
 * on disk rather than a guess. Without this, a crash between adding firewall
 * rules and recording that we added them leaves rules nothing knows how to
 * remove — the user's machine stays restricted and Cloak has no idea why.
 *
 * The file is append-only and plain JSON lines, so a human recovering by hand can
 * read it. That is deliberate: `docs/RECOVERY.md` tells a user to open it, and a
 * recovery document that depends on Cloak's own code working is not a recovery
 * document.
 */

export interface UndoRecord {
  readonly adapter: string;
  readonly sessionId: string;
  /** Whatever that adapter needs in order to reverse itself. */
  readonly data: Readonly<Record<string, unknown>>;
}

interface Entry extends UndoRecord {
  readonly op: 'begin' | 'complete';
  readonly atWallClock: number;
}

export class EnforcementJournal {
  readonly #files: FileStore;
  readonly #path: string;
  readonly #now: () => number;

  constructor(
    files: FileStore,
    path: string,
    // A real timestamp, for a human reading the file during a recovery. Through
    // the wall clock rather than Date.now() so the ban stays meaningful and a
    // test can produce a stable journal.
    now: () => number = () => systemWallClock.now(),
  ) {
    this.#files = files;
    this.#path = path;
    this.#now = now;
  }

  get path(): string {
    return this.#path;
  }

  /** Records an intent to mutate. Call this BEFORE touching anything. */
  begin(record: UndoRecord): void {
    this.#append({ ...record, op: 'begin', atWallClock: this.#now() });
  }

  /**
   * Records that an adapter's mutation has been reversed.
   *
   * Keyed on the adapter alone, not the adapter and session. There is one
   * machine: an adapter has at most one outstanding set of changes, and whichever
   * session made them is the one being undone. Matching on the pair meant a
   * restore that did not know the session id — the reboot path, the uninstaller —
   * wrote a completion that closed nothing, so the record stayed open for ever
   * and every subsequent start believed a restore was still pending.
   */
  complete(adapter: string): void {
    this.#append({
      adapter,
      sessionId: '*',
      data: {},
      op: 'complete',
      atWallClock: this.#now(),
    });
  }

  /**
   * Mutations that were begun and never reversed.
   *
   * This is what the service reads at startup. A non-empty answer means the
   * machine is still carrying changes from a previous run, whether or not that
   * run ended cleanly.
   */
  outstanding(): readonly UndoRecord[] {
    const open = new Map<string, UndoRecord>();
    for (const entry of this.#read()) {
      if (entry.op === 'complete') {
        open.delete(entry.adapter);
        continue;
      }
      // A later `begin` replaces the earlier one: apply is idempotent and re-runs
      // after a watchdog restart, and the newest record is the one describing
      // what is actually on the machine. A `begin` after a `complete` reopens.
      open.set(entry.adapter, {
        adapter: entry.adapter,
        sessionId: entry.sessionId,
        data: entry.data,
      });
    }
    return [...open.values()];
  }

  /** The outstanding record for one adapter, if any. */
  outstandingFor(adapter: string): UndoRecord | null {
    return this.outstanding().find((r) => r.adapter === adapter) ?? null;
  }

  /** Drops the file once everything is reversed and nothing is outstanding. */
  clear(): void {
    this.#files.write(this.#path, '');
  }

  #append(entry: Entry): void {
    const existing = this.#files.read(this.#path) ?? '';
    const prefix =
      existing === '' || existing.endsWith('\n') ? existing : `${existing}\n`;
    this.#files.write(this.#path, `${prefix}${JSON.stringify(entry)}\n`);
  }

  #read(): Entry[] {
    const raw = this.#files.read(this.#path);
    if (raw === null) return [];
    const out: Entry[] = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        const parsed: unknown = JSON.parse(trimmed);
        // A half-written last line is expected — the machine can lose power
        // mid-append. Skipping it is right; refusing to read the file is not.
        if (isEntry(parsed)) out.push(parsed);
      } catch {
        /* torn line at the tail of the file */
      }
    }
    return out;
  }
}

function isEntry(value: unknown): value is Entry {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v['adapter'] === 'string' &&
    typeof v['sessionId'] === 'string' &&
    (v['op'] === 'begin' || v['op'] === 'complete')
  );
}
