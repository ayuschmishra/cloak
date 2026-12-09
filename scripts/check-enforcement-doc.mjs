#!/usr/bin/env node
/**
 * Keeps `docs/ENFORCEMENT.md` true, and keeps the source from over-claiming.
 *
 * This document exists because the code said one thing and did another. Three
 * separate source comments asserted that the firewall was "what makes the
 * allowlist true" — it is not, it gates programs rather than destinations — and
 * that sentence is why a session could be locked, healthy, and still let a
 * browser reach anything. Nobody was lying; the claim had simply never been
 * checked against the mechanism.
 *
 * So this gate does two different jobs, and the second matters more than the
 * first:
 *
 *  1. **The document matches the code.** Counts, resolvers, markers and browser
 *     lists are read out of the source rather than retyped, so a change that
 *     makes the document wrong fails here instead of shipping.
 *
 *  2. **Neither the code nor the interface claims more than the mechanism can
 *     do.** A grep for over-claiming language across every source file, so the
 *     sentence that caused this cannot come back in a different file under a
 *     different wording.
 *
 * Exit codes: 0 pass, 1 fail. Never 2 — it needs no platform and no tool.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

/*
 * Lists are read from the BUILT module, not scraped out of the TypeScript.
 *
 * The first version of this gate parsed both lists with a regex, and the one for
 * `CLOAK_EXTENSION_IDS` read `[^[]*\[` — which stops at the `[` in
 * `readonly string[]` and therefore captured nothing, every time. The check
 * reported zero extension IDs whether there were zero or fifty, so the one
 * assertion most likely to matter later was dead on arrival and looked green.
 * Proved by adding an ID and watching the gate pass.
 *
 * The built module cannot be wrong about what the code exports. Every phase in
 * `verify-phase.mjs` runs `tsc --build --force` before reaching any gate, so it
 * is always there; when it is not, this exits 2 (did not run) rather than
 * quietly asserting against nothing.
 */
const DIST = join(ROOT, 'packages', 'core', 'dist', 'enforce', 'blocklist.js');
if (!existsSync(DIST)) {
  console.error('\nThe core is not built. Run `npx tsc --build` first.\n');
  process.exit(2);
}
const { SEEDED_DISTRACTIONS, CLOAK_EXTENSION_IDS } = await import(
  pathToFileURL(DIST).href
);

