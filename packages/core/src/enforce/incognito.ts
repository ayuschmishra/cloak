import type {
  EnforcementPlan,
  Enforcer,
  EnforcementHealth,
} from '../service/enforcer.js';
import { HEALTHY } from '../service/enforcer.js';
import { mustSucceed, type CommandRunner } from './ports.js';
import { type EnforcementJournal } from './journal.js';
import { parseRegQuery } from './dns.js';

/**
 * Turns private browsing off during allowlist blocks (VM finding B42).
 *
 * An allowlist block needs the extension in every window. Incognito and
 * InPrivate windows only run it if the user ticked "Allow in InPrivate", and
 * without that the browser guard kept closing Edge, again and again, with no
 * warning. Ayush's decision: switch private browsing off for the length of
 * the block instead, through each vendor's documented policy value
 * (`1` = private mode unavailable), and put it back when the block ends.
 *
 * Only allowlist blocks (`websiteAllowlist`, Strict and above). Deny-list
 * blocks are enforced by the hosts file in every window, private or not.
 *
 * Prior values are journalled before anything changes, so `cloak-recover`
 * can put them back without Cloak running (design rule R3).
 */

export const INCOGNITO_ADAPTER = 'incognito';

export const PRIVATE_BROWSING_POLICY_KEYS: readonly {
  readonly browser: string;
  readonly key: string;
  readonly value: string;
}[] = Object.freeze([
  {
    browser: 'Edge',
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge',
    value: 'InPrivateModeAvailability',
  },
  {
    browser: 'Chrome',
    key: 'HKLM\\SOFTWARE\\Policies\\Google\\Chrome',
    value: 'IncognitoModeAvailability',
  },
  {
    browser: 'Brave',
    key: 'HKLM\\SOFTWARE\\Policies\\BraveSoftware\\Brave',
    value: 'IncognitoModeAvailability',
  },
]);

/** The policy value meaning "private browsing is not available". */
export const PRIVATE_BROWSING_DISABLED = '1';

interface PriorRegistryValue {
  readonly key: string;
  readonly value: string;
  /** Null means the value did not exist and must be deleted on restore. */
  readonly data: string | null;
  readonly type: string | null;
}

export interface IncognitoEnforcerOptions {
  readonly runner: CommandRunner;
  readonly journal: EnforcementJournal;
}

export class IncognitoEnforcer implements Enforcer {
  readonly name = INCOGNITO_ADAPTER;
  readonly #runner: CommandRunner;
  readonly #journal: EnforcementJournal;

  constructor(options: IncognitoEnforcerOptions) {
    this.#runner = options.runner;
    this.#journal = options.journal;
  }

  async apply(plan: EnforcementPlan): Promise<void> {
    if (!plan.capabilities.websiteAllowlist) {
      // A re-plan can drop the allowlist mid-session (a lighter level); private
      // browsing must come back then, not only at the end of the block.
      await this.#undoIfApplied();
      return;
    }

    // Already applied for this session (a re-apply after drift): keep the
    // first journal record, which holds the values from before Cloak.
    if (this.#journal.outstandingFor(INCOGNITO_ADAPTER) === null) {
      const prior: PriorRegistryValue[] = [];
      for (const policy of PRIVATE_BROWSING_POLICY_KEYS) {
        prior.push(await this.#read(policy.key, policy.value));
      }
      this.#journal.begin({
        adapter: INCOGNITO_ADAPTER,
        sessionId: plan.sessionId,
        data: { priorRegistry: prior },
      });
    }

    for (const policy of PRIVATE_BROWSING_POLICY_KEYS) {
      mustSucceed(
        await this.#runner.run('reg', [
          'add',
          policy.key,
          '/v',
          policy.value,
          '/t',
          'REG_DWORD',
          '/d',
          PRIVATE_BROWSING_DISABLED,
          '/f',
        ]),
        `turn private browsing off in ${policy.browser}`,
      );
    }
  }

  async verify(plan: EnforcementPlan): Promise<EnforcementHealth> {
    if (!plan.capabilities.websiteAllowlist) return HEALTHY;
    for (const policy of PRIVATE_BROWSING_POLICY_KEYS) {
      const current = await this.#read(policy.key, policy.value);
      if (!isDisabledValue(current.data)) {
        return {
          healthy: false,
          detail: `Private browsing is available again in ${policy.browser}.`,
        };
      }
    }
    return HEALTHY;
  }

  async restore(): Promise<void> {
    await this.#undoIfApplied();
  }

  async #undoIfApplied(): Promise<void> {
    const record = this.#journal.outstandingFor(INCOGNITO_ADAPTER);
    if (record === null) return;
    for (const prior of readPriorRegistry(record.data['priorRegistry'])) {
      if (prior.data === null) {
        // Delete the value, not the key: other policies on it stay.
        await this.#runner.run('reg', ['delete', prior.key, '/v', prior.value, '/f']);
        continue;
      }
      await this.#runner.run('reg', [
        'add',
        prior.key,
        '/v',
        prior.value,
        '/t',
        prior.type ?? 'REG_DWORD',
        '/d',
        prior.data,
        '/f',
      ]);
    }
    this.#journal.complete(INCOGNITO_ADAPTER);
  }

  async #read(key: string, value: string): Promise<PriorRegistryValue> {
    const result = await this.#runner.run('reg', ['query', key, '/v', value]);
    if (result.code !== 0) return { key, value, data: null, type: null };
    const parsed = parseRegQuery(result.stdout, value);
    return { key, value, data: parsed?.data ?? null, type: parsed?.type ?? null };
  }
}

/** `reg query` prints REG_DWORD data as hex (`0x1`); accept either form. */
export function isDisabledValue(data: string | null): boolean {
  if (data === null) return false;
  const n = Number(data.trim());
  return Number.isFinite(n) && n === 1;
}

function readPriorRegistry(raw: unknown): readonly PriorRegistryValue[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is PriorRegistryValue =>
      r !== null &&
      typeof r === 'object' &&
      typeof (r as PriorRegistryValue).key === 'string' &&
      typeof (r as PriorRegistryValue).value === 'string',
  );
}
