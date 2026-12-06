import { fileURLToPath } from 'node:url';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

const shared = fileURLToPath(new URL('../shared/src/index.ts', import.meta.url));
/*
 * The core's *client* only — never the package root.
 *
 * Aliased to source like `@cloak/shared`, so the main process bundle does not
 * depend on the core having been built for the app to start. The entry point is
 * deliberately `client.ts` and not `index.ts`: design rule R8 says this process
 * holds no authority, and `check-workspace-graph.mjs` fails the build if any UI
 * source imports the root.
 */
const coreClient = fileURLToPath(new URL('../core/src/client.ts', import.meta.url));

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@cloak/shared': shared, '@cloak/core/client': coreClient } },
    build: {
      rollupOptions: {
        input: fileURLToPath(new URL('./src/main/index.ts', import.meta.url)),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@cloak/shared': shared } },
    build: {
      rollupOptions: {
        input: fileURLToPath(new URL('./src/preload/index.ts', import.meta.url)),
        // CommonJS, not ESM: the window runs with `sandbox: true`, and a
        // sandboxed renderer cannot load an ESM preload (`index.mjs` failed in
        // the VM with "Cannot use import statement outside a module", leaving
        // the renderer with no bridge to the service).
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: fileURLToPath(new URL('./src/renderer', import.meta.url)),
    plugins: [react()],
    resolve: { alias: { '@cloak/shared': shared } },
    build: {
      rollupOptions: {
        input: fileURLToPath(new URL('./src/renderer/index.html', import.meta.url)),
      },
    },
  },
});
