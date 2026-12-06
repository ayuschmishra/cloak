import { describe, expect, it } from 'vitest';
import { buildDayBlocks } from './DayGrid.js';

const at = (blocks: ReturnType<typeof buildDayBlocks>, hhmm: number) =>
  blocks.find((b) => hhmm >= b.startMinute && hhmm < b.startMinute + 15);

describe('buildDayBlocks', () => {
  const session = [{ startMinute: 9 * 60 + 1, endMinute: 9 * 60 + 40 }];

  it('marks a cell the session merely overlaps, not only ones it starts on', () => {
    // Regression guard: testing containment of the cell's start point dropped
    // the first block of any session beginning mid-cell — including the running
    // one, whose "now" marker then sat on an idle square.
    const blocks = buildDayBlocks(session, []);
    expect(at(blocks, 9 * 60 + 5)?.state).toBe('focused');
    expect(at(blocks, 9 * 60 + 30)?.state).toBe('focused');
  });

  it('leaves cells outside every window idle', () => {
    const blocks = buildDayBlocks(session, []);
    expect(at(blocks, 8 * 60)?.state).toBe('idle');
    expect(at(blocks, 12 * 60)?.state).toBe('idle');
  });

  it('does not extend a session past its end', () => {
    const blocks = buildDayBlocks(session, []);
    expect(at(blocks, 9 * 60 + 50)?.state).toBe('idle');
  });

  it('annotates a focused cell as blocked when something was stopped there', () => {
    const blocks = buildDayBlocks(session, [9 * 60 + 10]);
    expect(at(blocks, 9 * 60 + 10)?.state).toBe('blocked');
  });

  it('never marks a cell blocked outside a session', () => {
    // Nothing is enforced outside a session, so nothing can be blocked there.
    const blocks = buildDayBlocks(session, [14 * 60]);
    expect(at(blocks, 14 * 60)?.state).toBe('idle');
  });

  it('lets a real session override a merely scheduled one', () => {
    const blocks = buildDayBlocks(
      session,
      [],
      [{ startMinute: 9 * 60, endMinute: 11 * 60 }],
    );
    expect(at(blocks, 9 * 60 + 10)?.state).toBe('focused');
    expect(at(blocks, 10 * 60)?.state).toBe('scheduled');
  });

  it('covers the requested window at quarter-hour resolution', () => {
    const blocks = buildDayBlocks([], [], [], 6, 17);
    expect(blocks).toHaveLength(17 * 4);
    expect(blocks[0]?.startMinute).toBe(6 * 60);
    expect(blocks.at(-1)?.startMinute).toBe(6 * 60 + (17 * 4 - 1) * 15);
  });
});
