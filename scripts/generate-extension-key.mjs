#!/usr/bin/env node
/**
 * Generates the extension's packaging keypair and derives its stable ID.
 *
 * An MV3 extension's id is `SHA-256(DER SubjectPublicKeyInfo)`, truncated to
 * the first 16 bytes and mapped nibble-by-nibble onto `a`-`p`. Chrome derives
 * this from the manifest's `key` field (the base64 DER SPKI) when one is
 * present, which is what makes "Load unpacked" produce the SAME id every
 * time instead of a fresh random one per load — the id
 * `CLOAK_EXTENSION_IDS` needs something fixed to check against.
 *
 * Run once. The private key is printed so it can be kept somewhere outside
 * this repo (only the public key/id are ever committed, in manifest.json and
 * blocklist.ts) — losing it means a future rebuild gets a new id and every
 * machine's bridge allowlist needs updating.
 */
import { generateKeyPairSync, createHash } from 'node:crypto';

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const spkiB64 = publicKey.toString('base64');
const digest = createHash('sha256').update(publicKey).digest();
const first16 = digest.subarray(0, 16);
let id = '';
for (const byte of first16) {
  id += String.fromCharCode(97 + (byte >> 4));
  id += String.fromCharCode(97 + (byte & 0x0f));
}

console.log('extension id:', id);
console.log('');
console.log('manifest.json "key" value:');
console.log(spkiB64);
console.log('');
console.log('private key (PKCS8 PEM) — keep this outside the repo:');
console.log(privateKey);
