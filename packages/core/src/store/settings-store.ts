import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { TamperedStateError } from '@cloak/shared';
import type { StopCodeKind } from '@cloak/shared';
import type { StoredStopCode } from '../emergency/stop-code.js';
import { readFileIfExists, writeFileAtomic } from './atomic-file.js';
import { readSealed } from './migrate.js';
import { isSealedShape, seal } from './seal.js';

/**
 * Settings that outlive a session.
 *
 * Currently one thing: the stop code's hash. It lives beside `state.json`, sealed
 * with the same key and written the same atomic way.
 *
 * The seal matters more here than it looks. Deleting this file is harmless —
 * Cloak comes back with no stop code, and the only way out becomes the emergency
 * unlock, which is *harder*, not easier. **Replacing** it is the interesting
 * case: swap in a file whose hash you know and you have handed yourself a key to
 * every future session. The HMAC makes that detectable, and a settings file that
 * fails its seal is read as "no stop code" rather than trusted, which lands in
 * the same harmless place as deleting it. Fail closed, design rule R4.
 */

export const SETTINGS_SCHEMA_VERSION = 1 as const;

export interface PersistedSettings {
  readonly schemaVersion: typeof SETTINGS_SCHEMA_VERSION;
  readonly stopCode: StoredStopCode | null;
}

export const EMPTY_SETTINGS: PersistedSettings = Object.freeze({
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  stopCode: null,
});

export interface SettingsLoad {
  readonly settings: PersistedSettings;
  /** Null when the file was fine. Otherwise what was wrong, for the log. */
  readonly problem: string | null;
}

export class SettingsStore {
  readonly #path: string;
  readonly #key: Buffer;

  constructor(directory: string, key: Buffer) {
    this.#path = join(directory, 'settings.json');
    this.#key = key;
    mkdirSync(directory, { recursive: true });
  }

  get path(): string {
    return this.#path;
  }

  load(): SettingsLoad {
    const raw = readFileIfExists(this.#path);
    if (raw === null || raw.trim() === '') {
      return { settings: EMPTY_SETTINGS, problem: null };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return { settings: EMPTY_SETTINGS, problem: 'settings.json is not valid JSON' };
    }
    if (!isSealedShape(parsed)) {
      return {
        settings: EMPTY_SETTINGS,
        problem: 'settings.json is missing its integrity seal',
      };
    }
    let payload: unknown;
    try {
      // Settings carry no policy, so a v1 file needs nothing but recognising;
      // the next `save` rewrites it at the current version.
      payload = readSealed<unknown>(parsed, this.#key).payload;
    } catch (err) {
      return {
        settings: EMPTY_SETTINGS,
        problem: err instanceof TamperedStateError ? err.message : String(err),
      };
    }
    const settings = parseSettings(payload);
    if (settings === null) {
      return {
        settings: EMPTY_SETTINGS,
        problem: 'settings.json has an unexpected shape',
      };
    }
    return { settings, problem: null };
  }

  save(settings: PersistedSettings): void {
    writeFileAtomic(this.#path, JSON.stringify(seal(settings, this.#key), null, 2), {});
  }
}

function parseSettings(raw: unknown): PersistedSettings | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  if (o['schemaVersion'] !== SETTINGS_SCHEMA_VERSION) return null;
  const code = o['stopCode'];
  if (code === null || code === undefined) {
    return { schemaVersion: SETTINGS_SCHEMA_VERSION, stopCode: null };
  }
  if (typeof code !== 'object') return null;
  const c = code as Record<string, unknown>;
  const hash = c['hash'];
  const kind = c['kind'];
  if (hash === null || typeof hash !== 'object') return null;
  if (kind !== 'pin' && kind !== 'passphrase') return null;
  return {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    stopCode: {
      hash: hash as StoredStopCode['hash'],
      kind: kind satisfies StopCodeKind,
      setAtWallClock: typeof c['setAtWallClock'] === 'number' ? c['setAtWallClock'] : 0,
    },
  };
}
