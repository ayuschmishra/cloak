import type {
  EnforcementPlan,
  Enforcer,
  EnforcementHealth,
} from '../service/enforcer.js';
import { HEALTHY } from '../service/enforcer.js';
import { mustSucceed, type CommandRunner } from './ports.js';
import { type EnforcementJournal } from './journal.js';

/**
 * Closes the two ways round the hosts file.
 *
 * A user does not have to be trying to cheat to defeat the hosts layer. A browser
 * with DNS-over-HTTPS switched on — which is the default in several of them —
 * never consults it, and a network adapter handed a resolver by DHCP will happily
 * answer for a name Cloak sank. So this adapter does two things: pins each
 * adapter's resolver for the session, and turns browser DoH off through the
 * documented enterprise policy keys.
 *
 * Both are recorded exactly as found. "Was this registry value absent, or set to
 * something?" is the difference between restoring a machine and leaving a policy
 * key behind that quietly disables a feature the user chose, long after Cloak is
 * uninstalled — which is design rule R2's whole point.
 */

export const DNS_ADAPTER = 'dns';

/** The resolver pinned for the session. Filters nothing; it is simply predictable. */
export const PINNED_RESOLVER = '1.1.1.1';

/**
 * Documented enterprise policy keys, one per browser.
 *
 * These are the supported, reversible mechanism each vendor publishes for
 * managed machines. Patching a browser binary or its profile would be the other
 * way to do this, and is exactly what design rule R6 forbids.
 */
export const DOH_POLICY_KEYS: readonly {
  readonly browser: string;
  readonly key: string;
  readonly value: string;
  readonly type: string;
  readonly data: string;
}[] = Object.freeze([
  {
    browser: 'Chrome',
    key: 'HKLM\\SOFTWARE\\Policies\\Google\\Chrome',
    value: 'DnsOverHttpsMode',
    type: 'REG_SZ',
    data: 'off',
  },
  {
    browser: 'Edge',
    key: 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge',
    value: 'DnsOverHttpsMode',
    type: 'REG_SZ',
    data: 'off',
  },
  {
    browser: 'Firefox',
    key: 'HKLM\\SOFTWARE\\Policies\\Mozilla\\Firefox\\DNSOverHTTPS',
    value: 'Enabled',
    type: 'REG_DWORD',
    data: '0',
  },
  {
    browser: 'Brave',
    key: 'HKLM\\SOFTWARE\\Policies\\BraveSoftware\\Brave',
    value: 'DnsOverHttpsMode',
    type: 'REG_SZ',
    data: 'off',
  },
]);

interface PriorRegistryValue {
  readonly key: string;
  readonly value: string;
  /** Null means the value did not exist and must be deleted on restore. */
  readonly data: string | null;
  readonly type: string | null;
}

interface PriorAdapterDns {
  readonly adapter: string;
  /** Null means it was on DHCP and must go back to DHCP. */
  readonly servers: readonly string[] | null;
}

export interface DnsEnforcerOptions {
  readonly runner: CommandRunner;
  readonly journal: EnforcementJournal;
  readonly resolver?: string | undefined;
}

export class DnsEnforcer implements Enforcer {
  readonly name = DNS_ADAPTER;
  readonly #runner: CommandRunner;
  readonly #journal: EnforcementJournal;
  readonly #resolver: string;

  constructor(options: DnsEnforcerOptions) {
    this.#runner = options.runner;
    this.#journal = options.journal;
    this.#resolver = options.resolver ?? PINNED_RESOLVER;
  }

