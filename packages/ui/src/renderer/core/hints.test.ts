import { describe, expect, it } from 'vitest';
import type { CoreState, Profile, ScheduleRule } from '@cloak/shared';
import { FakeCore } from './FakeCore.js';
import { DEFAULT_PREFERENCES, parsePreferences } from './preferences.js';
import {
  EXTENSION_FRESH_MS,
  dashboardHints,
  extensionStatus,
  scheduleNeverFires,
} from './hints.js';

const core = new FakeCore();
const idle = core.state();
const profiles: readonly Profile[] = await core.request('profiles.list', undefined);
const strictId = profiles.find((p) => p.policy.lockdown === 'strict')!.id;
const lightId = profiles.find((p) => p.policy.lockdown === 'light')!.id;

/** Undefined means an older service that sends no `extension` field at all. */
const withExtension = (state: CoreState, ext: CoreState['extension']): CoreState => {
  const { extension: _omitted, ...rest } = state;
  return ext === undefined ? rest : { ...rest, extension: ext };
};

const rule = (over: Partial<ScheduleRule> = {}): ScheduleRule => ({
  id: 'r1',
  enabled: true,
  profileId: strictId,
  daysOfWeek: [1, 2, 3, 4, 5],
  startMinuteOfDay: 9 * 60,
  endMinuteOfDay: 11 * 60,
  date: null,
  label: 'Morning focus',
  ...over,
});

const hints = (over: {
  state?: CoreState;
  schedules?: readonly ScheduleRule[];
  enabled?: typeof DEFAULT_PREFERENCES.hints;
}) =>
  dashboardHints({
    state: over.state ?? idle,
    schedules: over.schedules ?? [],
    profiles,
    enabled: over.enabled ?? DEFAULT_PREFERENCES.hints,
  });

describe('the extension hint', () => {
  it('says nothing when an older service reports nothing about the extension', () => {
    expect(hints({ state: withExtension(idle, undefined) })).toEqual([]);
    expect(extensionStatus(withExtension(idle, undefined))).toBeNull();
  });

  it('says what to check when the extension has never been heard from', () => {
    const state = withExtension(idle, { lastSeenAgoMs: null, gap: null });
    expect(hints({ state }).map((h) => h.title)).toEqual([
      'Cloak has not heard from its browser extension',
    ]);
    expect(extensionStatus(state)).toBe('not-heard');
  });

  it('is quiet once the extension has been heard from', () => {
    const state = withExtension(idle, { lastSeenAgoMs: 5_000, gap: null });
    expect(hints({ state })).toEqual([]);
    expect(extensionStatus(state)).toBe('connected');
    expect(
      extensionStatus(
        withExtension(idle, { lastSeenAgoMs: EXTENSION_FRESH_MS + 1, gap: null }),
      ),
    ).toBe('not-heard');
  });

  it('names the exact gap during a session, and how to close it', () => {
    const state = withExtension(new FakeCore({ startLocked: true }).state(), {
      lastSeenAgoMs: 2_000,
      gap: 'incognito-not-covered',
    });
    const [h] = hints({ state });
    expect(h?.tone).toBe('danger');
    expect(h?.body).toMatch(/Allow in Incognito/);
    expect(extensionStatus(state)).toBe('gap');
  });

  it('can be switched off', () => {
    const state = withExtension(idle, { lastSeenAgoMs: null, gap: null });
    expect(
      hints({ state, enabled: { ...DEFAULT_PREFERENCES.hints, extension: false } }),
    ).toEqual([]);
  });

  it('still warns about a live filtering gap with hints off, and offers no dismissal', () => {
    // Not a tip: Cloak is blocking harder and may close the browser right now.
    const state = withExtension(new FakeCore({ startLocked: true }).state(), {
      lastSeenAgoMs: null,
      gap: 'unheard',
    });
    const [h] = hints({
      state,
      enabled: { ...DEFAULT_PREFERENCES.hints, extension: false },
    });
    expect(h?.title).toBe('Website filtering is off for this session');
    expect(h?.dismissible).toBe(false);
  });

  it('offers dismissal for the ordinary hints', () => {
    const state = withExtension(idle, { lastSeenAgoMs: null, gap: null });
    expect(hints({ state })[0]?.dismissible).toBe(true);
  });
});

describe('schedules that can never start', () => {
  const now = new Date(2026, 9, 19, 12, 0).getTime();

  it('catches a deleted profile, a past date and today’s finished one-shot', () => {
    expect(scheduleNeverFires(rule({ profileId: 'gone' }), profiles, now)).toBe(
      'its profile was deleted',
    );
    const oneShot = rule({ daysOfWeek: [], date: '2026-10-18' });
    expect(scheduleNeverFires(oneShot, profiles, now)).toBe('its date has passed');
    expect(scheduleNeverFires({ ...oneShot, date: '2026-10-19' }, profiles, now)).toBe(
      'it already ran today',
    );
  });

  it('leaves alone recurring rules, future one-shots, open windows and disabled rules', () => {
    expect(scheduleNeverFires(rule(), profiles, now)).toBeNull();
    // Further out than `nextFireAt`'s fortnight, and still perfectly alive.
    expect(
      scheduleNeverFires(rule({ daysOfWeek: [], date: '2027-03-01' }), profiles, now),
    ).toBeNull();
    const openNow = rule({
      daysOfWeek: [],
      date: '2026-10-19',
      startMinuteOfDay: 11 * 60,
      endMinuteOfDay: 13 * 60,
    });
    expect(scheduleNeverFires(openNow, profiles, now)).toBeNull();
    expect(
      scheduleNeverFires(rule({ enabled: false, profileId: 'gone' }), profiles, now),
    ).toBeNull();
  });

  it('becomes a hint naming each one and why', () => {
    const state = { ...idle, nowWallClock: now };
    const [h] = hints({
      state,
      schedules: [rule({ profileId: 'gone', label: 'Evenings' }), rule({ id: 'r2' })],
    });
    expect(h?.id).toBe('deadSchedules');
    expect(h?.body).toMatch(/^Evenings \(its profile was deleted\)\./);
    expect(h?.action?.screen).toBe('blocks');
  });
});

describe('the Light schedules hint', () => {
  it('appears only when every live schedule is at Light', () => {
    const light = rule({ profileId: lightId });
    expect(hints({ schedules: [light] }).map((h) => h.id)).toEqual(['lightSchedules']);
    expect(hints({ schedules: [light, rule({ id: 'r2' })] })).toEqual([]);
    expect(hints({ schedules: [] })).toEqual([]);
    expect(hints({ schedules: [{ ...light, enabled: false }] })).toEqual([]);
  });

  it('does not claim Light leaves the uninstaller open — it does not', () => {
    const [h] = hints({ schedules: [rule({ profileId: lightId })] });
    expect(h?.body).toMatch(/cannot be edited or uninstalled/);
  });
});

describe('hint preferences', () => {
  it('default to on, and survive a stored file that predates them', () => {
    expect(parsePreferences({ theme: 'dark', use24Hour: false }).hints).toEqual(
      DEFAULT_PREFERENCES.hints,
    );
    expect(parsePreferences({ hints: { extension: false } }).hints).toEqual({
      ...DEFAULT_PREFERENCES.hints,
      extension: false,
    });
  });
});
