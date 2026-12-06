/**
 * The seeded distraction list.
 *
 * Used only by the hosts layer, and only under an allowlist policy, where the
 * hosts file cannot express "block everything except these" and needs something
 * concrete to sink. Nothing else in Cloak turns this into a true allowlist —
 * the firewall gates programs, not destinations — so what this list buys is that
 * the sites people reach for reflexively fail instantly, for every application
 * on the machine, whether or not the extension is installed. The extension is
 * the layer that can actually allowlist; see `docs/ENFORCEMENT.md`.
 *
 * It is deliberately short and obvious. A long list would be a worse product: it
 * would take a position on what counts as a distraction, be wrong for most
 * people, and still miss whatever the user actually opens without thinking. The
 * user's own deny list and categories carry the rest, and anything here that a
 * user allows is dropped before it reaches the file.
 */
export const SEEDED_DISTRACTIONS: readonly string[] = Object.freeze([
  // Social
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'tiktok.com',
  'snapchat.com',
  'reddit.com',
  'tumblr.com',
  'pinterest.com',
  'threads.net',
  'linkedin.com',
  'quora.com',
  'discord.com',

  // Video and streaming
  'youtube.com',
  'netflix.com',
  'twitch.tv',
  'hulu.com',
  'primevideo.com',
  'disneyplus.com',
  'hotstar.com',
  'dailymotion.com',
  'vimeo.com',

  // Games
  'store.steampowered.com',
  'epicgames.com',
  'roblox.com',
  'chess.com',
  'lichess.org',
  'miniclip.com',
  'poki.com',
  'coolmathgames.com',

  // News and doomscrolling
  'news.ycombinator.com',
  'buzzfeed.com',
  '9gag.com',
  'imgur.com',

  // Shopping
  'amazon.com',
  'ebay.com',
  'aliexpress.com',
  'flipkart.com',
  'myntra.com',
  'etsy.com',
]);

/**
 * Browsers Cloak recognises.
 *
 * A catalogue, not an allowlist. Under default-deny outbound an application only
 * reaches the network if it has an explicit allow rule, and a rule needs a path —
 * so a browser Cloak has never heard of is a browser with no internet during a
 * session. The shipped profiles name only Chrome and Edge (see
 * `defaults.ts`'s `BASELINE_APPS`), which on a machine running Brave means
 * the user starts a focus session and finds their browser completely dead
 * while the protection panel reports everything healthy.
 *
 * Which browser someone uses has no bearing on what the policy blocks: the hosts
 * file, DNS pinning and the firewall all apply machine-wide, so permitting Brave
 * alongside Edge gives up nothing. It only stops the session from breaking for
 * people who did not pick the same browser as whoever wrote the defaults.
 *
 * At apply time this list is resolved against what is actually installed, and
 * only those get rules — so the catalogue can grow without cost.
 */
export { KNOWN_BROWSERS } from '@cloak/shared';

/**
 * DNS-over-HTTPS resolvers, blocked at the firewall.
 *
 * A browser with DoH enabled resolves names over HTTPS to one of these and never
 * consults the hosts file, so without this the fast layer is trivially skipped by
 * a setting the user may not even remember turning on. Blocking the endpoints is
 * belt to the registry policy's braces: the policy keys stop the browser asking,
 * and these stop it succeeding if the policy does not apply.
 *
 * Addresses only — a DoH block that resolved a hostname would be circular.
 */
export const DOH_RESOLVERS: readonly string[] = Object.freeze([
  // Cloudflare
  '1.1.1.1',
  '1.0.0.1',
  '2606:4700:4700::1111',
  '2606:4700:4700::1001',
  // Google
  '8.8.8.8',
  '8.8.4.4',
  '2001:4860:4860::8888',
  '2001:4860:4860::8844',
  // Quad9
  '9.9.9.9',
  '149.112.112.112',
  '2620:fe::fe',
  '2620:fe::9',
  // OpenDNS
  '208.67.222.222',
  '208.67.220.220',
  // AdGuard
  '94.140.14.14',
  '94.140.15.15',
  // NextDNS anycast
  '45.90.28.0',
  '45.90.30.0',
]);

/**
 * VPN and proxy clients blocked at Maximum.
 *
 * Not an attempt at completeness — that is unwinnable, and pretending otherwise
 * would be the kind of arms race design rule R6 rules out. It raises the cost of
 * the obvious route around a session; someone determined to tunnel out will, and
 * the stop code is the honest way to leave.
 */
export const VPN_EXECUTABLES: readonly string[] = Object.freeze([
  'openvpn.exe',
  'openvpn-gui.exe',
  'wireguard.exe',
  'nordvpn.exe',
  'expressvpn.exe',
  'protonvpn.exe',
  'surfshark.exe',
  'cyberghost.exe',
  'mullvad.exe',
  'tunnelbear.exe',
  'windscribe.exe',
  'hotspotshield.exe',
  'psiphon3.exe',
  'tor.exe',
  'torbrowser.exe',
]);

