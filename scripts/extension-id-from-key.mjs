#!/usr/bin/env node
/**
 * Computes the extension id Chrome derives from a given manifest "key" value.
 *
 * Used once, right after the Chrome Web Store's first upload: paste in the
 * public key shown on the dashboard's Package tab ("View public key") to get
 * the id that upload was actually assigned, the same computation
 * `generate-extension-key.mjs` does for a freshly-generated key. Confirms
 * what the dashboard already shows, and gives something to check
 * `CLOAK_EXTENSION_IDS` (packages/core/src/enforce/blocklist.ts) against
 * before editing it.
 *
 * Usage: node scripts/extension-id-from-key.mjs "<base64 SPKI key>"
 */
import { createHash } from 'node:crypto';

const spkiB64 = process.argv[2];
if (spkiB64 === undefined || spkiB64 === '') {
  console.error('Usage: node scripts/extension-id-from-key.mjs "<base64 SPKI key>"');
  process.exit(1);
}

const publicKey = Buffer.from(spkiB64, 'base64');
const digest = createHash('sha256').update(publicKey).digest();
const first16 = digest.subarray(0, 16);
let id = '';
for (const byte of first16) {
  id += String.fromCharCode(97 + (byte >> 4));
  id += String.fromCharCode(97 + (byte & 0x0f));
}

console.log('extension id:', id);
