import { createHash } from 'node:crypto';
import {
  allowRuleHosts,
  expandCategories,
  hostOnlySinkableDenyHosts,
  isLoopback,
  normalizeHost,
  baseDomain,
  type NormalizedHost,
} from '@cloak/shared';
import type {
  EnforcementPlan,
  Enforcer,
  EnforcementHealth,
} from '../service/enforcer.js';
import { HEALTHY } from '../service/enforcer.js';
import type { CommandRunner, FileStore } from './ports.js';
import { defaultHostsPath } from './ports.js';
import { type EnforcementJournal } from './journal.js';
import { SEEDED_DISTRACTIONS } from './blocklist.js';
import { YOUTUBE_HOSTS } from '../service/youtube-guard.js';

/**
 * The fast blocking layer.
 *
 * Cloak owns exactly one delimited block in the hosts file and nothing else in
 * it. That constraint is the whole design: the hosts file is a file the user also
 * owns, that other software also edits, and that survives uninstalling Cloak. A
 * restore that rewrote the file from a backup would silently destroy whatever the
 * user or their VPN client added while a session was running, so restore is
 * surgical — cut out the block, leave every other byte exactly as found.
 *
 * The backup and its checksum exist to *report* on that, not to overwrite with
 * it: a mismatch means the rest of the file changed, which is information, not
 * grounds for throwing the user's edits away.
 *
 * ## What this layer can and cannot do
 *
 * It blocks whole domains, by name, for every application on the machine at
 * once. That is its strength and it is the entire extent of it. It cannot see
 * URLs, so it cannot allow one page of a site and block another. And it has no
 * wildcard: there is no line you can write in a hosts file that means "sink
 * everything", so it cannot express an allowlist at all — only a list of names
 * to sink.
 *
 * Nothing else in Cloak makes up that difference. An earlier version of this
 * comment said the firewall did, which was wrong and worth stating plainly:
 * the firewall allows and blocks by PROGRAM, not by destination, so a browser
 * it lets through reaches every site on the internet. Under an allowlist policy
 * this layer therefore carries the seeded distraction list — a concrete set of
 * names — and the browser extension is the only layer that can turn a list of
 * allowed sites into an actual allowlist. See `docs/ENFORCEMENT.md`.
 */

export const HOSTS_ADAPTER = 'hosts';
const OPEN_PREFIX = '# >>> CLOAK SESSION';
const CLOSE_PREFIX = '# <<< CLOAK SESSION';
const SINK = '0.0.0.0';

export interface HostsEnforcerOptions {
  readonly files: FileStore;
  readonly runner: CommandRunner;
  readonly journal: EnforcementJournal;
  readonly hostsPath?: string | undefined;
  readonly backupPath?: string | undefined;
  /** Renders the "auto-removed at" label. Injected so tests are not clock-dependent. */
  readonly endsAtLabel?: (() => string) | undefined;
}

export class HostsEnforcer implements Enforcer {
  readonly name = HOSTS_ADAPTER;
  readonly #files: FileStore;
  readonly #runner: CommandRunner;
  readonly #journal: EnforcementJournal;
  readonly #hostsPath: string;
  readonly #backupPath: string;
  readonly #label: () => string;

  constructor(options: HostsEnforcerOptions) {
    this.#files = options.files;
    this.#runner = options.runner;
    this.#journal = options.journal;
    this.#hostsPath = options.hostsPath ?? defaultHostsPath();
    this.#backupPath = options.backupPath ?? `${this.#hostsPath}.cloak-backup`;
    this.#label = options.endsAtLabel ?? ((): string => 'session end');
  }

  get hostsPath(): string {
    return this.#hostsPath;
  }

  async apply(plan: EnforcementPlan): Promise<void> {
    const current = this.#files.read(this.#hostsPath) ?? '';
    const eol = detectEol(current);
    const withoutOurs = stripCloakBlock(current);

    // Back up the file as it is without our block — the state to return it to.
    // Written once: a later apply must not capture a file we have already
    // modified, and re-applying happens on every watchdog restart.
    if (!this.#files.exists(this.#backupPath)) {
      this.#files.write(this.#backupPath, withoutOurs);
    }

    const hosts = blockedHostsFor(plan);
    const block = renderBlock(plan.sessionId, hosts, this.#label(), eol);

    // R3: the undo record lands on disk before the file is touched, so a crash
    // one line below this still leaves something that knows how to clean up.
    this.#journal.begin({
      adapter: HOSTS_ADAPTER,
      sessionId: plan.sessionId,
      data: {
        hostsPath: this.#hostsPath,
        backupPath: this.#backupPath,
        backupSha256: sha256(withoutOurs),
        blockedCount: hosts.length,
      },
    });

