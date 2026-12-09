import { describe, expect, it } from 'vitest';
import {
  EXTENSION_ALARM_PERIOD_MINUTES,
  WEBSITE_FILTER_UNHEARD_MS,
  YOUTUBE_FILTER_UNHEARD_MS,
} from './extension-timing.js';

describe('extension timing (B39)', () => {
  const alarmMs = EXTENSION_ALARM_PERIOD_MINUTES * 60_000;

  it('lets several check-ins be missed before a filter counts as gone', () => {
    // One missed alarm must never close an idle browser.
    expect(YOUTUBE_FILTER_UNHEARD_MS).toBeGreaterThanOrEqual(3 * alarmMs);
    expect(WEBSITE_FILTER_UNHEARD_MS).toBeGreaterThanOrEqual(3 * alarmMs);
  });

  it('keeps the timeouts at two minutes, as decided after the VM tests', () => {
    expect(YOUTUBE_FILTER_UNHEARD_MS).toBe(120_000);
    expect(WEBSITE_FILTER_UNHEARD_MS).toBe(120_000);
  });
});
