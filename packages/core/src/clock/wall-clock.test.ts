import { describe, expect, it } from 'vitest';
import { FakeWallClock, systemWallClock } from './wall-clock.js';

describe('systemWallClock', () => {
  it('reports a plausible current time', () => {
    const t = systemWallClock.now();
    expect(t).toBeGreaterThan(1_700_000_000_000);
    expect(Number.isFinite(t)).toBe(true);
  });
});

describe('FakeWallClock', () => {
  it('starts at a fixed instant so tests are deterministic', () => {
    expect(new FakeWallClock().now()).toBe(1_700_000_000_000);
    expect(new FakeWallClock(42).now()).toBe(42);
  });

  it('advances by the requested amount', () => {
    const c = new FakeWallClock(1000);
    c.advance(500);
    expect(c.now()).toBe(1500);
  });

  it('can be jumped, standing in for the user changing the system clock', () => {
    const c = new FakeWallClock(1000);
    c.jumpTo(999_999);
    expect(c.now()).toBe(999_999);
    c.jumpTo(1);
    expect(c.now()).toBe(1);
  });
});
