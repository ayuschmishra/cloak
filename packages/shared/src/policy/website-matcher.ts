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
  toUrl,
  type NormalizedHost,
} from './normalize.js';

/**
 * The browser extension's website filter (parity plan phase 11a).
 *
 * `domain-matcher.ts` is what the hosts file works from, and it can only ever
 * see a host: DNS has no notion of a path. This module is for the layer that
 * *does* see the full URL — the extension — and it has to answer questions the
 * hosts file structurally cannot: "block reddit.com but not reddit.com/r/study",
 * "block anything with 'exam' in the URL", "allow example.<any TLD>".
 *
 * That per-block exception is the reason this is most-specific-match-wins
 * rather than `domain-matcher.ts`'s deny-always-wins: a plain "deny always
 * wins" model has no way to carve a narrower allowance out of a broader deny.
 * Here, a `deny` on `reddit.com` and an `allow` on `reddit.com/r/study/*` both
 * match `reddit.com/r/study/x`, and the allow wins because it says more about
 * the request — see {@link specificity} for exactly what "more" means.
 */

type Verdict = 'allow' | 'deny';
type RuleOrigin = 'explicit' | 'category' | 'dependency' | 'url-rule';

interface MatchSubject {
  readonly host: NormalizedHost | null;
  readonly hrefLower: string;
  readonly pathAndQueryLower: string;
  readonly isFile: boolean;
}

interface CompiledRule {
  readonly verdict: Verdict;
  readonly origin: RuleOrigin;
  readonly source: string;
  readonly specificity: number;
  readonly test: (subject: MatchSubject) => boolean;
}

/**
 * How much a rule says about the request, as one comparable integer.
 *
 * Built from two things, in strict priority order — a rule that constrains the
 * path *always* outranks one that does not, no matter how long either pattern
 * is, and only within the same shape does character count act as a tiebreak:
 *
 *   tier        (0-5, see below) × 1_000_000
 * + concreteness (wildcards excluded from the count)
 *
 * Tiers, least to most specific: a blanket wildcard (`*`, `*.*`) matches
 * everything and so outranks nothing; a keyword narrows that to URLs
 * containing some text; a TLD wildcard (`example.*`) narrows to one name on
 * any suffix; an exact or subdomains-only host narrows to one name on one
 * suffix; a `file://` pattern sits alongside those (it never competes with a
 * host pattern — a subject is either a file URL or it is not); and anything
 * with a path or query glob outranks every path-less form, because "this host,
 * this path" is a strictly narrower claim than "this host, any path".
 */
const TIER = {
  everything: 0,
  keyword: 1,
  tldWildcard: 2,
  host: 3,
  file: 4,
  pathScoped: 5,
} as const;

const TIER_WEIGHT = 1_000_000;

function specificity(tier: number, concreteness: number): number {
  return tier * TIER_WEIGHT + concreteness;
}

/** Counts the characters a wildcard pattern actually commits to. */
function concreteChars(pattern: string): number {
  return pattern.replace(/\*/g, '').length;
}

/**
 * Does `host` fall under a rule anchored at `ruleHost`?
 *
 * Same rule as `domain-matcher.ts`'s suffix walk, and for the same reason: an
 * IP literal has no domain hierarchy, so `192.168.1.1` must never match a rule
 * written as `1.1` just because the string happens to end that way — the
 * classic allowlist-suffix bypass. An IP only ever matches a rule that names
 * it exactly.
 */
function suffixMatch(
  host: NormalizedHost,
  ruleHost: NormalizedHost,
  subdomainsOnly: boolean,
): boolean {
  if (isIpLiteral(host)) return !subdomainsOnly && host === ruleHost;
  if (host === ruleHost) return !subdomainsOnly;
  return host.endsWith(`.${ruleHost}`);
}

/** Converts a `*`-wildcard glob into an anchored, case-sensitive `RegExp`. */
function globToRegExp(glob: string): RegExp {
  const escape = /[.+^${}()|[\]\\]/g;
  const parts = glob.split('*').map((part) => part.replace(escape, '\\$&'));
  return new RegExp(`^${parts.join('.*')}$`);
}

interface HostMatcher {
  readonly test: (host: NormalizedHost) => boolean;
  readonly tier: number;
  readonly concreteness: number;
}

