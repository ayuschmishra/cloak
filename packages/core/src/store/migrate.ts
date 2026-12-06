import { LEAD_MAX_MS, TamperedStateError, type SessionState } from '@cloak/shared';
import { hashPolicy } from '../policy/freeze.js';
import {
  SEAL_VERSION,
  isKnownSealVersion,
  isSealedShape,
  verifySeal,
  type SealVersion,
} from './seal.js';

/**
 * Reading state written by an older build.
 *
 * Phase 8 retires the emergency unlock, and `EmergencyConfig` is a required field
 * of `Policy`. Every profile, every sealed session snapshot and every export on
 * disk was written with it. This is the file that lets those keep working.
 *
 * ## What actually breaks, which is not what it looks like
 *
 * The obvious worry is the seal: `canonicalize` hashes the whole policy, so
 * surely removing a field invalidates every stored HMAC? It does not. The seal is
 * computed over the payload *as stored*, and a v1 file's payload still contains
 * `emergency` — deleting a TypeScript field changes no bytes on disk. A v1 file
 * verifies against the same key exactly as it always did. Verified directly
 * before this was written, rather than assumed.
 *
 * The thing that really breaks is `policyHash` (`policy/freeze.ts`), and it
 * breaks one step later. A snapshot stores the hash of its policy *including*
 * `emergency`. Nothing recomputes that hash while the loaded object still carries
 * the field — the property survives at runtime even once the type forgets it, so
 * the hash still matches. But the moment anything rebuilds or normalises a loaded
 * policy — an import, a future normaliser, a re-freeze — the field vanishes, the
 * recomputed hash differs, and `isPolicyUnmodified` reports a policy that does not
 * match its own hash. In a live locked session that is `decideRecovery` → `failed`,
 * which under design rule R4 keeps every restriction applied. The user's only way
 * out would be the 48-hour reset: a migration bug that costs somebody two days.
 *
 * So the migration's job is to leave **one shape on disk**, not two:
 *
 *   1. strip `emergency` from every policy in the payload, and
 *   2. recompute any `policyHash` sitting beside one of those policies.
 *
 * Step 2 is the load-bearing half, and it is the half that is easy to forget —
 * stripping without rehashing produces exactly the mismatch described above,
 * on purpose instead of by accident.
 *
 * ## Why a version bump and not a silent read
 *
 * Because "has no `emergency` field" is indistinguishable from "was written by a
 * build that had no `emergency` field", and the two want opposite treatment: the
 * first is a hand-edited file, the second is ordinary old data. The version says
 * which, so a v2 payload is never rehashed and a v1 one always is.
 */

export interface SealedRead<T> {
  readonly payload: T;
  /** The version the file was written at. */
  readonly fromVersion: SealVersion;
  /** True when the payload was rewritten on the way in. */
  readonly migrated: boolean;
}

/**
 * Verifies a sealed file and migrates its payload to the current shape.
 *
 * Throws `TamperedStateError` for an unknown version or a failed HMAC, so every
 * existing caller's error handling still applies unchanged. A caller that has
 * already shape-checked with `isSealedShape` loses nothing by the recheck here.
 */
export function readSealed<T>(parsed: unknown, key: Buffer): SealedRead<T> {
  if (!isSealedShape(parsed)) {
    throw new TamperedStateError('missing its integrity seal');
  }
  if (!isKnownSealVersion(parsed.sealVersion)) {
    throw new TamperedStateError(`unknown seal version ${String(parsed.sealVersion)}`);
  }
  if (!verifySeal(parsed, key)) {
    throw new TamperedStateError('HMAC mismatch — the file was modified outside Cloak');
  }

  const fromVersion = parsed.sealVersion;
  if (fromVersion === SEAL_VERSION) {
    return { payload: parsed.payload as T, fromVersion, migrated: false };
  }
  // Chained rather than a single jump to current: a v1 payload needs all three
  // steps run in order (emergency stripped, then lock backfilled, then
  // urlRules backfilled onto the policy each prior step leaves behind), and a
  // v2 or v3 payload needs only the steps after its own version.
  let payload: unknown = parsed.payload;
  if (fromVersion === 1) payload = migrateV1ToV2(payload);
  if (fromVersion <= 2) payload = migrateV2ToV3(payload);
  if (fromVersion <= 3) payload = migrateV3ToV4(payload);
  if (fromVersion <= 4) payload = migrateV4ToV5(payload);
  if (fromVersion <= 5) payload = migrateV5ToV6(payload);
  if (fromVersion <= 6) payload = migrateV6ToV7(payload);
  return { payload: payload as T, fromVersion, migrated: true };
}

