import { describe, expect, it } from 'vitest';
import { clockDuration, compactNumber, humanDuration, shortDuration } from './format.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

describe('humanDuration', () => {
  it.each([
    [0, '0m'],
    [45 * MIN, '45m'],
    [HOUR, '1h'],
    [HOUR + 46 * MIN, '1h 46m'],
    [21 * HOUR + 40 * MIN, '21h 40m'],
    [-5000, '0m'],
  ])('%i ms → %s', (ms, expected) => expect(humanDuration(ms)).toBe(expected));
});

describe('clockDuration', () => {
  it('is fixed width, so the countdown does not jitter', () => {
    expect(clockDuration(HOUR + 46 * MIN + 9000)).toBe('01:46:09');
    expect(clockDuration(9000)).toBe('00:00:09');
    expect(clockDuration(0)).toBe('00:00:00');
  });

  it('clamps rather than showing negative time', () => {
    expect(clockDuration(-60_000)).toBe('00:00:00');
  });
});

describe('shortDuration', () => {
  it('rounds up, so the hold never shows 00:00 while time remains', () => {
    expect(shortDuration(30 * MIN)).toBe('30:00');
    expect(shortDuration(1)).toBe('00:01');
    expect(shortDuration(0)).toBe('00:00');
  });
});

describe('compactNumber', () => {
  it.each([
    [27, '27'],
    [999, '999'],
    [1240, '1.2k'],
    [12_400, '12k'],
  ])('%i → %s', (n, expected) => expect(compactNumber(n)).toBe(expected));
});
