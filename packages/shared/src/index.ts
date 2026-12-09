/**
 * @cloak/shared — pure types and policy logic shared by every Cloak process.
 *
 * Hard rules for this package:
 *   • zero runtime dependencies
 *   • no I/O, no Node built-ins — it must run in the browser extension too
 *   • no wall-clock reads (see the Date.now() lint ban)
 */

export const CLOAK_VERSION = '0.1.0';

/** Protocol version for core↔UI IPC. Bumped on any breaking message change. */
export const IPC_PROTOCOL_VERSION = 1;

// types
export * from './types/lockdown.js';
export * from './types/breaks.js';
export * from './types/stop-code.js';
export * from './types/schedule.js';
export * from './types/autostart.js';
export * from './types/lock.js';
export * from './types/policy.js';
export * from './types/session.js';
export * from './types/reset.js';
export * from './types/stats.js';
export * from './types/activity.js';
export * from './types/profile.js';
export * from './types/decision.js';
export * from './errors.js';
export * from './extension-timing.js';

// ipc contract
export * from './ipc/contract.js';

// policy engine
export * from './policy/normalize.js';
export * from './policy/categories.js';
export * from './policy/catalogue.js';
export * from './policy/dependencies.js';
export * from './policy/domain-matcher.js';
export * from './policy/website-matcher.js';
export * from './policy/app-matcher.js';
export * from './policy/window-title-matcher.js';
export * from './policy/protected-processes.js';
export * from './policy/youtube-matcher.js';
export * from './policy/preview.js';

// names shared by the installer and the window
export * from './install/sign-in-task-name.js';
