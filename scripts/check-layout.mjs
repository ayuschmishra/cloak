#!/usr/bin/env node
/**
 * Responsive layout check.
 *
 * jsdom has no layout engine, so component tests cannot catch a card stranded on
 * its own row or a column that overflows its track — both of which shipped once
 * and were only caught by looking. This drives a real browser across the
 * breakpoints and asserts the two things that actually broke:
 *
 *   1. nothing scrolls horizontally
 *   2. cards that should pair up are on the same row, not stacked with a gap
 *
 * When no browser is available this exits **2**, not 0. Two is the gate runner's
 * "could not run", which it reports as a skip and which makes the phase summary
 * say INCOMPLETE. Exiting 0 was the original design — "never block a machine that
 * has not run `npx playwright install chromium`" — and it was wrong in the way
 * that matters: the phase 6a gate printed PASSED on Windows over a layout check
 * that had never executed. A check is allowed to decline; it is not allowed to
 * be counted as having succeeded.
 */
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW_DIR = join(ROOT, 'packages/ui/preview');
const PREVIEW = join(PREVIEW_DIR, 'index.html');

/** Widths chosen to straddle every breakpoint, plus the ones that broke before. */
const WIDTHS = [1440, 1320, 1280, 1110, 1080, 1000, 820, 760, 620, 560];
/** Below this the layout deliberately stacks. */
const STACK_BELOW = 760;

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  console.log('layout check DID NOT RUN — playwright is not installed');
  console.log('  fix: npm install');
  process.exit(2);
}

