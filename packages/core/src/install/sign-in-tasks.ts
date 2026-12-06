import { isSignInTaskName } from '@cloak/shared';
import type { CommandRunner } from '../enforce/ports.js';

/**
 * Removes every "open Cloak when I sign in" task, for every account.
 *
 * The window creates one per Windows account whose owner turns on Settings ›
 * Open Cloak when I sign in to Windows (`ui/src/main/sign-in-task.ts`). Nothing
 * is blocked by them, but they are Cloak's, and an uninstall that left them
 * behind would leave a task pointing at a deleted program for every account
 * that ever used the switch — residue, which R2 does not allow.
 *
 * Found by listing rather than by recomputing names, because the uninstaller
 * runs as one account and the tasks belong to all of them.
 */

/** The sign-in task names in `schtasks /query /fo csv /nh` output, without the leading `\`. */
export function signInTaskNamesIn(csv: string): readonly string[] {
  const names = new Set<string>();
  for (const line of csv.split(/\r?\n/)) {
    const name = /^"([^"]+)"/.exec(line.trim())?.[1];
    if (name !== undefined && isSignInTaskName(name)) names.add(name.replace(/^\\/, ''));
  }
  return [...names];
}

/**
 * Ends and deletes each one. Returns the names actually deleted.
 *
 * Never throws: a task that cannot be listed or removed is not a reason to
 * refuse an uninstall, the same rule `main-uninstall.ts` applies to every other
 * step after the lock check. Ending first stops a window the task launched, so
 * nothing of Cloak's is left running when the files go.
 */
export async function removeSignInTasks(
  runner: CommandRunner,
): Promise<readonly string[]> {
  const removed: string[] = [];
  try {
    const listed = await runner.run('schtasks', ['/query', '/fo', 'csv', '/nh']);
    if (listed.code !== 0) return removed;
    for (const name of signInTaskNamesIn(listed.stdout)) {
      await runner.run('schtasks', ['/end', '/tn', name]);
      const r = await runner.run('schtasks', ['/delete', '/tn', name, '/f']);
      if (r.code === 0) removed.push(name);
    }
  } catch {
    // `schtasks` could not even be started. Throwing would skip the
    // uninstaller's later steps — the extension's registry key among them —
    // and leave more behind than this one task; the count says what happened.
  }
  return removed;
}
