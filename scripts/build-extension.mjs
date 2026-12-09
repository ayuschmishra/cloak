#!/usr/bin/env node
/**
 * Bundles the browser extension into a loadable, unpacked directory.
 *
 * `tsc --build` alone is not enough: `background.ts` and `content.ts` import
 * from `@cloak/shared` and from sibling files using bare/relative specifiers a
 * browser cannot resolve on its own — there is no `node_modules` in a page's
 * script context. Chrome would refuse the very first `import` statement.
 *
 * esbuild inlines everything each entry point needs into one self-contained
 * file per entry point, which is what actually loads. It is already in the
 * dependency tree (vitest pulls it in), so this adds no new install surface.
 *
 * Output goes to `packages/extension/dist-ext/`, never `packages/extension/dist/`
 * — that one is `tsc --build`'s Node-consumable output (types, the package's
 * `main`), and mixing the two would mean either directory could stop meaning
 * one specific thing.
 */
import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'packages/extension/src');
const OUT = join(ROOT, 'packages/extension/dist-ext');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

await build({
  entryPoints: {
    background: join(SRC, 'background.ts'),
    content: join(SRC, 'content.ts'),
    blocked: join(SRC, 'blocked.ts'),
  },
  outdir: OUT,
  bundle: true,
  // IIFE rather than ESM: a content script has no `"type": "module"` opt-in in
  // this manifest, and a service worker declared as a classic script needs no
  // opt-in at all. One format for every entry point is one fewer thing for the
  // manifest and this script to agree on.
  format: 'iife',
  target: 'chrome120',
  platform: 'browser',
  sourcemap: true,
  logLevel: 'info',
});

for (const file of ['manifest.json', 'blocked.html', 'managed-schema.json']) {
  cpSync(join(SRC, file), join(OUT, file));
}
cpSync(join(SRC, 'icons'), join(OUT, 'icons'), { recursive: true });
cpSync(join(SRC, 'fonts'), join(OUT, 'fonts'), { recursive: true });

console.log(`extension bundle written to ${OUT}`);
