import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { TamperedStateError } from '@cloak/shared';
import { canonicalize } from '../policy/canonical.js';

/**
 * Integrity sealing for persisted state.
 *
 * The threat is narrow and specific: the user, mid-session, opens the state file
 * in Notepad and edits `plannedEndWallClock` to five minutes from now. The seal
 * makes that edit detectable. It is *not* encryption and does not pretend to be —
 * an administrator can always read the file, and hiding a focus tool's own state
 * from its owner would be the wrong instinct anyway (design rule R6).
 *
 * The key lives outside the state file, readable only by Administrator. On Windows
 * it is wrapped with DPAPI at install time; see `key-store.ts`.
 */

/**
 * Payload shapes this build can read. The HMAC is computed identically for all
 * three — the version tags the *shape of the payload*, not the hashing method —
 * which is why an older file still verifies against the same key and only its
 * contents need migrating. See `migrate.ts`.
 */
export type SealVersion = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface Sealed<T> {
  readonly payload: T;
  /** HMAC-SHA256 over the canonical serialisation of `payload`. */
  readonly seal: string;
  /** Format version, so a future change can migrate rather than read garbage. */
  readonly sealVersion: SealVersion;
}

/**
 * The version written by this build.
 *
 * v1 → v2 is the retirement of the emergency unlock: a v2 policy has no
 * `emergency` field. v2 → v3 is parity plan phase 10: a v3 policy has `lock`,
 * naming which of the five lock types governs its stop code — see
 * `types/lock.ts`. v3 → v4 is parity plan phase 11: a v4 policy's
 * `websites` has `urlRules`, the extension-only URL/path/keyword patterns —
 * see `types/policy.ts`. v4 → v5 is parity plan phase 12b: a v5 policy's
 * `breaks` has `spec` and `gate` instead of `earnRatio`/`totalBudgetMs` at
 * the top level — see `types/breaks.ts`. v5 → v6 is parity plan phase 15: a
 * v6 policy's `apps` has `blockAction` and `windowTitles` — see
 * `types/policy.ts`. v6 → v7 gives a `schedule` lock an explicit `leadMs` —
 * how far before the block its door closes, Cold Turkey's 15-minutes-to-a-day
 * choice — where it used to be a fixed 24 hours; see `types/lock.ts`. Every
 * bump exists for the same reason: a file from an older build must be
 * *recognised as older* and migrated, instead of being read as the current
 * shape and then hashed to something that no longer matches.
 */
export const SEAL_VERSION = 7 as const;

export function isKnownSealVersion(value: unknown): value is SealVersion {
  return (
    value === 1 ||
    value === 2 ||
    value === 3 ||
    value === 4 ||
    value === 5 ||
    value === 6 ||
    value === 7
  );
}

export function generateSealKey(): Buffer {
  return randomBytes(32);
}

export function computeSeal(payload: unknown, key: Buffer): string {
  return createHmac('sha256', key).update(canonicalize(payload), 'utf8').digest('hex');
}

export function seal<T>(payload: T, key: Buffer): Sealed<T> {
  return { payload, seal: computeSeal(payload, key), sealVersion: SEAL_VERSION };
}

/** Constant-time comparison, so a wrong seal leaks nothing about the right one. */
function sealsMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verifies the HMAC of any version this build knows.
 *
 * Accepting v1 here is not a weakening: the seal proves the payload is the one
 * Cloak wrote, and that is just as true of a file written by an older build. What
 * changes between versions is the shape of what was written, which is a migration
 * question rather than an integrity one.
 */
export function verifySeal<T>(sealed: Sealed<T>, key: Buffer): boolean {
  if (!isKnownSealVersion(sealed.sealVersion)) return false;
  return sealsMatch(sealed.seal, computeSeal(sealed.payload, key));
}

/**
 * Throws `TamperedStateError` if the seal does not verify.
 *
 * Returns the payload **as it was written**, which for a v1 file is the v1 shape.
 * Anything reading a file that may predate this build wants `readSealed` from
 * `migrate.ts` instead, which migrates the payload before handing it back.
 */
export function unseal<T>(sealed: Sealed<T>, key: Buffer): T {
  if (!verifySeal(sealed, key)) {
    throw new TamperedStateError(
      !isKnownSealVersion(sealed.sealVersion)
        ? `unknown seal version ${String(sealed.sealVersion)}`
        : 'HMAC mismatch — the file was modified outside Cloak',
    );
  }
  return sealed.payload;
}

/** Shape check for data read off disk, which is untrusted until proven otherwise. */
export function isSealedShape(value: unknown): value is Sealed<unknown> {
  if (value === null || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    'payload' in v &&
    typeof v['seal'] === 'string' &&
    typeof v['sealVersion'] === 'number'
  );
}
