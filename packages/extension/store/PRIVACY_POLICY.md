# Cloak Website Filter — Privacy Policy

*Last updated: 2026-09-21*

Cloak Website Filter is the browser-side enforcement component of **Cloak**, a local-first
focus/lockdown app for Windows. This policy covers the browser extension only.

## Summary

Cloak Website Filter does not collect, transmit, sell, or share any of your data with Cloak's
developer or any third party. It has no analytics, no telemetry, no ads, and no remote servers.
The only network requests it ever makes are to `127.0.0.1` — your own computer — and nowhere
else.

## What the extension does

While a Cloak focus session is running (started from the Cloak desktop app), this extension
enforces the website and YouTube rules you configured: it blocks pages outside those rules and
hides disallowed YouTube surfaces (recommendations, Shorts, comments, etc.) on pages you're
allowed to visit. When it cannot confirm what session is running — including when the Cloak
desktop app isn't installed or configured — it blocks all websites rather than allowing them,
by design.

## What data it reads, and where it goes

| Data | Source | Where it goes |
|---|---|---|
| A one-time bridge token and local service address | Chrome managed storage, written locally by the Cloak desktop app | Sent only to `127.0.0.1`, to authenticate to Cloak's own local service — never anywhere else |
| The URL of the page you're about to open | Chrome's `webNavigation` API | Compared locally against the policy already fetched from the local service; the URL itself is never transmitted anywhere |
| Whether the extension is allowed to run in Incognito windows | `chrome.extension.isAllowedIncognitoAccess()` | Reported only to the local Cloak service, so it can tell "not filtering" apart from "can't see this window at all" |

The current policy is cached in `chrome.storage.session` for the life of the browser session so
it doesn't have to be re-fetched on every page load. That cache lives only on your device and is
cleared automatically when the browser session ends. Nothing else is read, logged, or stored.

## Where network requests go

The extension's only outbound request is to `http://127.0.0.1:<port>/policy` — your own
computer, over the loopback address, to the Cloak desktop app's local service. That request
cannot reach the internet. No browsing history, no visited URLs, and no personal information are
ever sent to Cloak's developer, an analytics provider, an ad network, or anyone else.

## Why each permission is requested

| Permission | Why |
|---|---|
| `storage` | Read the managed policy token/URL, and cache the current policy locally for the browser session |
| `webNavigation` | See which page a tab is about to load, so a disallowed one can be redirected before it renders |
| `scripting` | Inject a stylesheet that hides disallowed YouTube page sections (recommendations, Shorts, etc.) |
| `alarms` | The one timer mechanism that survives a Manifest V3 service worker being shut down, used to re-check the policy periodically |
| `host_permissions: <all_urls>` | The website allowlist/denylist you configure can name any site, so navigation has to be checked everywhere, not just on a fixed list of domains |
| `incognito: spanning` | Lets the extension keep enforcing the same rules in Incognito windows instead of silently stopping |

## Data retention and deletion

Nothing described above is transmitted off your device or stored anywhere but your own machine,
so there is nothing held elsewhere to retain or delete. Uninstalling the extension removes the
session cache described above along with it.

## Changes to this policy

If what the extension collects or where it sends data ever changes, this page will be updated
and the extension's Chrome Web Store listing will note the change.

## Contact

[FILL IN — support email/contact for the published listing]