if (!existsSync(PREVIEW)) {
  console.log('building the renderer preview…');
  const r = spawnSync(
    process.platform === 'win32' ? 'npx.cmd' : 'npx',
    ['vite', 'build', '--config', 'packages/ui/vite.preview.config.ts'],
    { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  if (r.status !== 0) {
    console.error('could not build the preview');
    process.exit(1);
  }
}

/*
 * The built page loads its bundle as an ES module, which browsers refuse to fetch
 * over file:// — so serve the directory instead. A dozen lines of node:http beats
 * adding a static-server dependency to run one check.
 */
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

const server = createServer((req, res) => {
  const rel = normalize(
    decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/'),
  ).replace(/^([/\\.]+)/, '');
  const file = join(PREVIEW_DIR, rel === '' ? 'index.html' : rel);
  if (!file.startsWith(PREVIEW_DIR) || !existsSync(file)) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, {
    'content-type': MIME[extname(file)] ?? 'application/octet-stream',
  });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const { port } = server.address();
const BASE = `http://127.0.0.1:${String(port)}/`;

/**
 * Finds a chromium playwright can drive.
 *
 * `PLAYWRIGHT_CHROMIUM_PATH` wins when it is set. Failing that, a browser cache
 * pointed at by `PLAYWRIGHT_BROWSERS_PATH` is searched for a versioned chromium.
 * That second step matters more than it looks: a cache holding, say,
 * chromium-1194 while the installed playwright wants 1243 makes `launch()` throw,
 * and this whole gate then skips itself with a cheerful message — which is
 * exactly the shape of "passed on Linux" hiding a check that never ran.
 */
function findChromium() {
  const explicit = process.env['PLAYWRIGHT_CHROMIUM_PATH'];
  if (explicit !== undefined && explicit !== '') return explicit;

  const root = process.env['PLAYWRIGHT_BROWSERS_PATH'];
  if (root === undefined || root === '' || !existsSync(root)) return undefined;
  const candidates = readdirSync(root)
    .filter((name) => name.startsWith('chromium'))
    // Highest build number first, so the newest available is preferred.
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .flatMap((name) => [
      join(root, name, 'chrome-linux', 'chrome'),
      join(root, name, 'chrome-linux', 'headless_shell'),
      join(root, name, 'chrome-win', 'chrome.exe'),
    ]);
  return candidates.find((path) => existsSync(path));
}

let browser;
try {
  const executablePath = findChromium();
  browser = await chromium.launch({
    ...(executablePath === undefined ? {} : { executablePath }),
  });
} catch (err) {
  server.close();
  console.log(
    `layout check DID NOT RUN — no browser available (${String(err).slice(0, 90)})`,
  );
  console.log('  fix: npx playwright install chromium');
  console.log('  or:  set PLAYWRIGHT_CHROMIUM_PATH to a chromium binary');
  process.exit(2);
}

const failures = [];
const pageErrors = [];

/**
 * Screen, and whether it needs a running session to be reachable.
 *
 * The preview starts idle, so the two screens that want a live session ask for
 * `?locked=1`. Settings is the opposite case: it is frozen *during* a session,
 * so it is only reachable idle — and it is a two-card grid, which is precisely
 * the shape that strands a card on half a row.
 */
const SCREENS = [
  // The Cold Turkey layout (19 Oct 2026): four tabs. The rules editors that used
  // to be screens of their own are now dialogs opened from Blocks; `DIALOGS`
  // below measures them.
  { name: 'Dashboard', locked: true },
  { name: 'Blocks', locked: true },
  { name: 'Dashboard', locked: false },
  { name: 'Blocks', locked: false },
  { name: 'Statistics', locked: false },
  { name: 'Settings', locked: false },
];

/** Dialogs opened from the Blocks tab, by the button that opens them. */
const DIALOGS = [
  { name: 'Block editor', open: 'Study' },
  { name: 'Start', open: 'switch:Study block' },
];

/*
 * Screens with no navigation button.
 *
 * The failed-state screen replaces the whole interface, so it cannot be reached
 * by clicking anything — it is opened by its own URL. It still has to survive
 * every width: it is the screen someone reads when their machine is already
 * broken, and a `<pre>` of PowerShell commands is exactly the shape that widens
 * a page past its viewport.
 */
const DIRECT = [{ name: 'Recovery', url: `${BASE}?failed=1` }];

for (const width of WIDTHS) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  page.on('pageerror', (e) => pageErrors.push(`${String(width)}px: ${String(e)}`));
  await page.goto(`${BASE}?locked=1`);
  await page.waitForTimeout(700);
  let locked = true;

  for (const { name: screen, locked: needsLocked } of SCREENS) {
    if (needsLocked !== locked) {
      await page.goto(needsLocked ? `${BASE}?locked=1` : BASE);
      await page.waitForTimeout(700);
      locked = needsLocked;
    }
    await page.getByRole('button', { name: screen, exact: true }).click();
    await page.waitForTimeout(250);

    // Confirm we actually got there. A nav button that silently did nothing —
    // because the session froze that screen — would leave this loop measuring
    // the previous screen twice and reporting a pass for a page it never saw.
    const heading = await page
      .locator('.nav-item[aria-current="page"]')
      .getAttribute('aria-label');
    if (heading === null || heading !== screen) {
      failures.push(
        `${String(width)}px ${screen}: clicking the nav item landed on ` +
          `"${String(heading)}" instead`,
      );
      continue;
    }

    const result = await page.evaluate(() => {
      const scroller = document.querySelector('.main-scroll');
      const items = [...document.querySelectorAll('.main-scroll .grid.cols-12 > div')];
      return {
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        mainOverflow: scroller ? scroller.scrollWidth > scroller.clientWidth + 1 : false,
        rows: items.map((el) => {
          const r = el.getBoundingClientRect();
          return { y: Math.round(r.y), w: Math.round(r.width) };
        }),
        containerWidth: scroller ? Math.round(scroller.clientWidth) : 0,
      };
    });

    if (result.pageOverflow)
      failures.push(`${String(width)}px ${screen}: page scrolls horizontally`);
    if (result.mainOverflow)
      failures.push(`${String(width)}px ${screen}: content overflows its column`);

    // A half-width card must have a neighbour on the same row. One sitting alone
    // beside empty space is the "stranded card" bug.
    if (width >= STACK_BELOW) {
      const half = result.containerWidth * 0.62;
      for (let i = 0; i < result.rows.length; i++) {
        const item = result.rows[i];
        if (item === undefined || item.w >= half) continue;
        const hasNeighbour = result.rows.some(
          (o, j) => j !== i && Math.abs(o.y - item.y) < 8,
        );
        if (!hasNeighbour) {
          failures.push(
            `${String(width)}px ${screen}: a ${String(item.w)}px card sits alone on its row ` +
              `(container ${String(result.containerWidth)}px) — half the row is empty`,
          );
          break;
        }
      }
    }
  }

  // The dialogs opened from Blocks, idle so that every control is shown.
  for (const { name, open } of DIALOGS) {
    await page.goto(BASE);
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Blocks', exact: true }).click();
    await page.waitForTimeout(200);
    if (open.startsWith('switch:')) {
      await page.getByRole('switch', { name: open.slice(7) }).click();
    } else {
      await page.getByRole('button', { name: open, exact: true }).click();
    }
    await page.waitForTimeout(250);
    const r = await page.evaluate(() => {
      const d = document.querySelector('.ct-dialog');
      return {
        found: d !== null,
        page: document.documentElement.scrollWidth > window.innerWidth + 1,
        dialog: d === null ? false : d.scrollWidth > d.clientWidth + 1,
      };
    });
    if (!r.found) failures.push(`${String(width)}px ${name}: the dialog did not open`);
    if (r.page) failures.push(`${String(width)}px ${name}: page scrolls horizontally`);
    if (r.dialog) failures.push(`${String(width)}px ${name}: dialog content overflows`);
  }

  for (const { name, url } of DIRECT) {
    await page.goto(url);
    await page.waitForTimeout(500);
    locked = false;
    const overflow = await page.evaluate(() => ({
      page: document.documentElement.scrollWidth > window.innerWidth + 1,
      // Every block that can hold a long line: the command box, and any code.
      wide: [...document.querySelectorAll('pre, code, table')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.tagName.toLowerCase()),
      hasRecoverButton: [...document.querySelectorAll('button')].some((b) =>
        /undo and restore/i.test(b.textContent ?? ''),
      ),
    }));
    if (overflow.page)
      failures.push(`${String(width)}px ${name}: page scrolls horizontally`);
    if (!overflow.hasRecoverButton)
      failures.push(`${String(width)}px ${name}: the recovery button is not on the page`);
    // A <pre> that scrolls inside itself is correct; one that widens the page is
    // the failure, and the check above catches that.
  }
  await page.close();
  locked = true;
}
await browser.close();
server.close();

for (const e of pageErrors) failures.push(`console error — ${e}`);

if (failures.length > 0) {
  console.error('\nLayout check FAILED:');
  for (const f of failures) console.error('  • ' + f);
  console.error('');
  process.exit(1);
}
console.log(
  `layout OK — ${String(WIDTHS.length)} widths × ` +
    `${String(SCREENS.length + DIALOGS.length + DIRECT.length)} screens, no overflow, no stranded cards`,
);
