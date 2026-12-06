import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  TamperedStateError,
  parseSignInAutostart,
  type Profile,
  type ScheduleRule,
  type SignInAutostart,
} from '@cloak/shared';
import { readFileIfExists, writeFileAtomic } from './atomic-file.js';
import { readSealed } from './migrate.js';
import { isSealedShape, seal, type SealVersion } from './seal.js';

/**
 * Profiles, schedules, and what the scheduler has already done.
 *
 * A separate file from `settings.json` on purpose. The stop code and the profile
 * list have different lifecycles and very different blast radii: a corrupt
 * profile list should cost you your profiles, not your way out of a session.
 *
 * ## What the seal is and is not for here
 *
 * `state.json` is sealed against a specific attack — editing `plannedEnd` in
 * Notepad, mid-session, to make a session finish sooner. Profiles have no
 * equivalent, because a profile can be edited freely in the interface whenever no
 * session is running, and a running session enforces a *frozen copy* rather than
 * the profile it came from. Editing this file changes nothing about a session
 * already under way.
 *
 * So the seal here earns its keep as **corruption detection**, not as a barrier
 * against the owner: a half-written file after a power cut is read as damaged and
 * replaced with the seeded defaults, rather than parsed into a profile with three
 * fields and used to lock down a machine.
 *
 * The one part that is a barrier is `handledOccurrences` — the scheduler's record
 * of which blocks it has already run. Clearing that by hand would let a schedule
 * re-fire, which is an inconvenience rather than a bypass, but the seal comes
 * free once the file has one.
 */

export const CONFIG_SCHEMA_VERSION = 1 as const;

export interface PersistedConfig {
  readonly schemaVersion: typeof CONFIG_SCHEMA_VERSION;
  readonly profiles: readonly Profile[];
  readonly schedules: readonly ScheduleRule[];
  /** Occurrence keys the scheduler has already started or skipped. */
  readonly handledOccurrences: readonly string[];
  /**
   * Starting a session at sign-in or wake (Cold Turkey parity, batch 4).
   * Optional, so a file written before it existed reads exactly as before —
   * the field is simply off — and no schema or seal version changes.
   */
  readonly signInAutostart?: SignInAutostart;
}

export const EMPTY_CONFIG: PersistedConfig = Object.freeze({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  profiles: [],
  schedules: [],
  handledOccurrences: [],
});

export interface ConfigLoad {
  readonly config: PersistedConfig;
  /** Null when the file was fine. Otherwise what was wrong, for the log. */
  readonly problem: string | null;
  /** True when nothing was on disk, so the caller should seed. */
  readonly fresh: boolean;
  /**
   * The seal version the file was written at, when that was older than this
   * build's. Null for a current file or no file at all. The next `save` writes
   * the current version, so this is worth logging once rather than acting on.
   */
  readonly migratedFrom: SealVersion | null;
}

export class ConfigStore {
  readonly #path: string;
  readonly #key: Buffer;

  constructor(directory: string, key: Buffer) {
    this.#path = join(directory, 'config.json');
    this.#key = key;
    mkdirSync(directory, { recursive: true });
  }

  get path(): string {
    return this.#path;
  }

  load(): ConfigLoad {
    const raw = readFileIfExists(this.#path);
    if (raw === null || raw.trim() === '') {
      return { config: EMPTY_CONFIG, problem: null, fresh: true, migratedFrom: null };
    }
    const damaged = (problem: string): ConfigLoad => ({
      config: EMPTY_CONFIG,
      problem,
      // Treated as a fresh install so the caller re-seeds. An application with no
      // profiles cannot start a session at all, which would turn a damaged file
      // into a dead installation.
      fresh: true,
      migratedFrom: null,
    });

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return damaged('config.json is not valid JSON');
    }
    if (!isSealedShape(parsed)) {
      return damaged('config.json is missing its integrity seal');
    }
    let read;
    try {
      read = readSealed<unknown>(parsed, this.#key);
    } catch (err) {
      return damaged(err instanceof TamperedStateError ? err.message : String(err));
    }
    const config = parseConfig(read.payload);
    if (config === null) return damaged('config.json has an unexpected shape');
    return {
      config,
      problem: null,
      fresh: false,
      migratedFrom: read.migrated ? read.fromVersion : null,
    };
  }

  save(config: PersistedConfig): void {
    writeFileAtomic(this.#path, JSON.stringify(seal(config, this.#key), null, 2), {});
  }
}

function parseConfig(raw: unknown): PersistedConfig | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o['schemaVersion'] !== CONFIG_SCHEMA_VERSION) return null;
  if (!Array.isArray(o['profiles']) || !Array.isArray(o['schedules'])) return null;
  const handled = o['handledOccurrences'];
  // A malformed setting costs that setting, not the file: read as absent, which
  // is "off" — the safe direction for something that starts sessions on its own.
  const autostart = parseSignInAutostart(o['signInAutostart']);
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    // Filtered rather than rejected: one malformed profile written by a future
    // version, or a half-finished hand edit, should cost that one profile rather
    // than the whole list.
    profiles: o['profiles'].filter(isProfile),
    schedules: o['schedules'].filter(isScheduleRule),
    handledOccurrences: Array.isArray(handled)
      ? handled.filter((k): k is string => typeof k === 'string')
      : [],
    ...(autostart === null ? {} : { signInAutostart: autostart }),
  };
}

function isProfile(v: unknown): v is Profile {
  if (v === null || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o['id'] === 'string' &&
    typeof o['name'] === 'string' &&
    o['policy'] !== null &&
    typeof o['policy'] === 'object'
  );
}

function isScheduleRule(v: unknown): v is ScheduleRule {
  if (v === null || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o['id'] === 'string' &&
    typeof o['profileId'] === 'string' &&
    typeof o['startMinuteOfDay'] === 'number' &&
    typeof o['endMinuteOfDay'] === 'number' &&
    Array.isArray(o['daysOfWeek'])
  );
}