/**
 * The v1 → v2 payload transform.
 *
 * Pure, and idempotent: running it on an already-migrated payload changes
 * nothing, so a double migration cannot corrupt anything.
 *
 * ## It was identity until phase 8.4, deliberately
 *
 * `stripEmergencyFromPolicies` was written, tested and left switched off for a
 * step, because it could not be turned on while anything still *read*
 * `policy.emergency`: `validate.ts` dereferenced `emergency.available` and the
 * emergency unlock read `holdSeconds` off the frozen snapshot. Stripping the
 * field out from under those readers would have made a migrated v1 session throw
 * on a property of `undefined` — the migration becoming the bug it exists to
 * prevent.
 *
 * Step 8.3 landed the version bump alone, so v1 files were recognised and
 * re-sealed at v2 rather than read as the current shape. Step 8.4 deleted the
 * last reader, which is what this one line was waiting for.
 *
 * `sessionState` is *not* normalised here, and that is not an omission — see
 * {@link retiredSessionState} below for why it cannot be.
 */
export function migrateV1ToV2(payload: unknown): unknown {
  return stripEmergencyFromPolicies(payload);
}

/**
 * The v2 → v3 payload transform (parity plan phase 10).
 *
 * Pure and idempotent, like its predecessor. Adds `lock: { kind: 'password' }`
 * to any policy that does not already have a `lock` — which for a genuine v2
 * file is every policy in it, since `lock` did not exist yet. `'password'` is
 * not a guess at what the profile "should" mean; it is what every policy
 * already meant before there was a choice, since a coded stop was the only
 * behaviour Cloak had.
 *
 * This one did not need the wait-a-step treatment `migrateV1ToV2` did:
 * nothing in this build reads `policy.lock` without going through
 * `canAttemptStop`, which every call site added alongside it in the same
 * change, so there was never a reader of a field that was not there yet.
 */
export function migrateV2ToV3(payload: unknown): unknown {
  return addLockToPolicies(payload);
}

/**
 * The v3 → v4 payload transform (parity plan phase 11).
 *
 * Pure and idempotent, like its predecessors. Adds `urlRules: []` to any
 * `policy.websites` that does not already have one — every v3 policy, since
 * the field did not exist yet. An empty list is not a guess at intent: it is
 * the extension enforcing exactly the `allow`/`deny` rules that policy already
 * had, with no additional URL/path/keyword pattern in effect, which is exactly
 * what a v3 policy meant before there was a way to say more.
 *
 * Same non-issue as `migrateV2ToV3`: nothing in this build reads
 * `policy.websites.urlRules` without going through `CompiledWebsiteRules`,
 * which shipped in the same change, so there is no reader of a field that
 * predates it.
 */
export function migrateV3ToV4(payload: unknown): unknown {
  return addUrlRulesToPolicies(payload);
}

