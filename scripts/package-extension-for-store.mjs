#!/usr/bin/env node
/**
 * Packages the already-built `packages/extension/dist-ext/` into a zip ready
 * for a Chrome Web Store upload.
 *
 * Deliberately does not rebuild `dist-ext/` itself — that directory is real
 * build output other steps (and prior Windows verification) treat as
 * long-lived, so this only ever reads it. Run `npm run build:extension`
 * first if it needs refreshing.
 *
 * Chrome Web Store rejects a manifest containing a "key" field on an item's
 * *first* upload (it assigns its own signing key and derives the id from
 * that). So this copies dist-ext into a scratch directory and strips `key`
 * from the copy only — the checked-in source manifest keeps its key for
 * local dev/test id stability against `CLOAK_EXTENSION_IDS`.
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_EXT = join(ROOT, 'packages/extension/dist-ext');
const STORE_DIR = join(ROOT, 'packages/extension/store');
const ZIP_PATH = join(STORE_DIR, 'cloak-extension-store.zip');

if (!existsSync(DIST_EXT)) {
  console.error(`${DIST_EXT} does not exist. Run "npm run build:extension" first.`);
  process.exit(1);
}

const scratch = mkdtempSync(join(tmpdir(), 'cloak-extension-store-'));
cpSync(DIST_EXT, scratch, { recursive: true });

const manifestPath = join(scratch, 'manifest.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
delete manifest.key;
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

mkdirSync(STORE_DIR, { recursive: true });

// PowerShell's Compress-Archive ships on every Windows machine this project
// already targets, so it needs no new dependency the way an npm zip library
// would.
execFileSync(
  'powershell.exe',
  [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path '${scratch}\\*' -DestinationPath '${ZIP_PATH}' -Force`,
  ],
  { stdio: 'inherit' },
);

console.log(`store package written to ${ZIP_PATH}`);
console.log(
  'manifest.json in this package has no "key" field (required for the first upload).',
);
