/**
 * Categorical colours for profiles and sessions.
 *
 * Identity, not status. A profile's colour says *which* profile it is, the way
 * each row in a session list gets its own swatch — it carries no good/bad
 * meaning, which is why these are kept apart from the three semantic tones.
 * Reading "orange" here as a warning would be wrong.
 */
export const ACCENTS = ['blue', 'green', 'amber', 'orange', 'violet'] as const;

export type Accent = (typeof ACCENTS)[number];

export function isAccent(value: string): value is Accent {
  return (ACCENTS as readonly string[]).includes(value);
}

/** The CSS variable for an accent, falling back by name hash so nothing is colourless. */
export function accentVar(accent: string | undefined): string {
  if (accent !== undefined && isAccent(accent)) return `var(--cat-${accent})`;
  return `var(--cat-${accentFor(accent ?? '')})`;
}

/**
 * A stable colour for an arbitrary name.
 *
 * Used for profiles created by the user, which have no accent chosen yet: the
 * same name always lands on the same colour, so the dashboard does not reshuffle
 * its palette between renders.
 */
export function accentFor(name: string): Accent {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0;
  return ACCENTS[Math.abs(hash) % ACCENTS.length] ?? 'blue';
}