/**
 * The v4 → v5 payload transform (parity plan phase 12b).
 *
 * Pure and idempotent, like its predecessors. Every v4 `policy.breaks` has
 * `earnRatio` and `totalBudgetMs` sitting directly on it, because `'accrual'`
 * (the only break type that has ever existed) was the only shape `BreakPolicy`
 * could take. This nests those two fields under `spec: { kind: 'accrual',
 * earnRatio, totalBudgetMs }` and adds `gate: { kind: 'none' }` — exactly
 * what a v4 policy already meant, restated in the shape a policy that chooses
 * one of the other four break types (or a start gate) now needs to be told
 * apart from. See `types/breaks.ts`.
 *
 * Same non-issue as `migrateV2ToV3`/`migrateV3ToV4`: nothing in this build
 * reads `policy.breaks.earnRatio`/`totalBudgetMs` directly any more — every
 * reader goes through `policy.breaks.spec`, which shipped in the same
 * change — so there is no reader of a shape that predates this migration.
 */
export function migrateV4ToV5(payload: unknown): unknown {
  return restructureBreaksInPolicies(payload);
}

/**
 * The v5 → v6 payload transform (parity plan phase 15).
 *
 * Pure and idempotent, like its predecessors. Adds `blockAction:
 * 'force-close'` and `windowTitles: []` to any `policy.apps` that does not
 * already have them — every v5 policy, since neither existed yet.
 * `'force-close'` is exactly what a v5 policy meant: closing a blocked app was
 * the only behaviour Cloak had, so it is restated, not guessed. An empty
 * `windowTitles` adds no new blocking.
 *
 * Same non-issue as the earlier bumps: nothing in this build reads
 * `apps.blockAction` or `apps.windowTitles` without them having shipped in the
 * same change, so there is no reader of a field that predates this migration.
 */
export function migrateV5ToV6(payload: unknown): unknown {
  return addAppFieldsToPolicies(payload);
}

export function migrateV6ToV7(payload: unknown): unknown {
  return addScheduleLeadToPolicies(payload);
}

/**
 * Session states an older build could have persisted, and what they read as now.
 *
 * Exactly one: `unlocking`, the state a session sat in while an emergency hold
 * was running. It reads as `locked`, which is both the truth — an emergency hold
 * never lifted a single restriction, it only counted down beside them — and the
 * fail-closed direction design rule R4 asks for. Reading it as `idle` would tell
 * a machine with a live hosts file and live firewall rules that no session
 * exists, and nothing would ever come back to undo them.
 *
 * `SessionRecord.outcome` is the other place a retired name survives, and it is
 * handled the opposite way: `'emergency-unlocked'` stays readable forever,
 * because history is a record of what happened and rewriting it would be a lie.
 * A *state* is a live claim about the machine right now, so it has to be
 * translated; an *outcome* is a past-tense fact, so it is preserved.
 */
const RETIRED_SESSION_STATES: Readonly<Record<string, SessionState>> = Object.freeze({
  unlocking: 'locked',
});

/**
 * Translates a persisted session state, or returns null if it needs no change.
 *
 * ## Why this is a separate function and not part of migrateV1ToV2
 *
 * Because the seal version cannot be trusted to identify the payloads that need
 * it. Step 8.3 bumped `SEAL_VERSION` to 2 and re-sealed every file it read,
 * which means a session that was `unlocking` at the moment of that upgrade is
 * now sitting inside a **v2** payload — past the version check, and so past
 * `migrateV1ToV2` entirely. Version-gated migration is the right tool for a
 * field whose absence is ambiguous, and the wrong tool for a value that a
 * previous migration has already carried forward.
 *
 * So `session-store.ts` applies this on every load regardless of version. The
 * cost is one string comparison per load. The cost of not doing it is a
 * `TypeError`: `TRANSITIONS['unlocking']` is `undefined` since 8.4 and
 * `isPersistedState` only checks that `sessionState` is a string, so the first
 * `dispatch` would read a property of undefined and take the service down —
 * during recovery, on a locked machine, in the one code path whose whole job is
 * to be more reliable than the session it is recovering.
 */
export function retiredSessionState(value: string): SessionState | null {
  return RETIRED_SESSION_STATES[value] ?? null;
}

