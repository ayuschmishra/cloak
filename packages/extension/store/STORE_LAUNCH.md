# Publishing Cloak Website Filter to the Chrome Web Store

Everything that could be prepared ahead of time (icons, listing copy, privacy policy,
screenshots, the upload package) is done — see the sibling files in this folder. Everything
below requires Ayush's own Google account, so it's written as a literal walkthrough rather than
something run for him.

## Before you start — read this

This extension does nothing useful on its own. It authenticates to Cloak's local desktop
service and, if it can't (wrong/missing token, service not running, service refused), it
**blocks every website**, not just YouTube. The Windows installer that would normally hand a
fresh machine its token automatically ("Phase 14" in the project plan) hasn't been built yet.

**Decision on record (2026-09-21):** ship it Public anyway. Anyone who installs this straight
from the Store without the Cloak desktop app already configured will get every site blocked,
with `blocked.html` currently saying "Your session is still running" — which is misleading for
that specific case, since no session ever existed. This was flagged and accepted as a known
trade-off, not an oversight. If it causes support friction or bad reviews after launch, the fix
is a small options/status page plus corrected blocked-page copy for the "never configured" case
— deliberately out of scope for this pass.

## Step 1 — Developer account

1. Go to the Chrome Web Store Developer Dashboard and sign in with the Google account that
   should own this listing.
2. Pay the one-time $5 registration fee if this account hasn't published before.

## Step 2 — Privacy policy URL

The drafted policy is published at:

```
https://claude.ai/artifact/BCowitNUwgFhxRcbAP2FfX
```

**This link is private until you share it** — Claude artifacts default to owner-only. Before
using it: open the link, use its Share action to make it viewable by anyone with the link (the
Chrome reviewer needs to open it with no login), and confirm it renders. Longer-term, move this
page's content to a URL on a domain Cloak controls — `PRIVACY_POLICY.md` in this folder is the
source text if you want to host it elsewhere instead.

Also fill in the `[FILL IN]` contact line in that page (and in `STORE_LISTING.md`) with a real
support email before pointing the Store at it.

## Step 3 — Create the item and upload

1. Dashboard → **New Item**.
2. Upload `packages/extension/store/cloak-extension-store.zip`.
   - This is the same build as `dist-ext/`, minus the manifest's `"key"` field — Chrome
     **rejects** any `key` field on an item's first upload, since it assigns its own signing
     key. If you've changed the extension since this was built, run
     `npm run build:extension` then `npm run package:extension` to refresh the zip before
     uploading (both are read-only with respect to `dist-ext/` — they rebuild it in place from
     source, they don't invent anything new).

## Step 4 — Store listing tab

Copy fields from `STORE_LISTING.md` in this folder: title, summary, category, description.
Fill in the `[FILL IN]` markers — the Cloak app download URL and support contact are calls only
you can make.

Icon: `packages/extension/src/icons/icon-128.png`.

Screenshots: everything in `packages/extension/store/screenshots/` —
`screenshot-1-blocked-page.png` and `screenshot-2-how-it-works.png` (1280×800, required),
`promo-tile-440x280.png` (optional small promo tile).

## Step 5 — Permissions & Privacy practices tab

- Paste each permission's justification from `STORE_LISTING.md` into its matching field. Given
  `host_permissions: <all_urls>` plus `webNavigation`, expect this listing to be flagged for
  Chrome's **in-depth review** — typically 1–2 weeks, sometimes 3–4 for a first-time developer
  account. That's normal for this permission combination, not a sign something's wrong.
- Complete the data-usage disclosure using the "does NOT collect" list in `STORE_LISTING.md`.
- Paste the privacy policy URL from Step 2.

## Step 6 — Visibility and submit

Set visibility to **Public** (per the decision above), review everything once, and submit for
review.

## Step 7 — After the first upload: reconcile the real extension ID

This is the step that's easy to skip and breaks everything if you do. Chrome just assigned this
item a real signing key that has nothing to do with the placeholder one committed in
`packages/extension/src/manifest.json` today — and the local daemon only trusts that
placeholder's ID (`CLOAK_EXTENSION_IDS` in `packages/core/src/enforce/blocklist.ts`). Until this
step is done, the real published extension **cannot authenticate to Cloak's bridge at all**,
even with the desktop app installed and configured correctly.

1. In the dashboard, open the item → **Package** tab → **View public key**. Copy the key text
   (the base64 between `-----BEGIN PUBLIC KEY-----` / `-----END PUBLIC KEY-----`, newlines
   removed — same format already in `manifest.json` today).
2. Confirm the id it corresponds to (the dashboard shows it directly, or run it through the
   helper this project already has):
   ```
   node scripts/extension-id-from-key.mjs "<paste the key from step 1>"
   ```
3. Update `packages/extension/src/manifest.json`: replace the `"key"` value with the one from
   step 1.
4. Update `CLOAK_EXTENSION_IDS` in `packages/core/src/enforce/blocklist.ts`: replace
   `'oofiohagocannoldohlnjehecoekebkm'` with the real id from step 2. Update its comment if it
   still says the dev-generated key is what's live.
5. Rebuild and re-package:
   ```
   npm run build:extension
   npm run package:extension
   ```
   This time the packaged zip **does** include the `key` field — that's correct and expected
   from the second upload onward; it's only the very first upload that rejects it.
6. Dashboard → this item → **Package** tab → **Upload new package** → the freshly-built zip.
   Submit the update.
7. Whatever writes the Windows registry policy for a real install (today, only
   `scripts/check-escalation-ladder.mjs`'s manual walkthrough does this, for testing — the real
   installer is Phase 14 and doesn't exist yet) needs to target this same real id going forward,
   not the placeholder.

Until step 7's installer exists, nothing outside a machine you've manually configured with this
real id can actually complete a working session end-to-end — the Store listing existing and
being installable is necessary but not sufficient for a stranger's copy of Cloak to work.

## Reference

| File | What it's for |
|---|---|
| `cloak-extension-store.zip` | The upload package (regenerate with `npm run package:extension`) |
| `PRIVACY_POLICY.md` | Source text for the privacy policy |
| `STORE_LISTING.md` | All paste-ready listing copy and permission justifications |
| `screenshots/` | Listing screenshots and the optional promo tile |
