import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing. Its one caller is the stop code.
 *
 * Written for the emergency unlock's password stage, which went in parity plan
 * phase 8.4; the hashing was never the part that was retired, and the stop code
 * needs exactly this. The file kept its place under `emergency/` because that is
 * where the stop code lives too.
 *
 * scrypt with N=2^15 takes roughly 100ms on a typical laptop — slow enough that
 * guessing is impractical, fast enough that a person entering their own code
 * under stress does not notice. Cloak never stores or transmits the code itself.
 */

const N = 32_768; // 2^15
const r = 8;
const p = 1;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;

/**
 * scrypt needs roughly 128 * N * r bytes. Node's default cap is 32MB, which these
 * parameters exceed by a hair, so it must be raised explicitly — otherwise every
 * hash throws "memory limit exceeded" and the stop code cannot be set or checked,
 * which under R1 leaves the 48-hour reset as the only exit.
 */
const MAX_MEM = 256 * 1024 * 1024;

export interface PasswordHash {
  readonly algorithm: 'scrypt';
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly salt: string;
  readonly hash: string;
}

export function hashPassword(password: string): PasswordHash {
  const salt = randomBytes(SALT_LENGTH);
  const derived = scryptSync(password.normalize('NFKC'), salt, KEY_LENGTH, {
    N,
    r,
    p,
    maxmem: MAX_MEM,
  });
  return {
    algorithm: 'scrypt',
    N,
    r,
    p,
    salt: salt.toString('hex'),
    hash: derived.toString('hex'),
  };
}

/** Constant-time verification, so timing cannot narrow a guess. */
export function verifyPassword(password: string, stored: PasswordHash): boolean {
  if (stored.algorithm !== 'scrypt') return false;
  let derived: Buffer;
  try {
    derived = scryptSync(
      password.normalize('NFKC'),
      Buffer.from(stored.salt, 'hex'),
      KEY_LENGTH,
      {
        N: stored.N,
        r: stored.r,
        p: stored.p,
        maxmem: MAX_MEM,
      },
    );
  } catch {
    return false;
  }
  const expected = Buffer.from(stored.hash, 'hex');
  if (expected.length !== derived.length) return false;
  return timingSafeEqual(derived, expected);
}
