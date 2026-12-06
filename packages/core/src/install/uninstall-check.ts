import { isEnforcing } from '@cloak/shared';
import { RpcClient } from '../ipc/client.js';
import { readIpcSecret } from '../keys/read-secret.js';
import type { CommandRunner } from '../enforce/ports.js';

/**
 * Decides whether the uninstaller may proceed.
 *
 * `'refuse'` when a session is genuinely locked or failed (`isEnforcing`,
 * `@cloak/shared` — the same predicate `SessionMachine` itself uses, not a
 * second copy of the rule) — the machine that promises restrictions cannot
 * be lifted by the ordinary Windows uninstall UI still has to mean that.
 *
 * `'proceed'` in every other case, including when the service cannot be
 * reached at all. That second part is a deliberate choice, not an oversight:
 * refusing to uninstall an install that is *already broken enough that its
 * own service will not answer* would make it permanently stuck through the
 * standard "Apps & features" UI — a worse outcome than the thing this check
 * exists to prevent. `cloak-recover.exe`, run right after by the uninstall
 * script regardless of this decision (see `installer.nsh`), is what puts the
 * machine back in that case.
 */

export type UninstallDecision = 'proceed' | 'refuse' | 'service-unreachable';

export interface UninstallCheckResult {
  readonly decision: UninstallDecision;
  readonly detail: string;
}

export async function checkLockState(
  dataDir: string,
  endpoint: string,
  runner?: CommandRunner,
): Promise<UninstallCheckResult> {
  const secret = await readIpcSecret(dataDir, runner);
  if (secret === null) {
    return {
      decision: 'service-unreachable',
      detail: 'No IPC key on this machine — the service has never run here.',
    };
  }

  const client = new RpcClient({
    endpoint,
    secret,
    connectTimeoutMs: 3_000,
    requestTimeoutMs: 3_000,
  });
  try {
    await client.connect();
    const state = await client.request('state.get', undefined);
    if (isEnforcing(state.sessionState)) {
      return {
        decision: 'refuse',
        detail:
          'A session is locked. End it first — with your stop code, or with the 48-hour reset.',
      };
    }
    return { decision: 'proceed', detail: `session state: ${state.sessionState}` };
  } catch (err) {
    return {
      decision: 'service-unreachable',
      detail: `Could not reach the Cloak service: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    client.close();
  }
}
