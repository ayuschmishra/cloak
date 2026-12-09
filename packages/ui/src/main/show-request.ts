/**
 * Bringing an already-running Cloak forward from a plain double-click.
 *
 * The running window is elevated (see the relaunch in `index.ts`). A second
 * launch starts un-elevated, and Windows will not let an un-elevated process
 * message an elevated one, so Electron's own single-instance hand-off only
 * worked after a second UAC prompt and an elevated relaunch — and in practice
 * the user ended up opening the window from the tray instead.
 *
 * So the un-elevated launch does not elevate when Cloak is already running. It
 * drops a request file in the user's app-data folder, which both processes can
 * reach, and exits. The running instance watches that folder and shows its
 * window when the file appears.
 */
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';

export const SHOW_REQUEST_FILE = 'show-window.request';

export function showRequestPath(userDataDir: string): string {
  return join(userDataDir, SHOW_REQUEST_FILE);
}

/**
 * Process ids from `tasklist /FO CSV /NH` output.
 *
 * Lines look like `"Cloak.exe","1234","Console","1","85,432 K"`. Anything that
 * does not parse (including tasklist's "INFO: No tasks are running" line) is
 * skipped.
 */
export function pidsFromTasklist(output: string): number[] {
  const pids: number[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = /^"[^"]*","(\d+)"/.exec(line.trim());
    if (match?.[1] !== undefined) pids.push(Number(match[1]));
  }
  return pids;
}

/** Whether another process with this executable's name is running. */
export function otherInstanceRunning(execPath: string, selfPid: number): boolean {
  const image = basename(execPath);
  const result = spawnSync(
    'tasklist',
    ['/FO', 'CSV', '/NH', '/FI', `IMAGENAME eq ${image}`],
    { encoding: 'utf8', windowsHide: true, timeout: 5000 },
  );
  if (result.status !== 0 || typeof result.stdout !== 'string') return false;
  return pidsFromTasklist(result.stdout).some((pid) => pid !== selfPid);
}
