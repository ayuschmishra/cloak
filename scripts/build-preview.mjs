#!/usr/bin/env node
/**
 * Builds the renderer as ONE self-contained HTML file.
 *
 * Useful for reviewing the interface without installing Electron, and it is what
 * the layout check drives. Vite emits CSS, JS and binary assets as separate files
 * and does not inline assets referenced from HTML at all, so everything is folded
 * back in here — otherwise the single file ships with a broken logo.
 *
 *   node scripts/build-preview.mjs [outfile]
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, extname, join, resolve } from 'node:path';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PREVIEW = join(ROOT, 'packages/ui/preview');
const OUT = process.argv[2] ?? join(PREVIEW, 'cloak-ui-preview.html');

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

const build = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', 'build', '--config', 'packages/ui/vite.preview.config.ts'],
  { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' },
);
if (build.status !== 0) process.exit(build.status ?? 1);

const assetDir = join(PREVIEW, 'assets');
const assets = readdirSync(assetDir);
const readText = (name) => readFileSync(join(assetDir, name), 'utf8');

const css = assets
  .filter((f) => f.endsWith('.css'))
  .map(readText)
  .join('\n');
let js = assets
  .filter((f) => f.endsWith('.js'))
  .map(readText)
  .join('\n');
let html = readFileSync(join(PREVIEW, 'index.html'), 'utf8');

// Drop the tags pointing at the emitted code files; their contents go inline below.
html = html.replace(/<link[^>]+rel="stylesheet"[^>]*>/g, '');
html = html.replace(/<script[^>]+src="[^"]*assets\/[^"]*"[^>]*><\/script>/g, '');
// The page's CSP forbids inline script, which is exactly what this file is made of.
html = html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/g, '');

/**
 * Fold every non-code asset in as a data URI.
 *
 * Literal `replaceAll` on each spelling of the path, not a regex: a pattern with
 * a leading `[^"']*` happily swallowed neighbouring characters and inlined the
 * same 20KB image two dozen times, which quintupled the file.
 */
let inlined = 0;
for (const name of assets) {
  const mime = MIME[extname(name)];
  if (mime === undefined) continue;
  const uri = `data:${mime};base64,${readFileSync(join(assetDir, name)).toString('base64')}`;
  for (const prefix of ['/assets/', './assets/', 'assets/']) {
    const from = prefix + name;
    if (html.includes(from)) inlined++;
    if (js.includes(from)) inlined++;
    html = html.replaceAll(from, uri);
    js = js.replaceAll(from, uri);
  }
}

/*
 * Replacer FUNCTIONS, not replacement strings.
 *
 * `String.replace` treats `$&`, `$'` and `` $` `` inside the replacement as
 * insert-the-match / insert-everything-after / insert-everything-before. Minified
 * JS is full of those sequences, so passing the bundle as a replacement string
 * spliced the page into itself over and over — a 270KB build came out as 1.3MB
 * with the logo embedded two dozen times. A function replacement is taken
 * literally.
 */
html = html.replace('</head>', () => `<style>\n${css}\n</style>\n</head>`);
html = html.replace('</body>', () => `<script type="module">\n${js}\n</script>\n</body>`);

writeFileSync(OUT, html, 'utf8');

const kb = Math.round(Buffer.byteLength(html) / 1024);
console.log(
  `preview written → ${OUT} (${String(kb)} KB, ${String(inlined)} asset ref(s) inlined)`,
);

// A leftover reference means the page would try to fetch a file that is not there.
if (/["'(]\.?\/?assets\//.test(html)) {
  console.error('FAILED: an unresolved asset reference remains in the output');
  process.exit(1);
}
