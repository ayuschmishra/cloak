import { describe, expect, it } from 'vitest';
import {
  DEFAULT_APP_SETTINGS,
  applyAppSettingsPatch,
  formatMinutesList,
  parseAppSettings,
  parseMinutesList,
} from './app-settings.js';

describe('parseAppSettings', () => {
  it('falls back to the defaults for missing or malformed input', () => {
    expect(parseAppSettings(undefined)).toEqual(DEFAULT_APP_SETTINGS);
    expect(parseAppSettings('nonsense')).toEqual(DEFAULT_APP_SETTINGS);
    expect(
      parseAppSettings({ closeToTray: 'yes', notifications: { appBlocked: 1 } }),
    ).toEqual(DEFAULT_APP_SETTINGS);
  });

  it('keeps valid stored values, field by field', () => {
    const s = parseAppSettings({
      closeToTray: false,
      notifications: { appBlocked: false, scheduleWarningMinutes: [5, 30] },
    });
    expect(s.closeToTray).toBe(false);
    expect(s.startInTray).toBe(DEFAULT_APP_SETTINGS.startInTray);
    expect(s.notifications.appBlocked).toBe(false);
    expect(s.notifications.scheduleWarningMinutes).toEqual([30, 5]);
    expect(s.notifications.sessionEnded).toBe(true);
  });

  it('rejects an out-of-range warning list rather than clamping it', () => {
    const s = parseAppSettings({ notifications: { scheduleWarningMinutes: [0, 99999] } });
    expect(s.notifications.scheduleWarningMinutes).toEqual(
      DEFAULT_APP_SETTINGS.notifications.scheduleWarningMinutes,
    );
  });
});

describe('parseMinutesList', () => {
  it('reads commas, spaces and duplicates, largest first', () => {
    expect(parseMinutesList('5, 15,15 , 60')).toEqual([60, 15, 5]);
    expect(parseMinutesList('')).toEqual([]);
    expect(formatMinutesList([60, 15, 5])).toBe('60, 15, 5');
  });

  it('refuses anything that is not a whole number of minutes in range', () => {
    expect(parseMinutesList('5, soon')).toBeNull();
    expect(parseMinutesList('2.5')).toBeNull();
    expect(parseMinutesList('0')).toBeNull();
    expect(parseMinutesList('721')).toBeNull();
    expect(parseMinutesList('1,2,3,4,5,6')).toBeNull();
  });
});

describe('applyAppSettingsPatch', () => {
  it('merges notifications without dropping the others', () => {
    const next = applyAppSettingsPatch(DEFAULT_APP_SETTINGS, {
      notifications: { popupWindow: true },
    });
    expect(next.notifications.popupWindow).toBe(true);
    expect(next.notifications.appBlocked).toBe(true);
    expect(next.closeToTray).toBe(true);
  });

  it('re-validates, so a bad value from the window cannot be stored', () => {
    const next = applyAppSettingsPatch(DEFAULT_APP_SETTINGS, {
      notifications: { scheduleWarningMinutes: [-3] },
    });
    expect(next.notifications.scheduleWarningMinutes).toEqual([5]);
  });
});
