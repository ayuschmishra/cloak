import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { writeFileAtomic } from '../store/atomic-file.js';
import { generateSealKey } from '../store/seal.js';
import { generateSecret } from '../ipc/auth.js';
import { RealCommandRunner, type CommandRunner } from '../enforce/ports.js';
import { protect, unprotect } from './dpapi.js';
import { decodeKeyEnvelope, encodeKeyEnvelope, type KeyEnvelope } from './envelope.js';

/**
 * Where Cloak's two secrets live.
 *
 *   ipc.key    proves a client may talk to the service
 *   seal.key   seals the session state file against hand edits
 *
 * Both are generated once, at first run, and never leave the machine.
 *
 * On Windows these sit in ProgramData under an ACL the installer restricts to
 * Administrators and LocalSystem (`install/data-dir-acl.ts`) — the same
 * boundary that protects the service itself — and, on top of that, are
 * DPAPI-wrapped at rest (`./dpapi.ts`) so a copy of the raw file is not
 * enough to reuse the bytes elsewhere. A legacy plain file (from before this
 * wrapping existed) is read as `'plain'` and migrated to `'dpapi'` in place
 * the first time it's read on Windows — see `envelope.ts`.
 *
 * The threat this defends against is a user impulsively trying to talk to their
 * own service mid-session, not an attacker with administrator rights. Someone who
 * is already Administrator can stop the service outright, which is a documented
 * recovery path rather than a bypass — design rule R6.
 */

export interface Keys {
  readonly ipcSecret: Buffer;
  readonly sealKey: Buffer;
}

export interface KeyStoreOptions {
  readonly runner?: CommandRunner | undefined;
  /** Injectable for tests; defaults to the real platform. */
  readonly platform?: NodeJS.Platform | undefined;
}

export class KeyStore {
  readonly #dir: string;
  readonly #runner: CommandRunner;
  readonly #platform: NodeJS.Platform;

  constructor(directory: string, options: KeyStoreOptions = {}) {
    this.#dir = directory;
    this.#runner = options.runner ?? new RealCommandRunner();
    this.#platform = options.platform ?? process.platform;
    mkdirSync(directory, { recursive: true });
  }

  /** Loads both keys, creating them on first run, migrating a legacy plain file in place. */
  async loadOrCreate(): Promise<Keys> {
    return {
      ipcSecret: await this.#read('ipc.key', generateSecret),
      sealKey: await this.#read('seal.key', generateSealKey),
    };
  }

  /** True when this machine has been set up. */
  get initialised(): boolean {
    return (
      existsSync(join(this.#dir, 'ipc.key')) && existsSync(join(this.#dir, 'seal.key'))
    );
  }

  async #read(name: string, create: () => Buffer): Promise<Buffer> {
    const path = join(this.#dir, name);
    if (existsSync(path)) {
      const raw = readFileSync(path, 'utf8');
      const envelope = decodeKeyEnvelope(raw);
      const buf = envelope === null ? null : await this.#unwrap(envelope);
      if (buf !== null && buf.length >= 32) {
        // A legacy plain file, found on Windows, is worth wrapping — but only
        // once we know the secret itself is good; a truncated legacy file
        // falls through to being replaced below, same as before this existed.
        if (this.#platform === 'win32' && envelope?.encoding === 'plain') {
          await this.#write(path, buf);
        }
        return buf;
      }
      // A truncated or undecodable key file is worse than none: it would
      // silently weaken both the handshake and the state seal. Replace it
      // rather than limp on.
    }
    const fresh = create();
    await this.#write(path, fresh);
    return fresh;
  }

  async #unwrap(envelope: KeyEnvelope): Promise<Buffer | null> {
    if (envelope.encoding === 'plain') {
      if (!/^[0-9a-f]+$/i.test(envelope.payload)) return null;
      return Buffer.from(envelope.payload, 'hex');
    }
    try {
      return await unprotect(envelope.payload, this.#runner);
    } catch {
      // A blob DPAPI itself refuses to unwrap (wrong machine, corrupted) is
      // exactly as unusable as a truncated plain file — replaced below.
      return null;
    }
  }

  async #write(path: string, secret: Buffer): Promise<void> {
    const envelope: KeyEnvelope =
      this.#platform === 'win32'
        ? { encoding: 'dpapi', payload: await protect(secret, this.#runner) }
        : { encoding: 'plain', payload: secret.toString('hex') };
    writeFileAtomic(path, encodeKeyEnvelope(envelope));
    try {
      // Owner-only. Belt and braces alongside the directory ACL.
      chmodSync(path, 0o600);
    } catch {
      /* not supported on every filesystem */
    }
  }
}

/** Where Cloak keeps its data, by platform. */
export function defaultDataDir(): string {
  if (process.platform === 'win32') {
    const base = process.env['PROGRAMDATA'] ?? 'C:\\ProgramData';
    return join(base, 'Cloak');
  }
  const home = process.env['HOME'] ?? '/tmp';
  return join(home, '.local', 'share', 'cloak');
}
