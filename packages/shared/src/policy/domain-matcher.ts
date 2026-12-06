import type { Decision } from '../types/decision.js';
import { allow, block } from '../types/decision.js';
import type { WebsitePolicy } from '../types/policy.js';
import { expandCategories } from './categories.js';
import { UNIVERSAL_DEPENDENCIES, dependenciesFor } from './dependencies.js';
import {
  baseDomain,
  isIpLiteral,
  isLoopback,
  isPrivateNetwork,
  normalizeHost,
  parseHostRule,
  type HostRule,
  type NormalizedHost,
} from './normalize.js';

/** Where a compiled rule came from, so a decision can explain itself. */
type RuleOrigin = 'explicit' | 'category' | 'dependency';

interface CompiledRule extends HostRule {
  readonly origin: RuleOrigin;
}

/**
 * A `WebsitePolicy` compiled into a lookup structure.
 *
 * Compilation happens once, at commit time, and the result is what gets frozen
 * into the session snapshot. Deciding a host is then O(number of labels in the
 * host) rather than O(number of rules), which matters because this runs on every
 * request the extension sees.
 */
export class CompiledWebsitePolicy {
  readonly #allow: Map<string, CompiledRule[]>;
  readonly #deny: Map<string, CompiledRule[]>;
  readonly #policy: WebsitePolicy;

  /** Rules that could not be parsed, surfaced to the UI rather than dropped. */
  readonly invalidRules: readonly string[];

  private constructor(
    policy: WebsitePolicy,
    allowRules: CompiledRule[],
    denyRules: CompiledRule[],
    invalid: string[],
  ) {
    this.#policy = policy;
    this.#allow = indexByHost(allowRules);
    this.#deny = indexByHost(denyRules);
    this.invalidRules = Object.freeze(invalid);
  }

  static compile(policy: WebsitePolicy): CompiledWebsitePolicy {
    const invalid: string[] = [];
    const allowRules: CompiledRule[] = [];
    const denyRules: CompiledRule[] = [];

    const add = (
      into: CompiledRule[],
      source: string,
      origin: RuleOrigin,
    ): HostRule | null => {
      const parsed = parseHostRule(source);
      if (parsed === null) {
        invalid.push(source);
        return null;
      }
      into.push({ ...parsed, origin });
      return parsed;
    };

    for (const r of policy.allow) add(allowRules, r, 'explicit');
    for (const r of expandCategories(policy.allowCategories)) {
      add(allowRules, r, 'category');
    }
    for (const r of policy.deny) add(denyRules, r, 'explicit');
    for (const r of expandCategories(policy.denyCategories)) {
      add(denyRules, r, 'category');
    }

    if (policy.allowDependencies) {
      // Snapshot the explicit + category allows before widening, so dependencies
      // of dependencies don't cascade.
      const seeds = [...allowRules];
      for (const seed of seeds) {
        for (const dep of dependenciesFor(seed.host, baseDomain(seed.host))) {
          add(allowRules, dep, 'dependency');
        }
      }
      for (const dep of UNIVERSAL_DEPENDENCIES) add(allowRules, dep, 'dependency');
    }

    return new CompiledWebsitePolicy(policy, allowRules, denyRules, invalid);
  }

  /** Every allow rule after expansion, so the UI can show what was really permitted. */
  effectiveAllowList(): readonly { host: string; origin: RuleOrigin }[] {
    const out: { host: string; origin: RuleOrigin }[] = [];
    for (const rules of this.#allow.values()) {
      for (const r of rules) out.push({ host: r.source, origin: r.origin });
    }
    return out.sort((a, b) => a.host.localeCompare(b.host));
  }

  /**
   * Decide whether a URL or hostname may be reached.
   *
   * Malformed input is blocked, not ignored — an unparseable host is exactly the
   * shape a bypass attempt takes, and design rule R4 says uncertainty stays closed.
   */
  decide(input: string): Decision {
    const host = normalizeHost(input);
    if (host === null) return block('malformed-input', input);

    // Deny always wins, including over loopback and private-network exemptions.
    const denied = this.#lookup(this.#deny, host);
    if (denied !== null) {
      return block(
        denied.origin === 'category' ? 'category-deny' : 'explicit-deny',
        denied.source,
      );
    }

    if (this.#policy.allowLoopback && isLoopback(host)) {
      return allow('loopback-allow', host);
    }
    if (this.#policy.allowPrivateNetwork && isPrivateNetwork(host)) {
      return allow('private-network-allow', host);
    }

    const allowed = this.#lookup(this.#allow, host);
    if (allowed !== null) {
      switch (allowed.origin) {
        case 'explicit':
          return allow('explicit-allow', allowed.source);
        case 'category':
          return allow('category-allow', allowed.source);
        case 'dependency':
          return allow('dependency-allow', allowed.source);
      }
    }

    return this.#policy.defaultAction === 'allow'
      ? allow('default-allow', null)
      : block('default-block', null);
  }

  /** Walks the host's suffixes from most to least specific. */
  #lookup(index: Map<string, CompiledRule[]>, host: NormalizedHost): CompiledRule | null {
    if (index.size === 0) return null;

    // An IP literal has no domain hierarchy: 192.168.1.1 is not "a subdomain of
    // 168.1.1". Walking its labels the way we walk a hostname's would let a rule
    // like `1.1` swallow half the internet, so IPs match exactly or not at all.
    const labels = isIpLiteral(host) ? [host] : host.split('.');
    for (let i = 0; i < labels.length; i++) {
      const candidate = labels.slice(i).join('.');
      const rules = index.get(candidate);
      if (rules === undefined) continue;

      const isExact = i === 0;
      for (const rule of rules) {
        // `*.example.com` must not match the apex itself.
        if (isExact && rule.subdomainsOnly) continue;
        return rule;
      }
    }
    return null;
  }
}

function indexByHost(rules: readonly CompiledRule[]): Map<string, CompiledRule[]> {
  const map = new Map<string, CompiledRule[]>();
  for (const rule of rules) {
    const existing = map.get(rule.host);
    if (existing) existing.push(rule);
    else map.set(rule.host, [rule]);
  }
  return map;
}
