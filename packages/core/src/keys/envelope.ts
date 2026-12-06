/**
 * The on-disk shape of a key file, versioned the way `SEAL_VERSION` versions
 * the sealed store (`store/seal.ts`) — a short tag says what follows, so a
 * reader never has to guess.
 *
 * A file with no `CLOAKKEY1:` prefix at all is the original, pre-phase-14
 * shape: bare hex, nothing else. It is read as `'plain'` rather than
 * rejected, and (on Windows, in `KeyStore`) rewritten as `'dpapi'` the first
 * time something reads it — one hop, no migration chain needed, since there
 * has only ever been one prior shape.
 */

export const KEY_ENVELOPE_TAG = 'CLOAKKEY1';

export type KeyEncoding = 'plain' | 'dpapi';

export interface KeyEnvelope {
  readonly encoding: KeyEncoding;
  /** Hex for `'plain'`, base64 for `'dpapi'`. */
  readonly payload: string;
}

export function encodeKeyEnvelope(envelope: KeyEnvelope): string {
  return `${KEY_ENVELOPE_TAG}:${envelope.encoding}:${envelope.payload}`;
}

/** Parses a key file's contents. Untagged input is legacy bare hex, read as `'plain'`. */
export function decodeKeyEnvelope(raw: string): KeyEnvelope | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(`${KEY_ENVELOPE_TAG}:`)) {
    return { encoding: 'plain', payload: trimmed };
  }
  const rest = trimmed.slice(KEY_ENVELOPE_TAG.length + 1);
  const sep = rest.indexOf(':');
  if (sep === -1) return null;
  const encoding = rest.slice(0, sep);
  const payload = rest.slice(sep + 1);
  if (encoding !== 'plain' && encoding !== 'dpapi') return null;
  if (payload === '') return null;
  return { encoding, payload };
}