/**
 * Removes `emergency` from every policy in a payload and rehashes what needs it.
 *
 * Targeted rather than a blind deep walk over anything named `emergency`. The
 * field is only ever reached through a `policy` object, and there are exactly
 * three carriers of one:
 *
 *   - `PersistedConfig.profiles[].policy`     (config.json)
 *   - `PersistedState.snapshot.policy`        (state.json, beside `policyHash`)
 *   - `ProfileFile.profile.policy`            (an exported .cloak.json)
 *
 * All three are "an object with a `policy` property", optionally with a
 * `policyHash` beside it, which is what this recognises. A field called
 * `emergency` anywhere else in the payload is left alone — guessing at those
 * would be how a migration eats data it was never asked to touch.
 */
export function stripEmergencyFromPolicies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripEmergencyFromPolicies);
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    out[key] = stripEmergencyFromPolicies(child);
  }

  const policy = out['policy'];
  if (policy !== null && typeof policy === 'object' && 'emergency' in policy) {
    const { emergency: _retired, ...rest } = policy as Record<string, unknown>;
    out['policy'] = rest;
    // Rehash only where a hash is actually stored. A profile has no hash — its
    // policy is not what a session enforces — and inventing one would put a
    // field on disk that no reader expects.
    if (typeof out['policyHash'] === 'string') {
      out['policyHash'] = hashPolicy(rest as never);
    }
  }
  return out;
}

/**
 * Adds `lock: { kind: 'password' }` to every policy in a payload that does
 * not already have one, and rehashes what needs it.
 *
 * The same three carriers as {@link stripEmergencyFromPolicies}, found the
 * same way and rehashed under the same rule — see that function's doc
 * comment for why the walk is targeted rather than a blind deep search.
 */
export function addLockToPolicies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(addLockToPolicies);
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    out[key] = addLockToPolicies(child);
  }

  const policy = out['policy'];
  if (policy !== null && typeof policy === 'object' && !('lock' in policy)) {
    const withLock = {
      ...(policy as Record<string, unknown>),
      lock: { kind: 'password' },
    };
    out['policy'] = withLock;
    if (typeof out['policyHash'] === 'string') {
      out['policyHash'] = hashPolicy(withLock as never);
    }
  }
  return out;
}

/**
 * Adds `websites.urlRules: []` to every policy in a payload whose `websites`
 * does not already have one, and rehashes what needs it.
 *
 * The same three carriers as {@link stripEmergencyFromPolicies}, found the
 * same way and rehashed under the same rule — see that function's doc
 * comment for why the walk is targeted rather than a blind deep search.
 */
export function addUrlRulesToPolicies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(addUrlRulesToPolicies);
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    out[key] = addUrlRulesToPolicies(child);
  }

  const policy = out['policy'];
  if (policy !== null && typeof policy === 'object') {
    const websites = (policy as Record<string, unknown>)['websites'];
    if (websites !== null && typeof websites === 'object' && !('urlRules' in websites)) {
      const withUrlRules = {
        ...(policy as Record<string, unknown>),
        websites: { ...(websites as Record<string, unknown>), urlRules: [] },
      };
      out['policy'] = withUrlRules;
      if (typeof out['policyHash'] === 'string') {
        out['policyHash'] = hashPolicy(withUrlRules as never);
      }
    }
  }
  return out;
}

/**
 * Nests `breaks.earnRatio`/`breaks.totalBudgetMs` under `breaks.spec` and
 * adds `breaks.gate`, for every policy in a payload whose `breaks` does not
 * already have a `spec`, and rehashes what needs it.
 *
 * The same three carriers as {@link stripEmergencyFromPolicies}, found the
 * same way and rehashed under the same rule — see that function's doc
 * comment for why the walk is targeted rather than a blind deep search.
 */
