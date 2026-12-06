import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_BREAK_POLICY, type Profile } from '@cloak/shared';
import {
  PROFILE_FILE_KIND,
  asCopyOf,
  exportProfile,
  importProfile,
  uniqueName,
} from './profile-io.js';
import { BUILT_IN_PROFILES, STUDY_POLICY, seedProfiles } from './defaults.js';
import { hashPolicy } from './freeze.js';
import { ConfigStore, EMPTY_CONFIG } from '../store/config-store.js';
import { generateSealKey, seal } from '../store/seal.js';

const NOW = 1_700_000_000_000;
const study = (): Profile => seedProfiles(NOW)[0] as Profile;

describe('export and import', () => {
  it('round-trips a profile identically', () => {
    // The exit test for this phase. Anything lost here is a rule someone spent an
    // afternoon on that quietly does not survive the trip to another machine.
    const original = { ...study(), builtIn: false };
    expect(importProfile(exportProfile(original, NOW))).toEqual(original);
  });

  it('round-trips every built-in', () => {
    for (const seed of BUILT_IN_PROFILES) {
      const profile: Profile = {
        ...seed,
        createdAtWallClock: NOW,
        updatedAtWallClock: NOW,
        builtIn: false,
      };
      expect(importProfile(exportProfile(profile, NOW))).toEqual(profile);
    }
  });

  it('writes a file that says what it is on the first line', () => {
    const text = exportProfile(study(), NOW);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    expect(parsed['kind']).toBe(PROFILE_FILE_KIND);
    expect(parsed['version']).toBe(1);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('never lets an export claim to be built in', () => {
    // Only the four seeded profiles are undeletable, and that is a fact about
    // this install rather than about the rules. Normalising on the way out is
    // also what keeps the round trip exact.
    const exported = exportProfile(study(), NOW);
    expect(study().builtIn).toBe(true);
    expect(importProfile(exported).builtIn).toBe(false);
  });

  it('refuses a file that claims to be built in by hand', () => {
    const text = JSON.stringify({
      kind: PROFILE_FILE_KIND,
      version: 1,
      exportedAtWallClock: NOW,
      profile: { ...study(), builtIn: true },
    });
    expect(importProfile(text).builtIn).toBe(false);
  });

  it('rejects anything that is not a Cloak profile', () => {
    for (const [text, message] of [
      ['not json at all', /not valid JSON/],
      ['[]', /not a Cloak profile/],
      ['{"kind":"something.else"}', /not a Cloak profile export/],
      ['{"kind":"cloak.profile","version":99}', /different version/],
      ['{"kind":"cloak.profile","version":1}', /contains no profile/],
      ['{"kind":"cloak.profile","version":1,"profile":{}}', /no rules in it/],
    ] as const) {
      expect(() => importProfile(text)).toThrow(message);
    }
  });

  it('runs an imported policy through the same validator a built one goes through', () => {
    // An import is arbitrary text that will be used to lock down a machine. If it
    // skipped validation, "import this profile" would be the shortest route to an
    // incoherent lockdown — a strict session that blocks nothing by default.
    const text = JSON.stringify({
      kind: PROFILE_FILE_KIND,
      version: 1,
      exportedAtWallClock: NOW,
      profile: {
        ...study(),
        policy: {
          ...STUDY_POLICY,
          lockdown: 'strict',
          websites: { ...STUDY_POLICY.websites, defaultAction: 'allow' },
        },
      },
    });
    expect(() => importProfile(text)).toThrow(/defaultAction/);
  });

  it('strips an emergency block instead of carrying it through', () => {
    /*
     * Every export written before phase 8.4 has one. Spreading it through would
     * be the quiet kind of bug: `hashPolicy` canonicalizes whatever fields are
     * present, so an imported policy carrying a retired field would hash
     * differently from the identical policy built in process — and the seal
     * check in `session-store.ts` would then call one of them modified, mid
     * session, in a locked state. See `profile-io.ts`.
     */
    const text = JSON.stringify({
      kind: PROFILE_FILE_KIND,
      version: 1,
      exportedAtWallClock: NOW,
      profile: {
        ...study(),
        policy: {
          ...STUDY_POLICY,
          emergency: { available: true, holdSeconds: 60, requirePassword: false },
        },
      },
    });
    const imported = importProfile(text);
    expect(imported.policy).not.toHaveProperty('emergency');
    expect(hashPolicy(imported.policy)).toBe(hashPolicy(STUDY_POLICY));
  });

  it('fills in rules a file from an older version does not have', () => {
    // An export made before phase 4.5 has no `breaks`. Left undefined it reads as
    // "no limits" to anything that does not check, which is how a file format
    // grows a hole.
    const { breaks: _dropped, ...olderPolicy } = STUDY_POLICY;
    const text = JSON.stringify({
      kind: PROFILE_FILE_KIND,
      version: 1,
      exportedAtWallClock: NOW,
      profile: { ...study(), policy: olderPolicy },
    });
    expect(importProfile(text).policy.breaks).toEqual(DEFAULT_BREAK_POLICY);
  });

  it('survives a profile missing every optional field', () => {
    const text = JSON.stringify({
      kind: PROFILE_FILE_KIND,
      version: 1,
      exportedAtWallClock: NOW,
      profile: { policy: STUDY_POLICY },
    });
    const imported = importProfile(text);
    expect(imported.name).toBe('Imported profile');
    expect(imported.id).toMatch(/[0-9a-f-]{36}/);
  });
});

describe('copies', () => {
  it('gets a fresh id and is deletable', () => {
    const copy = asCopyOf(study(), 'Study (2)', NOW + 1000);
    expect(copy.id).not.toBe(study().id);
    expect(copy.builtIn).toBe(false);
    expect(copy.policy).toEqual(study().policy);
    expect(copy.updatedAtWallClock).toBe(NOW + 1000);
  });

  it('names itself out of the way of what is already there', () => {
    expect(uniqueName('Study', [])).toBe('Study');
    expect(uniqueName('Study', ['Study'])).toBe('Study (2)');
    expect(uniqueName('Study', ['Study', 'Study (2)'])).toBe('Study (3)');
  });
});

describe('the config store', () => {
  let dir: string;
  let key: Buffer;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cloak-config-'));
    key = generateSealKey();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('round-trips profiles, schedules and the scheduler record', () => {
    const store = new ConfigStore(dir, key);
    const config = {
      ...EMPTY_CONFIG,
      profiles: seedProfiles(NOW),
      schedules: [
        {
          id: 'sch-1',
          enabled: true,
          profileId: 'builtin-study',
          daysOfWeek: [1, 2, 3, 4, 5],
          startMinuteOfDay: 540,
          endMinuteOfDay: 720,
          date: null,
          label: 'Morning study',
        },
      ],
      handledOccurrences: ['sch-1@2026-09-07'],
    };
    store.save(config);

    const loaded = new ConfigStore(dir, key).load();
    expect(loaded.problem).toBeNull();
    expect(loaded.fresh).toBe(false);
    expect(loaded.config).toEqual(config);
  });

  it('reports a first run so the caller seeds', () => {
    expect(new ConfigStore(dir, key).load()).toMatchObject({
      fresh: true,
      problem: null,
    });
  });

  it('treats a damaged file as a first run rather than a dead install', () => {
    // An application with no profiles cannot start a session at all. Refusing to
    // load would turn a truncated write into an installation that does nothing.
    const store = new ConfigStore(dir, key);
    store.save({ ...EMPTY_CONFIG, profiles: seedProfiles(NOW) });
    writeFileSync(store.path, '{ half a fi', 'utf8');

    const loaded = new ConfigStore(dir, key).load();
    expect(loaded.fresh).toBe(true);
    expect(loaded.problem).toMatch(/not valid JSON/);
    expect(loaded.config.profiles).toEqual([]);
  });

  it('refuses a config file sealed with someone else s key', () => {
    const store = new ConfigStore(dir, key);
    const forged = seal(
      { ...EMPTY_CONFIG, profiles: seedProfiles(NOW) },
      generateSealKey(),
    );
    writeFileSync(store.path, JSON.stringify(forged), 'utf8');
    const loaded = new ConfigStore(dir, key).load();
    expect(loaded.fresh).toBe(true);
    expect(loaded.problem).toMatch(/HMAC mismatch/);
    expect(loaded.config.profiles).toEqual([]);
  });

  it('drops one malformed profile rather than the whole list', () => {
    const store = new ConfigStore(dir, key);
    const payload = {
      ...EMPTY_CONFIG,
      profiles: [...seedProfiles(NOW), { id: 'broken' }],
      handledOccurrences: ['ok', 42],
    };
    writeFileSync(store.path, JSON.stringify(seal(payload, key)), 'utf8');

    const loaded = new ConfigStore(dir, key).load();
    expect(loaded.problem).toBeNull();
    expect(loaded.config.profiles).toHaveLength(4);
    expect(loaded.config.handledOccurrences).toEqual(['ok']);
  });

  describe('the sign-in autostart (batch 4)', () => {
    const autostart = {
      enabled: true,
      profileId: 'builtin-study',
      durationMs: 90 * 60_000,
      daysOfWeek: [1, 2, 3, 4, 5],
      onWake: true,
    };

    it('round-trips it', () => {
      const store = new ConfigStore(dir, key);
      const config = {
        ...EMPTY_CONFIG,
        profiles: seedProfiles(NOW),
        signInAutostart: autostart,
      };
      store.save(config);
      expect(new ConfigStore(dir, key).load().config).toEqual(config);
    });

    it('reads a file from before it existed as simply not set', () => {
      const store = new ConfigStore(dir, key);
      store.save({ ...EMPTY_CONFIG, profiles: seedProfiles(NOW) });
      const loaded = new ConfigStore(dir, key).load();
      expect(loaded.problem).toBeNull();
      expect(loaded.config.signInAutostart).toBeUndefined();
    });

    it('drops a malformed one — reading as off — and keeps everything else', () => {
      const store = new ConfigStore(dir, key);
      const payload = {
        ...EMPTY_CONFIG,
        profiles: seedProfiles(NOW),
        signInAutostart: { ...autostart, enabled: 'sometimes' },
      };
      writeFileSync(store.path, JSON.stringify(seal(payload, key)), 'utf8');
      const loaded = new ConfigStore(dir, key).load();
      expect(loaded.problem).toBeNull();
      expect(loaded.config.profiles).toHaveLength(4);
      expect(loaded.config.signInAutostart).toBeUndefined();
    });
  });
});
