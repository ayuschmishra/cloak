# Chrome Web Store listing content — Cloak Website Filter

Paste-ready copy for the Developer Dashboard's "Store listing" tab. Anything in
`[BRACKETS]` is a decision only Ayush can make — filled in before submitting.

## Title

```
Cloak Website Filter
```

## Summary (132 characters max, shown in search results)

```
Enforces the website & YouTube rules from your Cloak focus session. Requires the Cloak desktop app for Windows.
```
(113 characters)

## Category

**Productivity.** (Not "Accessibility" or "Tools" — this is a self-control/focus enforcement
extension, which the Store's own examples file under Productivity.)

## Language

English (United States) — or whatever the primary audience is; only one is required at
submission.

## Full description

```
Cloak Website Filter enforces, inside your browser, the website and YouTube rules you set up
in the Cloak desktop app for Windows during a focus session.

IMPORTANT: This extension requires the Cloak desktop app (Windows) to be installed and a
focus session configured. It is not a standalone ad blocker or parental-control tool — by
itself, without Cloak running, it blocks all websites rather than allowing them. This is
intentional: the extension cannot tell "no rules configured" apart from "something is
wrong," so it fails toward blocking rather than toward silently doing nothing.

Get the Cloak desktop app first: [CLOAK APP DOWNLOAD/WEBSITE URL]

What it does during a session:
• Blocks website navigation outside the allowlist/denylist you configured in Cloak
• Hides distracting YouTube surfaces on pages you're allowed to visit — the home feed,
  Shorts, sidebar recommendations, comments, live chat, and more, each independently
  configurable
• Re-checks your Cloak session's rules continuously, and fails closed (blocks everything) if
  it ever loses contact with the local Cloak service — so the filter can't be defeated by
  quietly killing a background process

What it does NOT do:
• No account, no sign-in, no cloud sync
• No analytics, no tracking, no advertising
• No data of any kind leaves your computer — every request this extension makes goes to
  127.0.0.1 (your own machine) and nowhere else. Full privacy policy: [PRIVACY POLICY URL]

Support: [SUPPORT EMAIL OR URL]
```

## Single purpose description (dashboard field)

```
Enforces, in the browser, the website and YouTube filtering rules configured in a separate
Cloak desktop application for Windows during an active focus session.
```

## Permission justifications (dashboard "Privacy practices" → permission justification fields)

**storage**
```
Reads the local Cloak bridge token/URL from Chrome managed storage (written by the Cloak
desktop app), and caches the current session's policy in chrome.storage.session so it does
not need to be re-fetched on every page load.
```

**webNavigation**
```
Used to inspect the destination URL of a navigation before the page loads, so one outside
the user's configured Cloak session rules can be redirected to this extension's own blocked
page instead of rendering.
```

**scripting**
```
Used only to insert a CSS stylesheet that hides specific YouTube page sections (e.g. the
recommendations shelf, Shorts) the user's active Cloak session has disabled. No script is
injected that reads or modifies page content beyond hiding these elements.
```

**alarms**
```
Manifest V3 service workers are terminated by the browser whenever it chooses; alarms are
the only timer that survives that and lets the extension re-check its policy on a fixed
interval instead of only on navigation events.
```

**Host permission: `<all_urls>`**
```
The website allow/deny rules a user configures in the Cloak desktop app can name any
domain — there is no fixed list of sites this extension filters. Enforcing an
administrator/self-configured allowlist or denylist against navigation therefore requires
visibility into navigation on all hosts, not a fixed subset. No page content is read; only
the destination URL of each navigation is inspected.
```

**incognito: spanning**
```
Without this, the extension would silently stop enforcing the user's own configured
website/YouTube rules in Incognito windows, which would be a bypass of the very feature the
extension exists to provide. The extension reports its own incognito-access status back to
the local Cloak service so the service can distinguish "not filtering" from "cannot see this
window."
```

## Privacy practices tab — data usage disclosure

Select these honestly, matching `PRIVACY_POLICY.md`:
- **Does NOT collect**: personally identifiable information, health info, financial info,
  authentication info (beyond the local bridge token, which is not personal data), personal
  communications, location, web history, user activity, website content.
- Note in the "how is data used" free-text field: *"No user data is collected, stored, or
  transmitted off the user's device. The extension reads a locally-issued token from Chrome
  managed storage and makes requests only to 127.0.0.1 (the user's own machine)."*
- Certify the standard declarations (not sold, not used for unrelated purposes, not used for
  creditworthiness/lending).

## Support

- **Support email**: `[FILL IN]`
- **Website** (optional but recommended given the desktop-app dependency): `[FILL IN — a page
  explaining Cloak and linking the desktop app download]`

## Visibility

**Public**, per Ayush's decision (2026-09-21). See `STORE_LAUNCH.md` for the accepted trade-off
this implies.
