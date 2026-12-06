#!/usr/bin/env node
/**
 * The renderer's development server actually serves the app.
 *
 * Written because `npm run app` opened a blank white window on Ayush's machine
 * while every check here was green. The production build was verified and the
 * dev server was not, and only the dev server runs React Refresh — so the one
 * transform that was broken was the one nothing exercised.
 *
 * The break: `@vitejs/plugin-react@6` requires Vite 8 and imports `vite/internal`,
 * `electron-vite@5` accepts only Vite 5–7, so npm nested Vite 7 under
 * `packages/ui` while the plugin resolved Vite 8 at the root. Two Vite runtimes
 * in one server, and every module came back a 500 the browser rendered as
 * nothing.
 *
 * So this boots the real renderer configuration and asks for the entry module.
 * The config is loaded from `electron.vite.config.ts` rather than rebuilt here,
 * because a check that reconstructs the thing it is checking tests its own copy.
 *
 * Exit codes: 0 pass, 1 fail, 2 did not run.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const UI = join(ROOT, 'packages', 'ui');
const CONFIG = join(UI, 'electron.vite.config.ts');

if (!existsSync(CONFIG)) {
  console.error(`\nNo renderer configuration at ${CONFIG}\n`);
  process.exit(2);
}

/*
 * Resolved the way the interface itself would resolve it, not from a fixed
 * path. Whether vite ends up nested under `packages/ui` or hoisted to the root
 * is npm's decision and it changes with every install — the first version of
 * this check hardcoded the nested path and stopped running entirely the moment
 * npm hoisted it, which is a check that disappears exactly when the tree moves.
 */
const requireFromUi = createRequire(join(UI, 'package.json'));
let VITE;
try {
  VITE = requireFromUi.resolve('vite');
} catch {
  console.error(`\nThe interface's vite is not installed. Run \`npm install\`.\n`);
  process.exit(2);
}

const { createServer, loadConfigFromFile } = await import(pathToFileURL(VITE).href);

const failures = [];
const check = (label, ok, detail) => {
  if (ok) console.log(`  ✔ ${label}`);
  else {
    console.log(`  ✘ ${label}`);
    failures.push(detail === undefined ? label : `${label}: ${detail}`);
  }
};

console.log('\nThe interface renders in development, not just in a production build\n');

let server = null;
try {
  const loaded = await loadConfigFromFile(
    { command: 'serve', mode: 'development' },
    CONFIG,
    UI,
  );
  const renderer = loaded?.config?.renderer;
  check('the renderer configuration loads', renderer !== undefined);
  if (renderer === undefined) throw new Error('no renderer section in the config');

  server = await createServer({
    ...renderer,
    configFile: false,
    server: { port: 5197, host: '127.0.0.1', strictPort: true },
    // The transform is what is being tested, not the dependency optimiser, and
    // pre-bundling react from cold costs more than the rest of this gate.
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
  });
  await server.listen();

  const res = await fetch('http://127.0.0.1:5197/main.tsx');
  const body = await res.text();

  check(
    'the entry module is served, not a 500',
    res.status === 200,
    `status ${String(res.status)} — ${body.slice(0, 300)}`,
  );
  check(
    'and it is JavaScript rather than an error page',
    !body.includes('<!DOCTYPE html>'),
    body.slice(0, 200),
  );
  check(
    'the application actually mounts from it',
    body.includes('createRoot'),
    'the entry no longer creates a React root',
  );

  // Asked of a module that exports a component. `main.tsx` declares none, so
  // the refresh runtime is not injected there — the first version of this check
  // asserted it was, and failed against a perfectly working server.
  const appRes = await fetch('http://127.0.0.1:5197/App.tsx');
  const app = await appRes.text();
  check(
    'a component module transforms too',
    appRes.status === 200 && !app.includes('<!DOCTYPE html>'),
    `status ${String(appRes.status)} — ${app.slice(0, 300)}`,
  );
  check(
    'React Refresh is wired into it, which is the transform that broke',
    /RefreshRuntime|react-refresh|\$RefreshReg\$/.test(app),
    app.slice(0, 400),
  );

  // The index.html the window loads has to reference that entry.
  const html = await (await fetch('http://127.0.0.1:5197/index.html')).text();
  check('and index.html points at it', html.includes('main.tsx'), html.slice(0, 200));
} catch (err) {
  failures.push(`threw: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  await server?.close();
}

if (failures.length > 0) {
  console.error('\nRenderer dev check FAILED:');
  for (const f of failures) console.error('  • ' + f);
  console.error('');
  process.exit(1);
}
console.log('\nrenderer dev check OK — the development server serves a working app\n');
process.exit(0);