/**
 * Parses the host half of a pattern (everything before an optional `/`).
 *
 * Recognises, in order: the blanket wildcard, `*.`-prefixed subdomains-only,
 * `.`-suffixed any-TLD, a plain host (apex + subdomains, same as
 * `domain-matcher.ts`), and finally a surgical glob for a `*` anywhere else —
 * that last form matches the host exactly as written, with no implicit
 * subdomain widening, because a wildcard placed mid-label is already a
 * deliberately narrow ask.
 *
 * The any-TLD form treats the suffix as exactly one label (`example.*` matches
 * `example.com`, not `example.co.uk`'s two-label suffix). Cloak ships no public
 * suffix list, so multi-label TLDs need to be written out, the same
 * simplification `baseDomain()` already makes.
 */
function parseHostPattern(raw: string): HostMatcher | null {
  const hostPart = raw.toLowerCase();

  if (hostPart === '*' || hostPart === '*.*') {
    return { test: () => true, tier: TIER.everything, concreteness: 0 };
  }

  if (hostPart.startsWith('*.') && !hostPart.slice(2).includes('*')) {
    const host = normalizeHost(hostPart.slice(2));
    if (host === null) return null;
    return {
      test: (h) => suffixMatch(h, host, true),
      tier: TIER.host,
      concreteness: concreteChars(host),
    };
  }

  if (hostPart.endsWith('.*') && !hostPart.slice(0, -2).includes('*')) {
    const base = hostPart.slice(0, -2);
    if (base === '') return null;
    return {
      test: (h) => {
        const labels = h.split('.');
        if (labels.length < 2) return false;
        const withoutTld = labels.slice(0, -1).join('.');
        return withoutTld === base || withoutTld.endsWith(`.${base}`);
      },
      tier: TIER.tldWildcard,
      concreteness: concreteChars(base),
    };
  }

  if (!hostPart.includes('*')) {
    const host = normalizeHost(hostPart);
    if (host === null) return null;
    return {
      test: (h) => suffixMatch(h, host, false),
      tier: TIER.host,
      concreteness: concreteChars(host),
    };
  }

  const regex = globToRegExp(hostPart);
  return {
    test: (h) => regex.test(h),
    tier: TIER.host,
    concreteness: concreteChars(hostPart),
  };
}

/** Compiles one plain host string (an `allow`/`deny`/category/dependency entry). */
function compileHostOnly(
  source: string,
  verdict: Verdict,
  origin: RuleOrigin,
): CompiledRule | null {
  const parsed = parseHostRule(source);
  if (parsed === null) return null;
  const host = parsed.host;
  const subdomainsOnly = parsed.subdomainsOnly;
  return {
    verdict,
    origin,
    source,
    specificity: specificity(TIER.host, concreteChars(host)),
    test: (s) =>
      !s.isFile && s.host !== null && suffixMatch(s.host, host, subdomainsOnly),
  };
}

/** Compiles one `WebsitePolicy.urlRules` entry — the rich, extension-only form. */
function compileUrlRule(pattern: string, verdict: Verdict): CompiledRule | null {
  const raw = pattern.trim();
  if (raw === '') return null;
  const lower = raw.toLowerCase();

  if (lower.startsWith('keyword:')) {
    const text = raw.slice('keyword:'.length).trim().toLowerCase();
    if (text === '') return null;
    return {
      verdict,
      origin: 'url-rule',
      source: raw,
      specificity: specificity(TIER.keyword, text.length),
      test: (s) => !s.isFile && s.hrefLower.includes(text),
    };
  }

  if (lower.startsWith('file://')) {
    const regex = globToRegExp(lower);
    return {
      verdict,
      origin: 'url-rule',
      source: raw,
      specificity: specificity(TIER.file, concreteChars(lower)),
      test: (s) => s.isFile && regex.test(s.hrefLower),
    };
  }

  const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = withoutScheme.indexOf('/');
  const hostPart = slash === -1 ? withoutScheme : withoutScheme.slice(0, slash);
  const pathPart = slash === -1 ? null : withoutScheme.slice(slash);

  const hostMatcher = parseHostPattern(hostPart);
  if (hostMatcher === null) return null;

  if (pathPart === null) {
    return {
      verdict,
      origin: 'url-rule',
      source: raw,
      specificity: specificity(hostMatcher.tier, hostMatcher.concreteness),
      test: (s) => !s.isFile && s.host !== null && hostMatcher.test(s.host),
    };
  }

  const pathLower = pathPart.toLowerCase();
  const pathRegex = globToRegExp(pathLower);
  return {
    verdict,
    origin: 'url-rule',
    source: raw,
    // Within the path-scoped tier, both halves count: a longer, more concrete
    // host still tips the balance between two rules that both narrow the path.
    specificity: specificity(
      TIER.pathScoped,
      hostMatcher.concreteness * 4 + concreteChars(pathLower),
    ),
    test: (s) =>
      !s.isFile &&
      s.host !== null &&
      hostMatcher.test(s.host) &&
      pathRegex.test(s.pathAndQueryLower),
  };
}

