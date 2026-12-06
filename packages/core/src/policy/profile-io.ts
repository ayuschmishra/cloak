import { randomUUID } from 'node:crypto';
import {
  CloakError,
  DEFAULT_BREAK_POLICY,
  type Policy,
  type Profile,
} from '@cloak/shared';
import { assertPolicyValid } from './validate.js';

/**
 * Profiles as files (blueprint §3).
 *
 * Exporting is how a profile leaves one machine and arrives on another, and how
 * someone keeps a copy of a rule set they spent an afternoon getting right. The
 * format is plain JSON with a `kind` and a `version` at the top, because a file
 * a person may open in an editor should say what it is on the first line.
 *
 * ## Untrusted on the way in
 *
 * An exported file is a text file, which means an imported one is arbitrary input
 * that will be used to lock down a machine. So `importProfile` re-runs the same
 * validation a hand-built policy goes through, fills in anything a file from an
 * older version is missing, and drops anything a file from an older version has
 * too much of. Skipping that would make "import this profile" the shortest path
 * to a policy shaped however the file's author liked.
 *
 * The exit is no longer among the things a file could get wrong, which is worth
 * stating because it used to be the main thing: an export could once name its own
 * emergency hold, so an import was a way to arrive at a session that took two
 * hours to leave. The 48-hour reset is not in the policy at all (design rule R9),
 * so no file can say anything about it.
 */

export const PROFILE_FILE_KIND = 'cloak.profile';
export const PROFILE_FILE_VERSION = 1 as const;

export interface ProfileFile {
  readonly kind: typeof PROFILE_FILE_KIND;
  readonly version: typeof PROFILE_FILE_VERSION;
  readonly exportedAtWallClock: number;
  readonly profile: Profile;
}

/**
 * Serialises a profile to the text that goes in a `.cloak.json` file.
 *
 * `builtIn` is written as false whatever the profile says. Only the four seeded
 * profiles are undeletable, and that is a property of *this* install rather than
 * of the rules — a copy of Study that arrives from a friend is an ordinary
 * profile you may throw away. Normalising on the way *out* rather than on the way
 * in is what keeps export→import an exact round trip: if the import had to
 * correct the flag, the two would differ by one field for ever.
 */
export function exportProfile(profile: Profile, nowWallClock: number): string {
  const file: ProfileFile = {
    kind: PROFILE_FILE_KIND,
    version: PROFILE_FILE_VERSION,
    exportedAtWallClock: nowWallClock,
    profile: { ...profile, builtIn: false },
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Reads one back.
 *
 * Returns the profile exactly as exported, id included, so the round trip is
 * lossless and testable as an equality. What to do about an id that already
 * exists is the caller's decision, not the codec's — see `asCopyOf`.
 */
export function importProfile(text: string): Profile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CloakError('E_BAD_PROFILE_FILE', 'That file is not valid JSON.');
  }
  if (parsed === null || typeof parsed !== 'object') {
    throw new CloakError('E_BAD_PROFILE_FILE', 'That file is not a Cloak profile.');
  }
  const file = parsed as Record<string, unknown>;
  if (file['kind'] !== PROFILE_FILE_KIND) {
    throw new CloakError(
      'E_BAD_PROFILE_FILE',
      'That file is not a Cloak profile export.',
    );
  }
  if (file['version'] !== PROFILE_FILE_VERSION) {
    throw new CloakError(
      'E_BAD_PROFILE_FILE',
      `This export was made by a different version of Cloak (format ${String(file['version'])}).`,
    );
  }
  const raw = file['profile'];
  if (raw === null || typeof raw !== 'object') {
    throw new CloakError('E_BAD_PROFILE_FILE', 'That export contains no profile.');
  }

  const profile = normaliseProfile(raw as Record<string, unknown>);
  // The same gate a policy built in-process goes through. An import must not be
  // a way round it.
  assertPolicyValid(profile.policy);
  return profile;
}

/**
 * A copy under a fresh id, for duplicating and for an import that collides.
 *
 * `builtIn` is dropped: only the four seeded profiles are undeletable, and a copy
 * of one is an ordinary profile the user may throw away.
 */
export function asCopyOf(profile: Profile, name: string, nowWallClock: number): Profile {
  return {
    ...profile,
    id: randomUUID(),
    name,
    builtIn: false,
    createdAtWallClock: nowWallClock,
    updatedAtWallClock: nowWallClock,
  };
}

/** A name that does not collide with anything already there: "Study (2)". */
export function uniqueName(base: string, taken: readonly string[]): string {
  const existing = new Set(taken);
  if (!existing.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} (${String(n)})`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${base} (${randomUUID().slice(0, 8)})`;
}

/**
 * Fills in whatever an older export is missing, and removes what it should not
 * have.
 *
 * The fields that matter on the way in are the ones added since: `breaks` did not
 * exist before phase 4.5, and an export from then would otherwise produce a
 * policy whose break rules are `undefined` — which reads as "no limits" to
 * anything that does not check, and is exactly the kind of gap a file format
 * grows.
 *
 * `emergency` is the mirror image: it existed until phase 8.4 and does not now.
 * Spreading `policy` would carry it straight through into a live `Policy`, where
 * it would be a field nothing reads but `hashPolicy` still hashes — so the same
 * rules imported from a file and built in-process would produce different
 * `policyHash` values, and the seal check in `session-store.ts` would call one of
 * them modified. Deleting it costs a line and keeps the two identical.
 */
function normaliseProfile(raw: Record<string, unknown>): Profile {
  const policyRaw = raw['policy'];
  if (policyRaw === null || typeof policyRaw !== 'object') {
    throw new CloakError('E_BAD_PROFILE_FILE', 'That profile has no rules in it.');
  }
  const { emergency: _retired, ...policy } = policyRaw as Record<string, unknown>;
  const normalisedPolicy = {
    ...policy,
    breaks: { ...DEFAULT_BREAK_POLICY, ...(policy['breaks'] as object | undefined) },
  } as unknown as Policy;

  return {
    id: typeof raw['id'] === 'string' ? raw['id'] : randomUUID(),
    name: typeof raw['name'] === 'string' ? raw['name'] : 'Imported profile',
    icon: typeof raw['icon'] === 'string' ? raw['icon'] : 'shield',
    accent: typeof raw['accent'] === 'string' ? raw['accent'] : 'blue',
    description: typeof raw['description'] === 'string' ? raw['description'] : '',
    policy: normalisedPolicy,
    createdAtWallClock:
      typeof raw['createdAtWallClock'] === 'number' ? raw['createdAtWallClock'] : 0,
    updatedAtWallClock:
      typeof raw['updatedAtWallClock'] === 'number' ? raw['updatedAtWallClock'] : 0,
    // Never trusted from a file, even though `exportProfile` already writes it
    // false: an import could otherwise mark itself undeletable by hand-editing
    // one word, and the only way to remove it would be editing config.json.
    builtIn: false,
  };
}
