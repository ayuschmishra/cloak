import { describe, expect, it } from 'vitest';
import { BREAK_SPEC_KINDS, validateBreakSpec } from '@cloak/shared';
import { defaultSpecFor } from './BreakEditor.js';

describe('defaultSpecFor', () => {
  // Switching type in the editor saves these immediately, so a default the
  // core's validator refuses would be a profile that cannot be saved at all.
  it.each(BREAK_SPEC_KINDS)(
    'gives "%s" a starting point the validator accepts',
    (kind) => {
      const spec = defaultSpecFor(kind);
      expect(spec.kind).toBe(kind);
      expect(validateBreakSpec(spec)).toEqual([]);
    },
  );
});
