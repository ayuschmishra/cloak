/**
 * The name of the Scheduled Task that opens the Cloak window at sign-in.
 *
 * One task per Windows account, so two people on one machine each keep their
 * own setting: a single shared name would let the second person's switch
 * silently replace the first person's task, while the first person's Settings
 * screen went on saying it was on.
 *
 * In this package because two packages that cannot import each other both need
 * the name. The window creates the task (`ui/src/main/sign-in-task.ts`), and the
 * uninstaller removes every one of them (`core/src/install/sign-in-tasks.ts`). A
 * name written down twice drifts, and a drifted name is a task the uninstaller
 * leaves behind (R2).
 */
export const SIGN_IN_TASK_PREFIX = 'Cloak-Interface';

/**
 * `DESKTOP-1\ayush` → `Cloak-Interface-DESKTOP-1_ayush`.
 *
 * Letters and digits from any script are kept; anything a task name cannot hold
 * (`\ / : * ? " < > |`, and spaces for good measure) becomes `_`.
 */
export function signInTaskName(userId: string): string {
  const safe = userId.replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '');
  return `${SIGN_IN_TASK_PREFIX}-${safe === '' ? 'user' : safe}`;
}

/**
 * Is this — as `schtasks /query` prints it, with or without the leading `\` —
 * one of Cloak's sign-in tasks? Root folder only: that is the only place the
 * window creates them, and a same-named task in another vendor's folder is not
 * Cloak's to delete.
 */
export function isSignInTaskName(name: string): boolean {
  const bare = name.startsWith('\\') ? name.slice(1) : name;
  return bare.startsWith(`${SIGN_IN_TASK_PREFIX}-`) && !bare.includes('\\');
}
