import type { Policy } from './policy.js';

/** A reusable, named policy the user can start a session from (blueprint §3). */
export interface Profile {
  readonly id: string;
  readonly name: string;
  /** Lucide icon name, resolved by the UI. */
  readonly icon: string;
  /** Accent colour token, e.g. 'green' | 'blue' | 'violet' | 'amber'. */
  readonly accent: string;
  readonly description: string;
  readonly policy: Policy;
  readonly createdAtWallClock: number;
  readonly updatedAtWallClock: number;
  /** Seeded profiles can be edited but not deleted, so the app is never empty. */
  readonly builtIn: boolean;
}
