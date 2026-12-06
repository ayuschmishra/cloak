/**
 * Which host to report for a tab-focus dwell (parity plan phase 13).
 *
 * `background.ts` owns the actual `chrome.tabs`/`chrome.windows` event wiring
 * and the `chrome.storage.session` persistence that survives an MV3 worker
 * being torn down and revived — the same pattern `policy-client.ts` already
 * uses for policy state. What lives here is the one pure decision: is this
 * URL a host worth reporting at all. The start/end bookkeeping itself is
 * `advanceDwell` in `@cloak/shared`, shared with the core's foreground-app
 * tracking rather than duplicated.
 */
import { isLoopback, isPrivateNetwork, normalizeHost } from '@cloak/shared';

/** Schemes worth reporting. Matches `navigation.ts`'s own `DECIDABLE_SCHEMES` minus `file:` — a local file has no host to report. */
const REPORTABLE_SCHEMES = new Set(['http:', 'https:']);

/**
 * The host to report for a URL, or `null` if it is not one worth reporting —
 * browser chrome, another extension, `data:`/`blob:`, a local file, loopback,
 * or a private-network address (a home router's admin page is not "where the
 * time went" in any useful sense, the same reasoning `WebsitePolicy.
 * allowLoopback`/`allowPrivateNetwork` already carry for blocking).
 */
export function hostToReport(url: string | undefined): string | null {
  if (url === undefined || url === '') return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!REPORTABLE_SCHEMES.has(parsed.protocol)) return null;
  const host = normalizeHost(url);
  if (host === null) return null;
  if (isLoopback(host) || isPrivateNetwork(host)) return null;
  return host;
}
