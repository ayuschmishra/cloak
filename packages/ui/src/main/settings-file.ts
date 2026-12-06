import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseAppSettings, type AppSettings } from '../shell/app-settings.js';

/**
 * The app's own settings, in the user's profile folder.
 *
 * Plain JSON, unsealed — unlike everything in `C:\ProgramData\Cloak`. Nothing
 * here can change what is blocked, so there is nothing to protect from a hand
 * edit, and a file that fails to parse simply reads as the defaults.
 */
export class SettingsFile {
  readonly #path: string;

  constructor(path: string) {
    this.#path = path;
  }

  load(): AppSettings {
    try {
      return parseAppSettings(JSON.parse(readFileSync(this.#path, 'utf8')));
    } catch {
      return parseAppSettings(undefined);
    }
  }

  /** Written beside the file and renamed over it, so a crash mid-write cannot truncate it. */
  save(settings: AppSettings): void {
    mkdirSync(dirname(this.#path), { recursive: true });
    const tmp = `${this.#path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
    renameSync(tmp, this.#path);
  }
}