    const next = hosts.length === 0 ? withoutOurs : joinBlock(withoutOurs, block, eol);
    this.#files.write(this.#hostsPath, next);
    await this.#flushDns();
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async verify(plan: EnforcementPlan): Promise<EnforcementHealth> {
    const current = this.#files.read(this.#hostsPath);
    if (current === null) {
      return { healthy: false, detail: 'The hosts file is missing.' };
    }
    const expected = blockedHostsFor(plan);
    if (expected.length === 0) return HEALTHY;

    const block = extractCloakBlock(current);
    if (block === null) {
      return {
        healthy: false,
        detail: 'The Cloak block was removed from the hosts file.',
      };
    }
    const present = new Set(hostsInBlock(block));
    const missing = expected.filter((h) => !present.has(h));
    if (missing.length > 0) {
      const shown = missing.slice(0, 3).join(', ');
      const more = missing.length > 3 ? ` and ${String(missing.length - 3)} more` : '';
      return { healthy: false, detail: `Blocked entries are missing: ${shown}${more}.` };
    }
    return HEALTHY;
  }

  async restore(): Promise<void> {
    const current = this.#files.read(this.#hostsPath);
    if (current !== null) {
      // Surgical: remove our block, keep everything else byte for byte, including
      // anything the user added while the session was running.
      const cleaned = stripCloakBlock(current);
      if (cleaned !== current) this.#files.write(this.#hostsPath, cleaned);
    }
    this.#journal.complete(HOSTS_ADAPTER);
    await this.#flushDns();
  }

  /**
   * Did the rest of the file change while we held the block?
   *
   * Reported, never acted on. Restore preserves the difference either way; this
   * exists so the protection panel can say the file was edited during a session.
   */
  backupMatchesRemainder(): boolean | null {
    const backup = this.#files.read(this.#backupPath);
    const current = this.#files.read(this.#hostsPath);
    if (backup === null || current === null) return null;
    return sha256(stripCloakBlock(current)) === sha256(backup);
  }

  async #flushDns(): Promise<void> {
    await this.#runner.run('ipconfig', ['/flushdns']);
  }
}

// ── pure helpers, so the block format itself is testable ────────────────────

/** Every host the hosts layer should sink for this plan. */
export function blockedHostsFor(plan: EnforcementPlan): readonly string[] {
  const { websites } = plan.policy;
  const allowed = new Set<string>();
  for (const rule of websites.allow) {
    const host = normalizeHost(rule.replace(/^\*\./, ''));
    if (host !== null) {
      allowed.add(host);
      allowed.add(baseDomain(host));
    }
  }

  // A URL-rule exception — `reddit.com/r/study/*` allowed inside a blocked
  // reddit.com — can only open if the browser can reach the host at all, and a
  // hosts entry is all or nothing. So while the website filter is positively
  // known to be running, each host an `allow` URL rule names is left to the
  // extension, which enforces the rest of that host itself: the same hand-off
  // `fortressGoverns` makes for YouTube below, and widened to the base domain
  // the same way a plain `allow` entry above is.
  //
  // "Positively known" means an allowlist level only. Below one no heartbeat is
  // required, so `blockWebsitesOutright` reads false whether or not any filter
  // exists — handing a host to an extension that may not be installed would
  // quietly unblock it. With the filter absent the hand-off stops and the whole
  // host is sunk again: fail closed, exceptions and all (R4).
  if (plan.capabilities.websiteAllowlist && !plan.blockWebsitesOutright) {
    for (const rule of allowRuleHosts(websites)) {
      const host = normalizeHost(rule);
      if (host !== null) {
        allowed.add(host);
        allowed.add(baseDomain(host));
      }
    }
  }

  // Hosts that go in regardless of the allowlist, because no `allow` entry can
  // exempt them. See the YouTube case below.
  const forced = new Set<string>();
  const candidates: string[] = [];
  for (const rule of websites.deny) candidates.push(rule);
  for (const host of expandCategories(websites.denyCategories)) candidates.push(host);

  // Under an allowlist policy the hosts file cannot say "block everything", so it
  // carries the seeded distraction list instead — the sites people actually lose
  // afternoons to. This is a denylist standing in for an allowlist, and the
  // substitution is lossy: a site nobody thought to seed stays reachable. The
  // extension is what closes that gap; this makes the common case fail instantly,
  // machine-wide, without waiting for a browser to be involved.
  if (plan.capabilities.websiteAllowlist) {
    for (const host of SEEDED_DISTRACTIONS) candidates.push(host);
  }

  // The website filter is confirmed absent (parity plan phase 11b: the
  // heartbeat went quiet, an unsupported browser is open, or incognito was
  // never granted — see `youtube-guard.ts`'s `websiteFilterStatus`). Every
  // `urlRules` deny that reduces to a plain host joins the sink here, exactly
  // like the YouTube case below: unconditionally, so it is never exempted by
  // an `allow` entry that only ever meant "allow the *filtered* version of
  // this". Path- and keyword-scoped denies have no hosts-file equivalent at
  // all and stay unenforced while the extension is down — see
  // `hostOnlySinkableDenyHosts`'s own doc for why.
  if (plan.blockWebsitesOutright) {
    for (const host of hostOnlySinkableDenyHosts(websites)) candidates.push(host);
  }

  // The filter is not running and the policy would rather lose YouTube than serve
  // it unfiltered. Added here rather than in the policy so it can appear and
  // disappear during a session as the extension comes and goes — and added
  // *after* the allowlist is built, so it is not exempted by an `allow` entry:
  // "allow youtube.com" means "allow the filtered YouTube", and there isn't one.
  if (plan.blockYouTubeOutright) {
    for (const host of YOUTUBE_HOSTS) forced.add(host);
  }

  /**
   * YouTube is governed by the Fortress rather than by this list.
   *
   * `youtube.com` is a seeded distraction, and under an allowlist policy every
   * seeded distraction is sunk here — which quietly made the Fortress impossible.
   * The shipped Study profile turns the Fortress on and approves four channels,
   * and it was sinking youtube.com at the same time, so 3Blue1Brown was
   * unreachable in the profile that explicitly allows it. The feature could never
   * have worked in the configuration it ships in.
   *
   * So when the Fortress is on *and* the filter is running, YouTube is left
   * reachable and the extension decides what happens inside it. When the filter
   * is not running, `blockYouTubeOutright` sinks the lot below — the two branches
   * are exhaustive, and there is no state where YouTube is both unreachable and
   * expected to be filtered.
   */
  const fortressGoverns = plan.policy.youtube.enabled && !plan.blockYouTubeOutright;

  const out = new Set<string>();
  for (const candidate of candidates) {
    const host = normalizeHost(candidate.replace(/^\*\./, ''));
    if (host === null) continue;
    // Never sink loopback: that is how you make a machine unable to talk to
    // itself, and Cloak's own service listens there.
    if (isLoopback(host)) continue;
    if (fortressGoverns && isYouTubeHost(host)) continue;
    if (allowed.has(host) || allowed.has(baseDomain(host))) continue;
    out.add(host);
    if (!host.startsWith('www.')) out.add(`www.${host}`);
  }
  for (const host of forced) {
    out.add(host);
    if (!host.startsWith('www.')) out.add(`www.${host}`);
  }
  return [...out].sort();
}