export function restructureBreaksInPolicies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(restructureBreaksInPolicies);
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    out[key] = restructureBreaksInPolicies(child);
  }

  const policy = out['policy'];
  if (policy !== null && typeof policy === 'object') {
    const breaks = (policy as Record<string, unknown>)['breaks'];
    if (breaks !== null && typeof breaks === 'object' && !('spec' in breaks)) {
      const b = breaks as Record<string, unknown>;
      const { earnRatio: _earnRatio, totalBudgetMs: _totalBudgetMs, ...restOfBreaks } = b;
      const withSpec = {
        ...restOfBreaks,
        spec: {
          kind: 'accrual',
          earnRatio: typeof b['earnRatio'] === 'number' ? b['earnRatio'] : 0.2,
          totalBudgetMs:
            typeof b['totalBudgetMs'] === 'number' ? b['totalBudgetMs'] : 60 * 60_000,
        },
        gate: { kind: 'none' },
      };
      const withBreaks = { ...(policy as Record<string, unknown>), breaks: withSpec };
      out['policy'] = withBreaks;
      if (typeof out['policyHash'] === 'string') {
        out['policyHash'] = hashPolicy(withBreaks as never);
      }
    }
  }
  return out;
}

/**
 * Adds `apps.blockAction: 'force-close'` and `apps.windowTitles: []` to every
 * policy in a payload whose `apps` lacks them, and rehashes what needs it.
 *
 * The same three carriers as {@link stripEmergencyFromPolicies}, found the
 * same way and rehashed under the same rule — see that function's doc comment
 * for why the walk is targeted rather than a blind deep search.
 */
export function addAppFieldsToPolicies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(addAppFieldsToPolicies);
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    out[key] = addAppFieldsToPolicies(child);
  }

  const policy = out['policy'];
  if (policy !== null && typeof policy === 'object') {
    const apps = (policy as Record<string, unknown>)['apps'];
    if (
      apps !== null &&
      typeof apps === 'object' &&
      (!('blockAction' in apps) || !('windowTitles' in apps))
    ) {
      const a = apps as Record<string, unknown>;
      const withApps = {
        ...(policy as Record<string, unknown>),
        apps: {
          ...a,
          blockAction: 'blockAction' in a ? a['blockAction'] : 'force-close',
          windowTitles: 'windowTitles' in a ? a['windowTitles'] : [],
        },
      };
      out['policy'] = withApps;
      if (typeof out['policyHash'] === 'string') {
        out['policyHash'] = hashPolicy(withApps as never);
      }
    }
  }
  return out;
}

/**
 * Gives every `schedule` lock an explicit `leadMs` of {@link LEAD_MAX_MS} (24
 * hours) when it has none, and rehashes what needs it.
 *
 * The lead used to be a fixed 24 hours baked into `canAttemptStop`, so backfilling
 * exactly that value preserves the old behaviour for any policy sealed before the
 * field existed. Only a `schedule` lock carries the field — a `password`, `timer`,
 * `delay` or `timeRange` lock is left untouched. Same three policy carriers as
 * {@link stripEmergencyFromPolicies}, found and rehashed the same way.
 */
export function addScheduleLeadToPolicies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(addScheduleLeadToPolicies);
  if (value === null || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    out[key] = addScheduleLeadToPolicies(child);
  }

  const policy = out['policy'];
  if (policy !== null && typeof policy === 'object') {
    const lock = (policy as Record<string, unknown>)['lock'];
    if (
      lock !== null &&
      typeof lock === 'object' &&
      (lock as Record<string, unknown>)['kind'] === 'schedule' &&
      !('leadMs' in lock)
    ) {
      const withLead = {
        ...(policy as Record<string, unknown>),
        lock: { ...(lock as Record<string, unknown>), leadMs: LEAD_MAX_MS },
      };
      out['policy'] = withLead;
      if (typeof out['policyHash'] === 'string') {
        out['policyHash'] = hashPolicy(withLead as never);
      }
    }
  }
  return out;
}
