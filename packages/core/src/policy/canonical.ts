import type { Policy } from '@cloak/shared';

/**
 * Canonical serialisation of a policy.
 *
 * Two policies that permit exactly the same things must produce the same string,
 * regardless of key order or the order the user happened to type their allowlist in.
 * The hash of this string is what proves, later in the session, that the policy
 * being enforced is still the policy that was committed.
 */
export function canonicalize(value: unknown): string {
  return JSON.stringify(canonicalValue(value));
}

function canonicalValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    const mapped = value.map(canonicalValue);
    // Rule lists are sets in meaning, so order must not change the hash.
    // Non-string arrays keep their order, since order may be meaningful there.
    if (mapped.every((v) => typeof v === 'string')) {
      return [...new Set(mapped)].sort();
    }
    return mapped;
  }

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) out[k] = canonicalValue(v);
  return out;
}

/** Convenience wrapper that makes the intent obvious at call sites. */
export function canonicalizePolicy(policy: Policy): string {
  return canonicalize(policy);
}