function buildSubject(input: string): MatchSubject | null {
  const url = toUrl(input);
  if (url === null) return null;
  const isFile = url.protocol === 'file:';
  const host = isFile ? null : normalizeHost(input);
  if (!isFile && host === null) return null;
  return {
    host,
    hrefLower: url.href.toLowerCase(),
    pathAndQueryLower: (url.pathname + url.search).toLowerCase(),
    isFile,
  };
}

/**
 * A `WebsitePolicy` compiled into the flat, scored rule list `decide()` needs.
 *
 * Compile once per policy change and reuse: the extension calls `decide()` on
 * every navigation, and rebuilding a few hundred rules' worth of regexes on
 * each one would be wasted work the background script feels as latency.
 */
export class CompiledWebsiteRules {
  readonly #policy: WebsitePolicy;
  readonly #rules: readonly CompiledRule[];
  readonly invalidRules: readonly string[];

  private constructor(policy: WebsitePolicy, rules: CompiledRule[], invalid: string[]) {
    this.#policy = policy;
    this.#rules = rules;
    this.invalidRules = Object.freeze(invalid);
  }

  static compile(policy: WebsitePolicy): CompiledWebsiteRules {
    const invalid: string[] = [];
    const rules: CompiledRule[] = [];

    const addHost = (source: string, verdict: Verdict, origin: RuleOrigin): void => {
      const compiled = compileHostOnly(source, verdict, origin);
      if (compiled === null) invalid.push(source);
      else rules.push(compiled);
    };

    for (const r of policy.allow) addHost(r, 'allow', 'explicit');
    for (const r of expandCategories(policy.allowCategories))
      addHost(r, 'allow', 'category');
    for (const r of policy.deny) addHost(r, 'deny', 'explicit');
    for (const r of expandCategories(policy.denyCategories))
      addHost(r, 'deny', 'category');

    if (policy.allowDependencies) {
      // Snapshot the explicit + category allow hosts before widening, so
      // dependencies of dependencies don't cascade — same rule as domain-matcher.ts.
      const seedHosts = new Set<NormalizedHost>();
      for (const source of [
        ...policy.allow,
        ...expandCategories(policy.allowCategories),
      ]) {
        const parsed = parseHostRule(source);
        if (parsed !== null) seedHosts.add(parsed.host);
      }
      for (const host of seedHosts) {
        for (const dep of dependenciesFor(host, baseDomain(host))) {
          addHost(dep, 'allow', 'dependency');
        }
      }
      for (const dep of UNIVERSAL_DEPENDENCIES) addHost(dep, 'allow', 'dependency');
    }

    for (const rule of policy.urlRules) {
      const compiled = compileUrlRule(rule.pattern, rule.action);
      if (compiled === null) invalid.push(rule.pattern);
      else rules.push(compiled);
    }

    return new CompiledWebsiteRules(policy, rules, invalid);
  }

  /**
   * Decide whether a URL may be reached.
   *
   * Malformed input is blocked, not ignored — R4: uncertainty stays closed.
   */
  decide(input: string): Decision {
    const subject = buildSubject(input);
    if (subject === null) return block('malformed-input', input);

    let best: CompiledRule | null = null;
    for (const rule of this.#rules) {
      if (!rule.test(subject)) continue;
      if (best === null || rule.specificity > best.specificity) {
        best = rule;
      } else if (rule.specificity === best.specificity && rule.verdict === 'deny') {
        // Equal claim, opposing verdicts: fail closed (R4).
        best = rule;
      }
    }

    if (best !== null) {
      if (best.verdict === 'deny') {
        switch (best.origin) {
          case 'explicit':
            return block('explicit-deny', best.source);
          case 'category':
            return block('category-deny', best.source);
          case 'url-rule':
            return block('url-rule-deny', best.source);
          case 'dependency':
            // Dependencies only ever widen `allow`; a deny can never carry this origin.
            return block('explicit-deny', best.source);
        }
      }
      switch (best.origin) {
        case 'explicit':
          return allow('explicit-allow', best.source);
        case 'category':
          return allow('category-allow', best.source);
        case 'dependency':
          return allow('dependency-allow', best.source);
        case 'url-rule':
          return allow('url-rule-allow', best.source);
      }
    }

    if (subject.host !== null) {
      if (this.#policy.allowLoopback && isLoopback(subject.host)) {
        return allow('loopback-allow', subject.host);
      }
      if (this.#policy.allowPrivateNetwork && isPrivateNetwork(subject.host)) {
        return allow('private-network-allow', subject.host);
      }
    }

    return this.#policy.defaultAction === 'allow'
      ? allow('default-allow', null)
      : block('default-block', null);
  }
}