/**
 * Does this host belong to YouTube, for the purposes of the rule above?
 *
 * Compared on the base domain, so `www.youtube.com` and `m.youtube.com` are
 * recognised without listing every subdomain anyone might write.
 */
function isYouTubeHost(host: NormalizedHost): boolean {
  const base = baseDomain(host);
  for (const raw of YOUTUBE_HOSTS) {
    const known = normalizeHost(raw);
    if (known === null) continue;
    if (known === host || baseDomain(known) === base) return true;
  }
  return false;
}

export function renderBlock(
  sessionId: string,
  hosts: readonly string[],
  endsAt: string,
  eol = '\n',
): string {
  const open = `${OPEN_PREFIX} ${sessionId} — DO NOT EDIT — auto-removed at ${endsAt} >>>`;
  const close = `${CLOSE_PREFIX} ${sessionId} <<<`;
  const lines = [open, ...hosts.map((h) => `${SINK} ${h}`), close];
  return lines.join(eol);
}

/** Removes any Cloak block, including one left by an earlier session. */
export function stripCloakBlock(contents: string): string {
  const eol = detectEol(contents);
  const lines = contents.split(/\r?\n/);
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (!inside && line.startsWith(OPEN_PREFIX)) {
      inside = true;
      // Drop a blank separator line we added above the block, so repeated
      // apply/restore cycles do not grow the file by one line each time.
      while (out.length > 0 && out[out.length - 1] === '') out.pop();
      continue;
    }
    if (inside) {
      if (line.startsWith(CLOSE_PREFIX)) inside = false;
      continue;
    }
    out.push(line);
  }
  // An unterminated block (power lost mid-write) means everything after the
  // opening marker was ours; dropping it is correct.
  return out.join(eol);
}

export function extractCloakBlock(contents: string): string | null {
  const lines = contents.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(OPEN_PREFIX));
  if (start === -1) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith(CLOSE_PREFIX));
  if (end === -1) return null;
  return lines.slice(start, end + 1).join('\n');
}

export function hostsInBlock(block: string): readonly string[] {
  const out: string[] = [];
  for (const line of block.split(/\r?\n/)) {
    const match = /^0\.0\.0\.0\s+(\S+)$/.exec(line.trim());
    if (match?.[1] !== undefined) out.push(match[1]);
  }
  return out;
}

function joinBlock(base: string, block: string, eol: string): string {
  // Whether the file ended with a newline is part of its bytes, so the block
  // inherits that rather than imposing one. Always appending an EOL here made
  // apply→restore leave the file one byte longer than it started, which is a
  // small difference and a real R2 failure: "byte-identical after a session" is
  // the promise, and a checksum does not care that the byte was only a newline.
  const hadTrailingNewline = /[\r\n]$/.test(base);
  const trimmed = base.replace(/[\r\n]+$/, '');
  const separator = trimmed === '' ? '' : `${eol}${eol}`;
  return `${trimmed}${separator}${block}${hadTrailingNewline ? eol : ''}`;
}

/** Windows writes CRLF here; preserving it keeps the file's own convention. */
function detectEol(contents: string): string {
  return contents.includes('\r\n') ? '\r\n' : '\n';
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