  async apply(plan: EnforcementPlan): Promise<void> {
    if (!plan.capabilities.dnsLock) {
      // See the identical comment in `firewall.ts`: a relief transition
      // (parity plan phase 12) re-applies with this capability off after a
      // plan that had it on, and that transition must actually put DNS back —
      // not merely skip pinning it again. A no-op when nothing was ever
      // journalled, which covers every ordinary Light-lockdown session.
      await this.#undoIfApplied();
      return;
    }

    const adapters = await this.#listAdapters();

    // A re-apply (drift, a re-plan, a watchdog restart) keeps the record from
    // the first apply. Re-reading now would capture the pinned resolver and the
    // DoH-off policy Cloak itself set, and the restore would put those back.
    // An adapter that appeared mid-session is read fresh, and only added if it
    // is not already pinned.
    const outstanding = this.#journal.outstandingFor(DNS_ADAPTER);
    const keptDns = outstanding === null ? [] : readPriorDns(outstanding.data['priorDns']);
    const priorDns: PriorAdapterDns[] = [...keptDns];
    for (const adapter of adapters) {
      if (keptDns.some((d) => d.adapter === adapter)) continue;
      const servers = await this.#readDns(adapter);
      if (outstanding !== null && servers !== null && servers.includes(this.#resolver)) {
        continue;
      }
      priorDns.push({ adapter, servers });
    }
    const priorRegistry: PriorRegistryValue[] = [];
    if (outstanding !== null) {
      priorRegistry.push(...readPriorRegistry(outstanding.data['priorRegistry']));
    } else {
      for (const policy of DOH_POLICY_KEYS) {
        priorRegistry.push(await this.#readRegistry(policy.key, policy.value));
      }
    }

    // R3 again: everything needed to put this machine back goes to disk before a
    // single setting changes.
    this.#journal.begin({
      adapter: DNS_ADAPTER,
      sessionId: plan.sessionId,
      data: { priorDns, priorRegistry, resolver: this.#resolver },
    });

    for (const adapter of adapters) {
      mustSucceed(
        await this.#runner.run('netsh', [
          'interface',
          'ipv4',
          'set',
          'dnsservers',
          `name=${adapter}`,
          'source=static',
          `address=${this.#resolver}`,
          'register=none',
          'validate=no',
        ]),
        `pin DNS on "${adapter}"`,
      );
    }
    for (const policy of DOH_POLICY_KEYS) {
      mustSucceed(
        await this.#runner.run('reg', [
          'add',
          policy.key,
          '/v',
          policy.value,
          '/t',
          policy.type,
          '/d',
          policy.data,
          '/f',
        ]),
        `turn DNS-over-HTTPS off for ${policy.browser}`,
      );
    }
  }

  async verify(plan: EnforcementPlan): Promise<EnforcementHealth> {
    if (!plan.capabilities.dnsLock) return HEALTHY;
    for (const adapter of await this.#listAdapters()) {
      const servers = await this.#readDns(adapter);
      if (servers === null || !servers.includes(this.#resolver)) {
        return { healthy: false, detail: `DNS on "${adapter}" is no longer pinned.` };
      }
    }
    return HEALTHY;
  }

  async restore(): Promise<void> {
    await this.#undoIfApplied();
  }

  /**
   * Puts DNS and the DoH registry values back, if and only if this adapter is
   * the one that changed them. Shared by `restore()` and `apply()`'s
   * relief-transition branch — see the identical structure in `firewall.ts`.
   */
  async #undoIfApplied(): Promise<void> {
    const record = this.#journal.outstandingFor(DNS_ADAPTER);
    if (record === null) return;

    for (const prior of readPriorDns(record.data['priorDns'])) {
      if (prior.servers === null || prior.servers.length === 0) {
        await this.#runner.run('netsh', [
          'interface',
          'ipv4',
          'set',
          'dnsservers',
          `name=${prior.adapter}`,
          'source=dhcp',
        ]);
        continue;
      }
      await this.#runner.run('netsh', [
        'interface',
        'ipv4',
        'set',
        'dnsservers',
        `name=${prior.adapter}`,
        'source=static',
        `address=${prior.servers[0] ?? ''}`,
        'register=none',
        'validate=no',
      ]);
      for (const extra of prior.servers.slice(1)) {
        await this.#runner.run('netsh', [
          'interface',
          'ipv4',
          'add',
          'dnsservers',
          `name=${prior.adapter}`,
          `address=${extra}`,
        ]);
      }
    }

    for (const prior of readPriorRegistry(record.data['priorRegistry'])) {
      if (prior.data === null) {
        // It was not there before. Deleting the value — not the key — leaves any
        // other policy the organisation set on that key alone.
        await this.#runner.run('reg', ['delete', prior.key, '/v', prior.value, '/f']);
        continue;
      }
      await this.#runner.run('reg', [
        'add',
        prior.key,
        '/v',
        prior.value,
        '/t',
        prior.type ?? 'REG_SZ',
        '/d',
        prior.data,
        '/f',
      ]);
    }

    await this.#runner.run('ipconfig', ['/flushdns']);
    this.#journal.complete(DNS_ADAPTER);
  }

  async #listAdapters(): Promise<readonly string[]> {
    const result = await this.#runner.run('netsh', [
      'interface',
      'ipv4',
      'show',
      'interfaces',
    ]);
    return parseAdapters(result.stdout);
  }

  async #readDns(adapter: string): Promise<readonly string[] | null> {
    const result = await this.#runner.run('netsh', [
      'interface',
      'ipv4',
      'show',
      'dnsservers',
      `name=${adapter}`,
    ]);
    return parseDnsServers(result.stdout);
  }

  async #readRegistry(key: string, value: string): Promise<PriorRegistryValue> {
    const result = await this.#runner.run('reg', ['query', key, '/v', value]);
    if (result.code !== 0) return { key, value, data: null, type: null };
    const parsed = parseRegQuery(result.stdout, value);
    return { key, value, data: parsed?.data ?? null, type: parsed?.type ?? null };
  }
}