const doc = read('docs', 'ENFORCEMENT.md');
const failures = [];
const must = (label, present, detail) => {
  if (!present) failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`);
};

// ── 1. the document agrees with the code ─────────────────────────────────────

const blocklist = read('packages', 'core', 'src', 'enforce', 'blocklist.ts');
const seededCount = SEEDED_DISTRACTIONS.length;
must(
  `the document does not state the seeded distraction count (${String(seededCount)})`,
  seededCount > 0 && doc.includes(`${String(seededCount)} distraction domains`),
  'the hosts layer sinks this list in place of an allowlist, so the number is the size of the gap',
);

const dns = read('packages', 'core', 'src', 'enforce', 'dns.ts');
const resolver = /export const PINNED_RESOLVER = '([^']+)'/.exec(dns)?.[1];
must(
  `the document does not name the resolver Cloak pins (${String(resolver)})`,
  resolver !== undefined && doc.includes(resolver),
);
const browsers = [...dns.matchAll(/browser: '([^']+)'/g)].map((m) => m[1]);
must('no DoH policy browsers found in dns.ts', browsers.length > 0);
for (const b of browsers) {
  must(`the document does not list ${b}, whose DoH policy Cloak writes`, doc.includes(b));
}

const hosts = read('packages', 'core', 'src', 'enforce', 'hosts.ts');
for (const [name, re] of [
  ['open', /const OPEN_PREFIX = '([^']+)'/],
  ['close', /const CLOSE_PREFIX = '([^']+)'/],
]) {
  const marker = re.exec(hosts)?.[1];
  must(
    `the document does not show the ${name} hosts marker (${String(marker)})`,
    marker !== undefined && doc.includes(marker),
  );
}

const firewall = read('packages', 'core', 'src', 'enforce', 'firewall.ts');
const group = /export const GROUP = '([^']+)'/.exec(firewall)?.[1];
must(
  'the document does not give the one command that removes every firewall rule',
  group !== undefined && doc.includes(`Remove-NetFirewallRule -Group ${group}`),
);

// The order layers are applied in is a fact about the composite, not a
// preference — restore runs it backwards, so a document that lists them wrongly
// describes a different rollback than the one that happens.
const windows = read('packages', 'core', 'src', 'enforce', 'windows.ts');
const order = /new CompositeEnforcer\(\[([^\]]+)\]\)/
  .exec(windows)?.[1]
  .split(',')
  .map((s) => s.trim())
  .filter((s) => s !== '');
must('could not read the enforcer order out of windows.ts', order !== undefined);
if (order !== undefined) {
  const rows = [...doc.matchAll(/^\|\s*(\d)\s*\|\s*`([a-zA-Z]+)`/gm)].map((m) => m[2]);
  const expected = order.map((n) => (n === 'processes' ? 'process' : n));
  must(
    `the document lists the layers as ${rows.join(' → ')} but they are applied ${expected.join(' → ')}`,
    rows.length === expected.length && rows.every((r, i) => r === expected[i]),
  );
}

/*
 * The extension status paragraph, gated against the thing that makes it true.
 *
 * `CLOAK_EXTENSION_IDS` is empty today, which is exactly why the document says
 * this layer is doing nothing on your machine. The moment somebody populates it
 * that sentence becomes false, and this is the check that notices — the document
 * would otherwise keep telling users the extension is not installed long after
 * it is, which is the same class of stale claim the document was written to fix.
 */
const idCount = CLOAK_EXTENSION_IDS.length;
must(
  idCount === 0
    ? 'the document must say the extension is not yet distributed while CLOAK_EXTENSION_IDS is empty'
    : `CLOAK_EXTENSION_IDS now has ${String(idCount)} entries — the document still says the extension is not distributed and must be rewritten`,
  idCount === 0
    ? doc.includes('not yet distributed')
    : !doc.includes('not yet distributed'),
);

// Light is a denylist. The document tells users their allow list does nothing
// there, and that is only true while the capability is off.
const lockdown = read('packages', 'shared', 'src', 'types', 'lockdown.ts');
const lightAllowlist = /const LIGHT[\s\S]*?websiteAllowlist: (true|false)/.exec(
  lockdown,
)?.[1];
must(
  'the document says Light does no allow-listing, but LIGHT.websiteAllowlist is now true',
  lightAllowlist === 'false',
);

// ── 2. nothing claims more than the mechanism can do ─────────────────────────

const OVERCLAIMS = [
  [
    /makes? (?:an|the) allowlist (?:true|mean)/i,
    'the firewall does not allowlist destinations',
  ],
  [/bypass-?proof/i, 'no layer is bypass-proof; an administrator can undo all of them'],
  [
    /(?:cannot|can't|impossible to) be bypassed/i,
    'every layer can be bypassed by the machine owner',
  ],
  [
    /tamper-?proof|unbreakable|fool-?proof|air-?tight/i,
    'overstates what a user-space tool can do',
  ],
  [
    /completely blocks?|totally blocks?|guarantees? (?:that )?you cannot/i,
    'no layer blocks completely',
  ],
];

const sources = [];
const walk = (dir) => {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'out') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(ts|tsx|mjs|md)$/.test(entry)) sources.push(full);
  }
};
walk(join(ROOT, 'packages'));
walk(join(ROOT, 'docs'));
walk(join(ROOT, 'scripts'));

for (const file of sources) {
  // This file names the phrases in order to ban them.
  if (file === fileURLToPath(import.meta.url)) continue;
  const text = readFileSync(file, 'utf8');
  const rel = relative(ROOT, file);
  for (const [pattern, why] of OVERCLAIMS) {
    const hit = pattern.exec(text);
    if (hit === null) continue;
    /*
     * Prose is allowed to quote a claim in order to retract it, and the honest
     * version of this codebase does exactly that in three places. So a hit is
     * excused when the surrounding lines carry retracting language.
     *
     * The window is two lines either side rather than the matched line alone,
     * because both real retractions here wrap: "This file used to open with
     * <claim>" puts the disclaimer on the line above. Line-only matching failed
     * on Cloak's own corrections, and a gate that fires on the fix is a gate
     * people switch off.
     *
     * This is a heuristic and it can be talked past — write "not" nearby and the
     * claim passes. It is aimed at the mistake that actually happened, which was
     * a sincere sentence nobody had checked, not at someone smuggling one in.
     */
    const line = text.slice(0, hit.index).split('\n').length;
    const lines = text.split('\n');
    const context = lines.slice(Math.max(0, line - 3), line + 1).join(' ');
    if (
      /\bnot\b|\bnone\b|never|false|removed|used to|earlier version|no layer|is not\b|rather than/i.test(
        context,
      )
    )
      continue;
    failures.push(`${rel}:${String(line)} claims "${hit[0]}" — ${why}`);
  }
}

// The retraction itself has to be in the document, in words, or the honest
// version of this is one refactor away from being lost.
must(
  'the document does not state plainly that the firewall gives no website allowlist',
  /firewall[\s\S]{0,400}?(?:does not|cannot) give you a website allowlist/i.test(doc) ||
    /Cannot:\s*\*?\*?give you a website allowlist/i.test(doc),
);
must(
  'the document does not say that none of this is bypass-proof',
  /not\s+(?:trying to be\s+)?bypass-?proof|Nothing here is bypass-?proof/i.test(doc),
);

// And the source files the document explains must point at it, so a reader who
// starts in the code finds the honest account rather than re-deriving it.
for (const [file, src] of [
  ['hosts.ts', hosts],
  ['firewall.ts', firewall],
  ['blocklist.ts', blocklist],
]) {
  must(
    `${file} does not point the reader at docs/ENFORCEMENT.md`,
    src.includes('docs/ENFORCEMENT.md'),
  );
}

if (failures.length > 0) {
  console.error('\nENFORCEMENT.md check FAILED:');
  for (const f of failures) console.error('  • ' + f);
  console.error('');
  process.exit(1);
}

console.log(
  'ENFORCEMENT.md OK — counts, resolver, markers, layer order and extension status match the source, and nothing over-claims',
);
