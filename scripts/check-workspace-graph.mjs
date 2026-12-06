#!/usr/bin/env node
/**
 * Guards three structural invariants:
 *   1. @cloak/shared has no runtime dependencies (it is pure types + logic).
 *   2. The workspace dependency graph is acyclic.
 *   3. The interface reaches the core only through `@cloak/core/client`.
 *
 * The third is design rule R8 expressed as a build failure. The Electron process
 * needs the RPC client to talk to the service; it must not be able to import a
 * `Daemon`, a `SessionEngine` or an enforcer, because a process that can
 * construct those can start a session or restore the machine behind the
 * service's back. `@cloak/core/client` exports the client surface and nothing
 * else, so importing the package root from the UI is the thing to catch.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PKG_DIR = join(ROOT, 'packages');

const pkgs = new Map();
for (const name of readdirSync(PKG_DIR)) {
  try {
    const json = JSON.parse(readFileSync(join(PKG_DIR, name, 'package.json'), 'utf8'));
    pkgs.set(json.name, {
      dir: name,
      deps: Object.keys({ ...json.dependencies, ...json.devDependencies }).filter((d) =>
        d.startsWith('@cloak/'),
      ),
      allDeps: Object.keys({ ...json.dependencies }),
    });
  } catch {
    /* not a package */
  }
}

const errors = [];

// 1. shared must stay dependency-free
const shared = pkgs.get('@cloak/shared');
if (!shared) errors.push('@cloak/shared is missing');
else if (shared.allDeps.length > 0)
  errors.push(
    `@cloak/shared must have zero runtime dependencies, found: ${shared.allDeps.join(', ')}`,
  );

// 2. no cycles
const WHITE = 0,
  GRAY = 1,
  BLACK = 2;
const color = new Map([...pkgs.keys()].map((k) => [k, WHITE]));
const stack = [];
function visit(name) {
  color.set(name, GRAY);
  stack.push(name);
  for (const dep of pkgs.get(name)?.deps ?? []) {
    if (!pkgs.has(dep)) continue;
    if (color.get(dep) === GRAY) {
      errors.push(`dependency cycle: ${[...stack, dep].join(' → ')}`);
    } else if (color.get(dep) === WHITE) {
      visit(dep);
    }
  }
  stack.pop();
  color.set(name, BLACK);
}
for (const name of pkgs.keys()) if (color.get(name) === WHITE) visit(name);

// 3. R8 — the interface may hold a client, never the machinery behind it.
const UI_SRC = join(PKG_DIR, 'ui', 'src');
const walk = (dir) => {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === 'out') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
};

try {
  for (const file of walk(UI_SRC)) {
    const text = readFileSync(file, 'utf8');
    // `@cloak/core` exactly, or any subpath that is not /client.
    for (const m of text.matchAll(/from '(@cloak\/core(?:\/[^']*)?)'/g)) {
      const spec = m[1];
      if (spec === '@cloak/core/client') continue;
      errors.push(
        `${file.slice(ROOT.length + 1)} imports "${spec}" — the interface may use ` +
          `@cloak/core/client only (design rule R8: the UI holds no authority)`,
      );
    }
  }
} catch (err) {
  errors.push(`could not scan the UI sources: ${String(err)}`);
}

if (errors.length) {
  console.error('\nWorkspace graph check FAILED:');
  for (const e of errors) console.error('  • ' + e);
  console.error('');
  process.exit(1);
}
console.log(
  `workspace graph OK — ${pkgs.size} packages, no cycles, @cloak/shared is ` +
    `dependency-free, and the interface reaches the core only through its client`,
);
