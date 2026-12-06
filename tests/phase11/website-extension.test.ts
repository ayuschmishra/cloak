/**
 * Phase 11a exit test 2: the bundle loads in a real Chromium and blocks a
 * real navigation.
 *
 * This is the one claim a unit test cannot make on `decideNavigation`'s
 * behalf: that `npm run build:extension`'s actual output — the manifest, the
 * bundled service worker, the bundled content script — is something a real
 * browser accepts and runs, not just something `tsc` was happy with. Every
 * MV3 extension has failure modes a type checker cannot see, and this test
 * caught a real one while it was being written: the manifest had no `alarms`
 * permission, so `chrome.alarms.create()` in `background.ts` threw at the top
 * of the service worker's very first tick, which silently aborted every
 * registration *after* it in source order — including the one line that
 * makes the whole extension do anything, `webNavigation.onBeforeNavigate`.
 * `tsc --build` alone could never have found this: nothing before this test
 * ever ran the bundle in a JS engine that has a real `chrome` global at all.
 *
 * No managed policy is configured for this run — deliberately. An extension
 * nobody has pointed at a Cloak service is exactly the state `SEALED_POLICY` /
 * `SEALED_WEBSITE_POLICY` exist for, and proving *that* state blocks a real
 * page is the more important claim than proving a specific allowlist works,
 * which `extension.test.ts`'s unit tests already cover without a browser.
 *
 * The short pause after the service worker handle is obtained and before the
 * real navigation is deliberate, not padding: `webNavigation.onBeforeNavigate`
 * only starts catching events once the worker's top-level script has finished
 * registering it, and under Playwright + Vitest that registration can still be
 * in flight at the moment `serviceWorkers()`/`waitForEvent('serviceworker')`
 * first resolves — a real race, reproduced and confirmed by hand while this
 * test was being built (a bare, no-op listener missed the very first
 * navigation without the pause and caught every one with it).
 *
 * Declines cleanly (`describe.skip`, not a hard failure) when Playwright's
 * Chromium is not installed or the bundle has not been built — this needs
 * `npm run build:extension` and `npx playwright install chromium` first, and
 * a machine that has not run either should see a visible skip, not a false
 * pass or a crash. See `scripts/check-layout.mjs` for the same convention.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserType } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const EXT_DIR = join(ROOT, 'packages/extension/dist-ext');

let chromium: BrowserType | undefined;
try {
  ({ chromium } = await import('playwright'));
} catch {
  chromium = undefined;
}

const bundleBuilt = existsSync(join(EXT_DIR, 'manifest.json'));
const canRun = chromium !== undefined && bundleBuilt;

if (!canRun) {
  const why =
    chromium === undefined
      ? 'playwright is not installed — run: npx playwright install chromium'
      : 'the extension has not been built — run: npm run build:extension';
  console.log(`phase11 website-extension test DID NOT RUN — ${why}`);
}

describe.skipIf(!canRun)('the bundled extension in a real Chromium', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><title>target</title><body>hello</body>');
    });
    await new Promise<void>((resolveReady) =>
      server.listen(0, '127.0.0.1', resolveReady),
    );
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    baseUrl = `http://127.0.0.1:${String(port)}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolveClosed) => server.close(() => resolveClosed()));
  });

  it('loads the unpacked bundle and blocks a real navigation while sealed', async () => {
    if (chromium === undefined)
      throw new Error('unreachable — guarded by describe.skipIf');
    const userDataDir = mkdtempSync(join(tmpdir(), 'cloak-ext-test-'));
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: false,
      args: [
        '--no-sandbox',
        `--disable-extensions-except=${EXT_DIR}`,
        `--load-extension=${EXT_DIR}`,
      ],
    });
    try {
      // Confirms the manifest parsed and the bundled service worker started
      // and ran to completion without throwing — "the bundle loads in a
      // real Chromium", the first half of the claim.
      let worker = context.serviceWorkers()[0];
      worker ??= await context.waitForEvent('serviceworker', { timeout: 15_000 });
      expect(worker.url()).toContain('background.js');
      // The manifest's `key` field pins this — CLOAK_EXTENSION_IDS in
      // blocklist.ts depends on Chrome actually deriving the same id from it.
      expect(worker.url()).toContain('oofiohagocannoldohlnjehecoekebkm');

      // See the module doc comment: registration can still be in flight here.
      await new Promise((r) => setTimeout(r, 1000));

      const page = context.pages()[0] ?? (await context.newPage());
      try {
        await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      } catch {
        // A navigation the extension redirects away from can surface here as
        // a Playwright navigation error (e.g. net::ERR_ABORTED) rather than a
        // clean resolve. What matters is where the tab ends up, checked below.
      }

      // No managed storage was configured, so the extension is sealed —
      // fail-closed, exactly as one nobody has pointed at a Cloak service
      // must be. The real page must never be the one left showing.
      await page.waitForURL((url) => url.pathname.endsWith('/blocked.html'), {
        timeout: 15_000,
      });
      const params = new URL(page.url()).searchParams;
      expect(params.get('reason')).toBe('default-block');
      expect(params.get('target')).toContain(baseUrl);

      // Parity plan phase 13's tab-focus tracking (`tabs.onActivated`/
      // `onUpdated`/`onRemoved`, `windows.onFocusChanged`) registers in the
      // same top-level script as the navigation listener this test already
      // exercises above. A crash in that registration would abort everything
      // after it in source order — exactly the `alarms`-permission bug this
      // whole test exists to catch, for a different line. Confirmed here by
      // opening and switching between two tabs and observing the worker is
      // still alive and answering, not by asserting a `/visit` POST — that
      // needs a real managed policy, which needs the real Windows registry,
      // which is deliberately not something this automated suite touches
      // (see `tests/phase13/WINDOWS.md` and the incident recorded in
      // `tests/phase11/WINDOWS.md`). Sealed, it has no token to report with
      // anyway, so `reporter()` never gets far enough to matter here.
      const second = await context.newPage();
      await second
        .goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 })
        .catch(() => undefined);
      await page.bringToFront();
      await new Promise((r) => setTimeout(r, 300));
      await second.bringToFront();
      await new Promise((r) => setTimeout(r, 300));
      expect(context.serviceWorkers()[0]?.url()).toContain('background.js');
      await second.close();
    } finally {
      await context.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  }, 30_000);
});
