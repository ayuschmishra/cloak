/**
 * Host normalisation.
 *
 * Everything that reaches the matchers — user-typed rules, URLs from the browser
 * extension, hostnames from the DNS layer — goes through here first, so a rule and
 * a request are always compared in the same shape. Getting this wrong is how
 * allowlists leak, so it is deliberately strict and heavily tested.
 */

/** A hostname reduced to canonical form: lowercase, punycode, no trailing dot, no port. */
export type NormalizedHost = string & { readonly __brand: 'NormalizedHost' };

/**
 * A scheme is only a scheme when followed by `//`.
 *
 * Without that requirement, `example.com:8443` looks like the scheme `example.com:`
 * and the whole host is lost — which silently turned a legitimate allowlist entry
 * into "unparseable", i.e. blocked.
 */
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/**
 * Parses user input into a URL, coping with the shapes people actually type.
 *
 * Exported because the YouTube matcher needs the same leniency; two slightly
 * different parsers would be two slightly different answers about what is allowed.
 */
export function toUrl(input: string): URL | null {
  let raw = input.trim();
  if (raw === '') return null;
  if (/\s/.test(raw)) return null;
  // A path is not a host. Left alone, `https://` + `/x/y` yields the host "x".
  if (raw.startsWith('/')) return null;

  const scheme = HAS_SCHEME.test(raw);

  // The URL parser rejects bare IPv6; it only accepts the bracketed form.
  if (!scheme && !raw.startsWith('[') && (raw.match(/:/g)?.length ?? 0) >= 2) {
    raw = `[${raw}]`;
  }

  try {
    return new URL(scheme ? raw : `https://${raw}`);
  } catch {
    return null;
  }
}

/**
 * Accepts a full URL (`https://Example.com:8443/x`) or a bare host (`Example.com.`)
 * and returns the canonical hostname, or `null` if it cannot be parsed.
 *
 * IPv6 literals come back without their brackets (`::1`, not `[::1]`).
 */
export function normalizeHost(input: string): NormalizedHost | null {
  const url = toUrl(input);
  if (url === null) return null;

  let host = url.hostname.toLowerCase();
  if (host === '') return null;

  // The URL parser keeps IPv6 in brackets; strip them for consistent comparison.
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }

  // A single trailing dot is the explicit-root form of a domain and is equivalent.
  while (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') return null;

  // Reject empty labels ("a..b") which would otherwise defeat suffix matching.
  if (host.includes('..')) return null;

  return host as NormalizedHost;
}

/** A parsed allow/deny entry. */
export interface HostRule {
  /** The canonical host the rule is anchored to. */
  readonly host: NormalizedHost;
  /** `*.example.com` — matches subdomains but not the apex. */
  readonly subdomainsOnly: boolean;
  /** The rule exactly as the user typed it, for display in the UI. */
  readonly source: string;
}

/** Parses one allow/deny entry. Returns `null` for entries that cannot be understood. */
export function parseHostRule(rule: string): HostRule | null {
  const raw = rule.trim();
  if (raw === '') return null;

  const subdomainsOnly = raw.startsWith('*.');
  const body = subdomainsOnly ? raw.slice(2) : raw;

  const host = normalizeHost(body);
  if (host === null) return null;

  return { host, subdomainsOnly, source: raw };
}

/**
 * Does `host` fall under `rule`?
 *
 * `example.com`   matches `example.com`, `www.example.com`, `a.b.example.com`
 *                 and NOT `notexample.com` or `example.com.attacker.net`.
 * `*.example.com` matches the subdomains but not the apex.
 *
 * The `.` in the suffix check is what stops `notexample.com` from matching —
 * the classic allowlist bypass.
 */
export function hostMatchesRule(host: NormalizedHost, rule: HostRule): boolean {
  if (host === rule.host) return !rule.subdomainsOnly;
  return host.endsWith(`.${rule.host}`);
}

// ─────────────────────────────────────────────────────── address classification ──

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function ipv4Octets(host: string): [number, number, number, number] | null {
  const m = IPV4.exec(host);
  if (!m) return null;
  const parts = [m[1], m[2], m[3], m[4]].map((p) => Number(p));
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts as [number, number, number, number];
}

const LOOPBACK_NAMES = new Set(['localhost', 'ip6-localhost', 'ip6-loopback']);

/** 127.0.0.0/8, ::1, localhost and friends. */
export function isLoopback(host: NormalizedHost): boolean {
  if (LOOPBACK_NAMES.has(host)) return true;
  if (host.endsWith('.localhost')) return true;
  if (host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
  const v4 = ipv4Octets(host);
  return v4 !== null && v4[0] === 127;
}

/** RFC1918 space, link-local, and the conventional local TLDs. */
export function isPrivateNetwork(host: NormalizedHost): boolean {
  if (/\.(local|lan|internal|home|intranet)$/.test(host)) return true;
  // Unique local addresses fc00::/7
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
  // Link-local fe80::/10
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true;

  const v4 = ipv4Octets(host);
  if (v4 === null) return false;
  const [a, b] = v4;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 0) return true;
  return false;
}

/** True for a bare IP literal, which no domain rule should ever match by suffix. */
export function isIpLiteral(host: NormalizedHost): boolean {
  if (ipv4Octets(host) !== null) return true;
  return host.includes(':');
}

/**
 * The registrable part of a host, best-effort without a public-suffix list.
 * Used only for display grouping, never for access decisions.
 */
export function baseDomain(host: NormalizedHost): string {
  if (isIpLiteral(host)) return host;
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  const last2 = labels.slice(-2).join('.');
  // Handle the common two-part suffixes without shipping a full PSL.
  if (/^(co|com|org|net|gov|edu|ac|or|ne|go)\.[a-z]{2}$/.test(last2)) {
    return labels.slice(-3).join('.');
  }
  return last2;
}
