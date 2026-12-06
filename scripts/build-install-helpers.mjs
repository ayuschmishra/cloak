#!/usr/bin/env node
/**
 * Bundles `main-install.ts`/`main-uninstall.ts` into two self-contained CJS
 * files the NSIS installer runs through the packaged Electron binary under
 * `ELECTRON_RUN_AS_NODE=1` (see `main-install.ts`'s own doc comment for why
 * that, and not a third/fourth SEA binary: these run once and exit, so
 * reusing the Electron binary Cloak already ships avoids two more ~100MB
 * executables in the installer for a script that only ever runs twice).
 *
 * Same esbuild-bundling reasoning as `build-extension.mjs` and
 * `build-sea.mjs`: `@cloak/shared` needs inlining before either script can
 * run outside the workspace's own module resolution. Requires
 * `packages/shared`'s `dist/` to already be built (`npm run build`).
 *
 * Output goes to `packages/ui/resources/install/`, which electron-builder's
 * config ships via `extraResources` — landing at
 * `$INSTDIR\resources\install\*.js`, read by `installer.nsh`.
 */
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'packages/ui/resources/install');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

await build({
  entryPoints: {
    'main-install': join(ROOT, 'packages/core/src/install/main-install.ts'),
    'main-uninstall': join(ROOT, 'packages/core/src/install/main-uninstall.ts'),
  },
  outdir: OUT,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'info',
});

console.log(`install helpers written to ${OUT}`);
