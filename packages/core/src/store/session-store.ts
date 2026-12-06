import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  TamperedStateError,
  type ProtectionHealth,
  type SessionRecord,
  type SessionSnapshot,
  type SessionState,
} from '@cloak/shared';
import type { ElapsedAnchor } from '../clock/monotonic-clock.js';
import { parseBreakState, type BreakState } from '../session/break-timer.js';
import { isPolicyUnmodified } from '../policy/freeze.js';
import { readFileIfExists, writeFileAtomic, type FileWriteHooks } from './atomic-file.js';
import { readSealed, retiredSessionState } from './migrate.js';
import { isSealedShape, seal } from './seal.js';

/**
 * Durable session state (blueprint §20).
 *
 * Two files, with different jobs:
 *
 *   state.json    the current session, sealed and rewritten atomically. This is
 *                 what makes a reboot mid-session resume locked rather than free.
 *   journal.log   append-only history: one sealed line per transition. Never
 *                 rewritten, so it survives even if state.json is lost, and it is
 *                 what the statistics screen reads.
 */

export interface PersistedState {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly sessionState: SessionState;
  readonly snapshot: SessionSnapshot | null;
  readonly anchor: ElapsedAnchor | null;
  readonly protection: ProtectionHealth;
  readonly blockedAttempts: number;
  readonly clockAnomalies: number;
  /**
   * Break credit and the break in progress, if any.
   *
   * Null on a state file written before breaks existed. It is read as "no breaks
   * taken", which is the right answer: a session that predates the feature had
   * none.
   */
  readonly breaks: BreakState | null;
  /**
   * A `delay` lock's countdown, armed by a correct stop code and completed
   * once `remainingMs` reaches zero — see `session-engine.ts`'s
   * `endWithStopCode` and `tick`. Null on a state file written before phase
   * 10 existed, which is read as "nothing pending", the only thing it can
   * mean: no build that old could have armed one.
   *
   * A remaining duration, not an armed-at timestamp — deliberately, and for
   * the same reason `MasterReset`'s live credit is a monotonic *delta* rather
   * than a stored instant compared later: `systemMonotonicClock` is
   * `process.hrtime`, which does not survive the service restarting, only
   * the machine staying up. An absolute timestamp compared against a
   * `hrtime` from a different process would be comparing two unrelated
   * baselines. A remaining duration needs no reconciliation at all — it is
   * simply where counting down resumes from.
   */
  readonly pendingStop: { readonly remainingMs: number } | null;
  readonly writtenAtWallClock: number;
}

export const SCHEMA_VERSION = 3 as const;

/**
 * Versions this build can read.
 *
 * A version-1 file is a session started before breaks existed, read with
 * `breaks: null`. A version-2 file predates `pendingStop`, read with
 * `pendingStop: null` for the same reason: refusing either would send the
 * user into `failed` on the first launch after an update — restrictions still
 * applied, a banner about tampering, a recover button to press, all because a
 * field was added.
 */
const READABLE_SCHEMA_VERSIONS: readonly number[] = Object.freeze([1, 2, SCHEMA_VERSION]);

export type LoadOutcome =
  | { readonly kind: 'empty' }
  | { readonly kind: 'ok'; readonly state: PersistedState }
  | { readonly kind: 'tampered'; readonly detail: string }
  | { readonly kind: 'corrupt'; readonly detail: string };

export interface JournalEntry {
  readonly at: number;
  readonly event: string;
  readonly sessionId: string | null;
  readonly detail?: string | undefined;
}

export class SessionStore {
  readonly #statePath: string;
  readonly #journalPath: string;
  readonly #key: Buffer;

  constructor(
    readonly directory: string,
    key: Buffer,
  ) {
    this.#statePath = join(directory, 'state.json');
    this.#journalPath = join(directory, 'journal.log');
    this.#key = key;
    mkdirSync(directory, { recursive: true });
  }

  get statePath(): string {
    return this.#statePath;
  }

  get journalPath(): string {
    return this.#journalPath;
  }