// ── output parsing, kept pure so the shapes are testable on Linux ───────────

/**
 * Connected adapters from `netsh interface ipv4 show interfaces`.
 *
 * The State column matters. A real machine reports far more interfaces than it
 * has network connections — Bluetooth, and one "Local Area Connection* n" per
 * WiFi-Direct virtual adapter — and pinning DNS on something that is not
 * connected achieves nothing while giving the operation four more ways to fail.
 * Since a failed pin fails the whole apply (R4, fail closed), that would turn a
 * dormant Bluetooth adapter into a session that refuses to start.
 */
export function parseAdapters(stdout: string): readonly string[] {
  const out: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    // Idx  Met   MTU    State          Name
    const match = /^\s*\d+\s+\d+\s+\S+\s+(\S+)\s+(.+?)\s*$/.exec(line);
    const state = match?.[1];
    const name = match?.[2];
    if (name === undefined || name === '' || state === undefined) continue;
    if (!/^connected$/i.test(state)) continue;
    if (/^Loopback/i.test(name)) continue;
    out.push(name);
  }
  return out;
}

/** Configured servers, or null when the adapter is on DHCP. */
export function parseDnsServers(stdout: string): readonly string[] | null {
  if (/DHCP/i.test(stdout)) return null;
  const out: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /(\d{1,3}(?:\.\d{1,3}){3})/.exec(line);
    if (match?.[1] !== undefined) out.push(match[1]);
  }
  return out.length === 0 ? null : out;
}

/** One value out of `reg query KEY /v NAME`. */
export function parseRegQuery(
  stdout: string,
  value: string,
): { readonly type: string; readonly data: string } | null {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith(value)) continue;
    const parts = trimmed.split(/\s{2,}/);
    const type = parts[1];
    if (type === undefined) continue;
    return { type, data: parts[2] ?? '' };
  }
  return null;
}

function readPriorDns(raw: unknown): readonly PriorAdapterDns[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is PriorAdapterDns =>
      r !== null &&
      typeof r === 'object' &&
      typeof (r as PriorAdapterDns).adapter === 'string',
  );
}

function readPriorRegistry(raw: unknown): readonly PriorRegistryValue[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is PriorRegistryValue =>
      r !== null &&
      typeof r === 'object' &&
      typeof (r as PriorRegistryValue).key === 'string',
  );
}
