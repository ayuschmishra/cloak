import { createHash } from 'node:crypto';
import type { Policy } from '@cloak/shared';
import { TamperedStateError } from '@cloak/shared';
import { canonicalizePolicy } from './canonical.js';

/**
 * Policy freezing (blueprint §5, design rule R5).
 *
 * Freezing is two things at once:
 *   • `Object.freeze` throughout, so a bug that tries to mutate the live policy
 *     throws in strict mode instead of quietly weakening the session;
 *   • a hash, so a policy that was mutated by some route the type system does not
 *     see — a hand-edited state file, a rogue process — can still be detected.
 *
 * The hash is the load-bearing half. The freeze is the part that catches our own mistakes.
 */

/** Recursively freezes an object graph in place and returns it. */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Object.isFrozen(value)) return value;

  Object.freeze(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}

export function hashPolicy(policy: Policy): string {
  return createHash('sha256').update(canonicalizePolicy(policy), 'utf8').digest('hex');
}

export interface FrozenPolicy {
  readonly policy: Policy;
  readonly policyHash: string;
}

/**
 * Freezes a policy and computes its hash.
 *
 * The input is structurally cloned first, so a caller holding a reference to the
 * original object cannot mutate what ends up in the snapshot.
 */
export function freezePolicy(policy: Policy): FrozenPolicy {
  const clone = structuredClone(policy);
  const frozen = deepFreeze(clone);
  return Object.freeze({ policy: frozen, policyHash: hashPolicy(frozen) });
}

/**
 * Recomputes the hash and throws if it no longer matches.
 *
 * Called on every load from disk and periodically while a session is locked.
 * A mismatch means the policy in memory is not the policy that was committed, so
 * the caller moves to `failed` and keeps restrictions applied (design rule R4).
 */
export function assertPolicyUnmodified(policy: Policy, expectedHash: string): void {
  const actual = hashPolicy(policy);
  if (actual !== expectedHash) {
    throw new TamperedStateError(
      `policy hash mismatch (expected ${expectedHash.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`,
    );
  }
}

/** Non-throwing variant, for health checks that report rather than crash. */
export function isPolicyUnmodified(policy: Policy, expectedHash: string): boolean {
  return hashPolicy(policy) === expectedHash;
}
