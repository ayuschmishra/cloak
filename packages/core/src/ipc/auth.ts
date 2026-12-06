import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Connection authentication.
 *
 * The pipe's ACL is the real boundary — only Administrators and LocalSystem can
 * open it at all. This handshake is the second lock: it proves the peer holds
 * the shared secret written at install time, so a process that somehow reaches
 * the pipe still cannot drive the service.
 *
 *   server → { type: 'challenge', nonce, protocolVersion }
 *   client → { type: 'auth', proof: HMAC(secret, nonce), protocolVersion }
 *   server → { type: 'ready' }  |  closes the connection
 *
 * Nonces are single-use and short-lived, so a captured handshake cannot be
 * replayed. Nothing is revealed before the handshake completes — not even
 * whether a session is running.
 */

export const NONCE_BYTES = 32;
/** A handshake that has not completed by now is abandoned. */
export const NONCE_TTL_MS = 10_000;

export function generateSecret(): Buffer {
  return randomBytes(32);
}

export function createNonce(): string {
  return randomBytes(NONCE_BYTES).toString('hex');
}

export function proveNonce(nonce: string, secret: Buffer): string {
  return createHmac('sha256', secret).update(nonce, 'utf8').digest('hex');
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export type AuthFailure =
  'unknown-nonce' | 'expired-nonce' | 'bad-proof' | 'protocol-mismatch' | 'malformed';

export interface AuthResult {
  readonly ok: boolean;
  readonly failure?: AuthFailure;
}

/**
 * Tracks outstanding challenges.
 *
 * Single-use: a nonce is deleted the moment it is presented, whether or not the
 * proof was correct, so a replayed handshake fails even with a valid proof.
 */
export class NonceRegistry {
  readonly #issued = new Map<string, number>();

  constructor(
    private readonly now: () => number,
    private readonly ttlMs: number = NONCE_TTL_MS,
  ) {}

  issue(): string {
    this.#sweep();
    const nonce = createNonce();
    this.#issued.set(nonce, this.now());
    return nonce;
  }

  /** Consumes the nonce. Returns false if it was unknown, used, or stale. */
  redeem(nonce: string): 'ok' | 'unknown-nonce' | 'expired-nonce' {
    const issuedAt = this.#issued.get(nonce);
    if (issuedAt === undefined) return 'unknown-nonce';
    this.#issued.delete(nonce);
    if (this.now() - issuedAt > this.ttlMs) return 'expired-nonce';
    return 'ok';
  }

  get outstanding(): number {
    this.#sweep();
    return this.#issued.size;
  }

  #sweep(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [nonce, at] of this.#issued) {
      if (at < cutoff) this.#issued.delete(nonce);
    }
  }
}

export function verifyAuth(
  frame: Record<string, unknown>,
  registry: NonceRegistry,
  secret: Buffer,
  expectedProtocol: number,
  nonce: string,
): AuthResult {
  if (frame['type'] !== 'auth' || typeof frame['proof'] !== 'string') {
    return { ok: false, failure: 'malformed' };
  }
  if (frame['protocolVersion'] !== expectedProtocol) {
    return { ok: false, failure: 'protocol-mismatch' };
  }

  const redeemed = registry.redeem(nonce);
  if (redeemed !== 'ok') return { ok: false, failure: redeemed };

  return constantTimeEquals(frame['proof'], proveNonce(nonce, secret))
    ? { ok: true }
    : { ok: false, failure: 'bad-proof' };
}