/**
 * Cloak's own installer and uninstaller, blocked by name while the matching
 * hard block is on (parity plan phase 9).
 *
 * Belt and braces, not the primary defence. The primary defence is the NSIS
 * uninstaller itself asking the service whether a session is locked and
 * refusing with a plain message naming the reset — but that installer does not
 * exist yet; it is built in phase 14. These names are what phase 14's build
 * must produce, so that its output and this list describe the same files. If
 * phase 14 ever renames the installer or uninstaller, this list has to move
 * with it or the "belt" half of the defence silently stops fitting.
 */
export const CLOAK_INSTALLER_EXECUTABLES: readonly string[] = Object.freeze([
  'cloak-setup.exe',
]);

/*
 * Deliberately not the generic `uninstall.exe` NSIS produces by default: half
 * the software on a Windows machine uses that exact name for its own
 * uninstaller, and a kill list that matches it would close all of them, not
 * just Cloak's. Phase 14's `.nsi` script must set an `OutFile` that matches
 * this constant instead of accepting the default.
 */
export const CLOAK_UNINSTALLER_EXECUTABLES: readonly string[] = Object.freeze([
  'cloak-uninstall.exe',
]);

/**
 * The classic User Accounts dialog, closed by name while `blockAccountSettings`
 * is on.
 *
 * Unlike `control.exe`/`mmc.exe`/`systemsettings.exe`, `netplwiz.exe` has no
 * other legitimate purpose to protect — it is entirely the dialog phase 9
 * blocks — so it needs no command-line or window-title scoping and lives here
 * as a plain name, next to the VPN and installer lists it is killed alongside.
 */
export const ACCOUNT_SETTINGS_KILL_LIST: readonly string[] = Object.freeze([
  'netplwiz.exe',
]);

/** Ports common VPN and proxy protocols use, blocked at Maximum. */
export const VPN_PORTS: readonly number[] = Object.freeze([
  1194, // OpenVPN UDP
  1723, // PPTP
  500, // IKEv2
  4500, // IPsec NAT-T
  51820, // WireGuard
  9001, // Tor
  9050, // Tor SOCKS
]);

/**
 * The extension ids the service will talk to.
 *
 * An MV3 extension's id is `SHA-256(DER SubjectPublicKeyInfo)`, truncated and
 * mapped onto `a`-`p` — see `scripts/generate-extension-key.mjs`, which
 * generated this one. Pinning the id in `packages/extension/src/manifest.json`
 * (the `key` field, the same public key this hash is over) is what makes
 * "Load unpacked" give the bundle this SAME id every time, on every machine,
 * rather than a fresh random one per load — a user-loaded extension has no
 * install-time signing step to fix an id the way a Web Store listing would.
 *
 * This is the load-bearing half of the bridge's authentication. Browsers set
 * `Origin` themselves and refuse to let script override it, so a web page cannot
 * claim to be an extension — which is exactly the attacker in scope for a server
 * listening on localhost inside a browser. A profile that insists on filtering
 * still fails closed against everything else: an unrecognised id is refused
 * exactly like a missing one.
 */
export const CLOAK_EXTENSION_IDS: readonly string[] = Object.freeze([
  'oofiohagocannoldohlnjehecoekebkm',
]);

/**
 * The Chromium-based browsers Cloak's extension actually targets (parity plan
 * phase 11b). Used to decide which running processes could plausibly be the
 * one heartbeating the bridge, so closing "the browser" when the filter goes
 * quiet closes the ones that might have had it, not every window on the
 * machine.
 *
 * Brave is here because Cloak has tested against it (see the S1 spike and
 * `catalogue.ts`'s own history); Edge and Chrome because they are what the
 * extension is built and pinned for. This list growing is safe — it only
 * ever widens which processes get closed on the escalation ladder's second
 * stage, never which get exempted from it.
 */
export const SUPPORTED_BROWSER_EXECUTABLES: readonly string[] = Object.freeze([
  'chrome.exe',
  'msedge.exe',
  'brave.exe',
]);

/**
 * Browsers a Chrome MV3 extension cannot run in at all, named explicitly
 * rather than inferred as "not one of the supported ones" (parity plan
 * phase 11b's own instruction — an unenumerated guess would eventually
 * flag some unrelated Electron app as a browser, which is exactly what
 * that phase's exit test 5 checks never happens).
 *
 * Firefox and its forks are Gecko-based; MV3 is a Chromium extension
 * manifest format and does not exist for them. Opera, Vivaldi and the listed
 * Chromium forks *can* run Chrome extensions in principle, but Cloak neither
 * ships nor tests one for them, so a copy of the extension being present
 * there is not something this product can rely on — the honest position is
 * "unsupported," not "probably fine."
 *
 * Deliberately not exhaustive. A browser missing from this list is simply not
 * flagged, which is the same fail-open-on-an-unknown-name shape
 * `catalogue.ts` already uses for the opposite problem (browsers to *offer*,
 * not browsers to *distrust*) — guessing wrong in either direction is worse
 * than a short, named, growable list.
 */
export const UNSUPPORTED_BROWSER_EXECUTABLES: readonly string[] = Object.freeze([
  'firefox.exe',
  'librewolf.exe',
  'waterfox.exe',
  'floorp.exe',
  'zen.exe',
  'opera.exe',
  'opera_gx.exe',
  'vivaldi.exe',
  'chromium.exe',
  'arc.exe',
  'thorium.exe',
  'iexplore.exe',
  'maxthon.exe',
  'torch.exe',
]);
