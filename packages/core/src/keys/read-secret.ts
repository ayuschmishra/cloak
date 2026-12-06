import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RealCommandRunner, type CommandRunner } from '../enforce/ports.js';
import { unprotect } from './dpapi.js';
import { decodeKeyEnvelope } from './envelope.js';

/**
 * Reads the IPC secret a client needs to authenticate to the service.
 *
 * Read-only and separate from `KeyStore` on purpose. `KeyStore.loadOrCreate()`
 * *generates* keys when they are absent, which is right for the service and
 * wrong for everything else: an interface that creates its own secret when it
 * cannot find one would authenticate happily against a service that has never
 * seen that key, fail the handshake, and report the problem as a connection
 * error rather than as "the service has not been set up".
 *
 * Absent means absent. The caller is told, and can say something true about it.
 *
 * Async because a DPAPI-wrapped key file (`keys/dpapi.ts`) needs a real
 * PowerShell round trip to unwrap — every caller of this function already
 * awaits something else nearby (connecting to the service, at minimum), so
 * this was never going to be the thing that made a call site synchronous.
 */
export async function readIpcSecret(
  dataDir: string,
  runner: CommandRunner = new RealCommandRunner(),
): Promise<Buffer | null> {
  const path = join(dataDir, 'keys', 'ipc.key');
  if (!existsSync(path)) return null;
  try {
    const envelope = decodeKeyEnvelope(readFileSync(path, 'utf8'));
    if (envelope === null) return null;
    const buf =
      envelope.encoding === 'plain'
        ? /^[0-9a-f]+$/i.test(envelope.payload)
          ? Buffer.from(envelope.payload, 'hex')
          : null
        : await unprotect(envelope.payload, runner).catch(() => null);
    // A truncated, undecodable, or unwrappable key is a different failure
    // from a missing one, but the caller can do nothing different about it,
    // so both read as absent.
    if (buf === null || buf.length < 32) return null;
    return buf;
  } catch {
    // Most likely a permissions error: the service runs as SYSTEM and the keys
    // directory is not world-readable. Treated as absent for the same reason.
    return null;
  }
}

/** Where the secret lives, for messages that have to name it. */
export function ipcSecretPath(dataDir: string): string {
  return join(dataDir, 'keys', 'ipc.key');
}
