import { mustSucceed, type CommandRunner } from '../enforce/ports.js';

/**
 * Restricts `%ProgramData%\Cloak` to Administrators and SYSTEM.
 *
 * A freshly created directory under `%ProgramData%` inherits that parent's
 * ACL, which on a default Windows install grants ordinary users read access
 * — fine for most of ProgramData, wrong for a folder holding the DPAPI-wrapped
 * IPC secret and seal key (`keys/dpapi.ts`). `KeyStore`'s own doc comment has
 * long described this restriction as something "the installer restricts";
 * this is that restriction, applied at install time, before the keys
 * themselves are ever written — so they inherit the tightened ACL at
 * creation rather than needing a second pass to re-secure files already on
 * disk.
 *
 * `icacls`, not PowerShell's `Set-Acl` — `icacls` is the tool every other
 * Windows-native adapter in this project already reaches for when the job is
 * "run one command, check its exit code" (see `enforce/hosts.ts`'s own use
 * of it), and this needs nothing `Set-Acl` would do better.
 */

export function restrictDataDirArgs(dataDir: string): readonly string[] {
  return [
    dataDir,
    '/inheritance:r',
    '/grant:r',
    'Administrators:(OI)(CI)F',
    'SYSTEM:(OI)(CI)F',
  ];
}

export async function restrictDataDir(
  dataDir: string,
  runner: CommandRunner,
): Promise<void> {
  mustSucceed(
    await runner.run('icacls', restrictDataDirArgs(dataDir)),
    `restrict ${dataDir} to Administrators and SYSTEM`,
  );
}