/**
 * Decides one URL against a website policy, compiling fresh each call.
 *
 * For a one-off check — the policy preview, a test — this is simpler than
 * standing up a `CompiledWebsiteRules`. A caller deciding many URLs against the
 * same policy (the extension's background script) should compile once instead.
 */
export function decideWebsite(input: string, policy: WebsitePolicy): Decision {
  return CompiledWebsiteRules.compile(policy).decide(input);
}

/**
 * The `urlRules` deny entries that reduce to nothing more than a host —
 * no path, no keyword, no glob beyond the `*.` subdomains-only prefix
 * `domain-matcher.ts` already understands — so the hosts-file layer can fold
 * them in when it needs to (parity plan phase 11b: the extension going quiet
 * or an unsupported browser being open).
 *
 * Anything richer — a path, a keyword, a mid-label or TLD wildcard, the
 * blanket `*`/`*.*` — has no hosts-file equivalent at all: a hosts entry is
 * one literal name, and none of those reduce to one. Those stay the
 * extension's alone to enforce, which is exactly the gap that makes an
 * unfiltered browser worth escalating about rather than shrugging off.
 */
export function hostOnlySinkableDenyHosts(policy: WebsitePolicy): readonly string[] {
  const out: string[] = [];
  for (const rule of policy.urlRules) {
    if (rule.action !== 'deny') continue;
    const raw = rule.pattern.trim();
    if (raw === '') continue;
    const lower = raw.toLowerCase();
    if (lower.startsWith('keyword:') || lower.startsWith('file://')) continue;

    const withoutScheme = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    if (withoutScheme.includes('/')) continue; // a path — extension-only

    const hostPart = withoutScheme.toLowerCase();
    if (hostPart === '*' || hostPart === '*.*') continue; // blanket wildcard
    if (hostPart.endsWith('.*')) continue; // any-TLD — many hosts, not one

    // Only a leading `*.` may remain; a `*` anywhere else is a surgical glob
    // with no single fixed name to sink.
    const body = hostPart.startsWith('*.') ? hostPart.slice(2) : hostPart;
    if (body === '' || body.includes('*')) continue;

    out.push(raw);
  }
  return out;
}

/**
 * The one fixed host each `urlRules` *allow* entry names, whether or not it
 * also names a path — `reddit.com/r/study/*` names `reddit.com`.
 *
 * The hosts layer needs this to keep an exception reachable: a hosts entry
 * sinks a whole name, so an allowed page on a sunk host can never open, however
 * correctly the extension decides it. See `blockedHostsFor` in core's
 * `enforce/hosts.ts` for when the hand-off applies and when it must not.
 *
 * Keyword and `file://` entries name no host. The blanket `*`/`*.*`, any-TLD
 * `example.*` and mid-label globs name many hosts or none in particular, and
 * handing every host to the extension would make the hosts layer nothing — so
 * all of those are skipped, the same split `hostOnlySinkableDenyHosts` makes.
 */
export function allowRuleHosts(policy: WebsitePolicy): readonly string[] {
  const out: string[] = [];
  for (const rule of policy.urlRules) {
    if (rule.action !== 'allow') continue;
    const lower = rule.pattern.trim().toLowerCase();
    if (lower === '' || lower.startsWith('keyword:') || lower.startsWith('file://')) {
      continue;
    }

    const hostPart = lower.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split('/')[0] ?? '';
    if (hostPart === '*' || hostPart === '*.*' || hostPart.endsWith('.*')) continue;

    const body = hostPart.startsWith('*.') ? hostPart.slice(2) : hostPart;
    if (body === '' || body.includes('*')) continue;

    out.push(body);
  }
  return out;
}