  /**
   * Reads the current state.
   *
   * Distinguishes three failure modes deliberately, because they mean different
   * things to the caller: nothing saved yet, saved but edited (tampered), and
   * saved but unreadable (corrupt — a truncated write, a bad disk). Only the first
   * is a normal start; the other two keep restrictions on and surface a banner.
   */
  load(): LoadOutcome {
    const raw = readFileIfExists(this.#statePath);
    if (raw === null || raw.trim() === '') return { kind: 'empty' };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { kind: 'corrupt', detail: 'state.json is not valid JSON' };
    }

    if (!isSealedShape(parsed)) {
      return { kind: 'corrupt', detail: 'state.json is missing its integrity seal' };
    }

    let payload: unknown;
    try {
      // `readSealed` rather than `unseal`: a state file written before the
      // emergency unlock was retired is migrated on the way in, so the hash
      // check below sees the current shape. Read raw, a v1 snapshot would pass
      // that check today and fail it the first time anything re-froze the
      // policy — which mid-session means `failed`. See `migrate.ts`.
      payload = readSealed<unknown>(parsed, this.#key).payload;
    } catch (err) {
      return {
        kind: 'tampered',
        detail: err instanceof TamperedStateError ? err.message : String(err),
      };
    }

    if (!isPersistedState(payload)) {
      return { kind: 'corrupt', detail: 'state.json has an unexpected shape' };
    }

    // Belt and braces: the policy carries its own hash, so even a correctly
    // sealed record is re-checked against it. A mismatch here would mean the
    // seal key leaked, which is worth knowing about.
    if (payload.snapshot !== null) {
      if (!isPolicyUnmodified(payload.snapshot.policy, payload.snapshot.policyHash)) {
        return { kind: 'tampered', detail: 'the stored policy does not match its hash' };
      }
    }

    /*
     * Normalised here rather than at every reader: a version-1 file has no
     * `breaks` field at all, and one hand-edited to claim a four-hour break in
     * progress is clamped on the way in.
     *
     * `sessionState` joined it in phase 8.4. `isPersistedState` above accepts any
     * string — deliberately, because a file from a newer build should read as
     * corrupt rather than crash — so `'unlocking'`, the state a session sat in
     * during an emergency hold, would otherwise arrive intact at a machine that
     * no longer has a row for it and take the service down on the first
     * `dispatch`. It is translated on every load and not in `migrateV1ToV2`,
     * because step 8.3 already re-sealed such files at v2 and they never reach a
     * version-gated migration again. `retiredSessionState` explains that in full.
     */
    const retired = retiredSessionState(payload.sessionState);
    return {
      kind: 'ok',
      state: {
        ...payload,
        schemaVersion: SCHEMA_VERSION,
        ...(retired === null ? {} : { sessionState: retired }),
        breaks: parseBreakState(payload.breaks),
        pendingStop: parsePendingStop(payload.pendingStop),
      },
    };
  }

  /** Writes the current state atomically and seals it. */
  save(state: PersistedState, hooks?: FileWriteHooks): void {
    const sealed = seal(state, this.#key);
    writeFileAtomic(this.#statePath, JSON.stringify(sealed, null, 2), hooks ?? {});
  }

  /** Appends one sealed line to the journal. Never rewrites what is already there. */
  appendJournal(entry: JournalEntry): void {
    const sealed = seal(entry, this.#key);
    appendFileSync(this.#journalPath, `${JSON.stringify(sealed)}\n`, 'utf8');
  }

  /**
   * Reads the journal, skipping any line that fails its seal.
   *
   * A damaged line loses that one entry rather than the whole history — the
   * statistics screen showing slightly fewer sessions is a far better failure than
   * the service refusing to start.
   */
  readJournal(): { entries: readonly JournalEntry[]; skipped: number } {
    const raw = readFileIfExists(this.#journalPath);
    if (raw === null) return { entries: [], skipped: 0 };

    const entries: JournalEntry[] = [];
    let skipped = 0;
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!isSealedShape(parsed)) {
          skipped++;
          continue;
        }
        // A journal line carries no policy, so migration has nothing to do to
        // it — but it goes through `readSealed` anyway so that a v1 line is
        // *recognised* rather than skipped. Skipping would silently drop every
        // pre-Phase-8 session from the statistics screen, including the
        // `session-emergency-unlocked` entries that exit test 14 requires to
        // keep aggregating.
        entries.push(readSealed<JournalEntry>(parsed, this.#key).payload);
      } catch {
        skipped++;
      }
    }
    return { entries, skipped };
  }

  /** Appends a finished session to history. */
  appendHistory(record: SessionRecord): void {
    this.appendJournal({
      at: record.endedAtWallClock,
      event: `session-${record.outcome}`,
      sessionId: record.snapshot.id,
      detail: JSON.stringify({
        focusedMs: record.actualFocusedMs,
        blockedAttempts: record.blockedAttempts,
        clockAnomalies: record.clockAnomalies,
        profile: record.snapshot.profileName,
        // `at` above is when the session ENDED. Statistics bucket a session on
        // the day it began — a block running 22:30 to 01:30 belongs to the
        // evening it started — so the start has to be recorded too. Without it
        // every late session lands on the following day.
        startedAt: record.snapshot.startedAtWallClock,
        plannedMs: record.snapshot.durationMs,
      }),
    });
  }
}

function isPersistedState(v: unknown): v is PersistedState {
  if (v === null || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o['schemaVersion'] === 'number' &&
    READABLE_SCHEMA_VERSIONS.includes(o['schemaVersion']) &&
    typeof o['sessionState'] === 'string' &&
    typeof o['protection'] === 'string' &&
    typeof o['blockedAttempts'] === 'number' &&
    typeof o['writtenAtWallClock'] === 'number' &&
    (o['snapshot'] === null || typeof o['snapshot'] === 'object')
  );
}

/** Reads a `pendingStop`, defaulting anything unrecognisable to "nothing armed". */
function parsePendingStop(v: unknown): { readonly remainingMs: number } | null {
  if (v === null || typeof v !== 'object') return null;
  const remaining = (v as Record<string, unknown>)['remainingMs'];
  return typeof remaining === 'number' && remaining > 0
    ? { remainingMs: remaining }
    : null;
}

/**
 * Break credit already banked, from a state file.
 *
 * Used at startup, before a `BreakTimer` exists, to work out how much of the
 * persisted elapsed time was break rather than work. Counts the break in progress
 * too — it accrued before the service stopped and is owed back.
 */
export function creditedBreakMs(state: PersistedState | null): number {
  const breaks = state?.breaks;
  if (breaks == null) return 0;
  return Math.max(0, breaks.usedMs) + Math.max(0, breaks.active?.accruedMs ?? 0);
}

/**
 * Decides what to do with whatever was found on disk at service start.
 *
 * This is where "rebooting is not an escape hatch" is actually implemented, and
 * where design rule R4 gets its teeth: a state file that cannot be trusted keeps
 * the restrictions on and leaves the user the 48-hour reset, rather than quietly
 * opening the machine up. That is a real cost to get wrong — under R1 the reset
 * is the floor, not a fallback, so a `failed` state reached by mistake is two
 * days of somebody's life.
 */
export type RecoveryDecision =
  | { readonly action: 'start-idle'; readonly reason: string }
  | {
      readonly action: 'resume-locked';
      readonly state: PersistedState;
      readonly reason: string;
    }
  | {
      readonly action: 'restore-and-idle';
      readonly state: PersistedState;
      readonly reason: string;
    }
  | { readonly action: 'enter-failed'; readonly reason: string };

export function decideRecovery(
  outcome: LoadOutcome,
  elapsedMs: number,
): RecoveryDecision {
  switch (outcome.kind) {
    case 'empty':
      return { action: 'start-idle', reason: 'no previous session' };

    case 'tampered':
      // Fail closed. Something edited the state file; restrictions stay on and the
      // user is told, with the 48-hour reset available as always. That last part
      // is why failing closed here is defensible: it is a locked door with a
      // guaranteed key, not a locked door.
      return {
        action: 'enter-failed',
        reason: `state was tampered with: ${outcome.detail}`,
      };

    case 'corrupt':
      return {
        action: 'enter-failed',
        reason: `state was unreadable: ${outcome.detail}`,
      };

    case 'ok': {
      const { state } = outcome;
      if (state.snapshot === null) {
        return { action: 'start-idle', reason: 'previous session had already ended' };
      }
      switch (state.sessionState) {
        // `'unlocking'` used to share this arm. It no longer exists as a state,
        // and a file still carrying it arrives here already reading as `locked` —
        // `load()` translates it, so the two cases that behaved identically now
        // *are* one case rather than two that have to be kept in step.
        case 'locked':
          if (elapsedMs >= state.snapshot.durationMs) {
            return {
              action: 'restore-and-idle',
              state,
              reason: 'the session finished while the service was not running',
            };
          }
          return {
            action: 'resume-locked',
            state,
            reason: 'a session was still running',
          };
        case 'failed':
          return {
            action: 'enter-failed',
            reason: 'the previous run ended in a failed state',
          };
        case 'committed':
          // Committed but never armed: nothing was applied, so nothing to undo.
          return { action: 'start-idle', reason: 'the session was never armed' };
        case 'completing':
          return {
            action: 'restore-and-idle',
            state,
            reason: 'a restore was interrupted and must be completed',
          };
        case 'idle':
        case 'configuring':
          return { action: 'start-idle', reason: 'no session was active' };
      }
    }
  }
}
