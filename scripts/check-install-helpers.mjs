#!/usr/bin/env node
/**
 * Refuses to package an installer that is missing its setup scripts.
 *
 * `installer.nsh` runs `resources\install\main-install.js` and
 * `main-uninstall.js`. They are build output (`npm run build:install-helpers`),
 * not source, and electron-builder happily ships an installer without them:
 * that installer then fails at the end with "Cloak could not finish setting
 * up (1)". This runs before `dist:win` so the mistake stops the build instead.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'packages/ui/resources/install');
const missing = ['main-install.js', 'main-uninstall.js'].filter(
  (f) => !existsSync(join(DIR, f)),
);
const sea = [
  'packages/core/dist-sea/cloak-core.exe',
  'packages/core/dist-sea/cloak-recover.exe',
  'packages/watchdog/dist-sea/cloak-watchdog.exe',
].filter((f) => !existsSync(join(ROOT, f)));

if (missing.length > 0 || sea.length > 0) {
  for (const f of missing) console.error(`missing packages/ui/resources/install/${f}`);
  for (const f of sea) console.error(`missing ${f}`);
  console.error(
    '\nRun the full build from the repository root instead:  npm run dist:win',
  );
  process.exit(1);
}
console.log('install helpers and service executables present');
