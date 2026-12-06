import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

/**
 * Two projects, because the service and the interface need different
 * environments: the core runs in Node, the renderer needs a DOM. One
 * `npm test` still runs both, so a phase gate cannot pass while half the
 * suite is quietly skipped.
 */
const alias = {
  // Point cross-package imports at source, not dist. Without this, tests run
  // against the last build — so a change could pass its own suite while the
  // code under test was stale, and coverage would report 0% for live files.
  '@cloak/shared': src('./packages/shared/src/index.ts'),
  // The client subpath first: aliases match by prefix, so a bare '@cloak/core'
  // entry above this one would swallow '@cloak/core/client' and resolve the
  // interface's imports to the package root — the exact boundary
  // check-workspace-graph.mjs exists to defend.
  '@cloak/core/client': src('./packages/core/src/client.ts'),
  '@cloak/core': src('./packages/core/src/index.ts'),
  '@cloak/extension': src('./packages/extension/src/index.ts'),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'core',
          globals: false,
          environment: 'node',
          include: [
            'packages/shared/src/**/*.test.ts',
            'packages/core/src/**/*.test.ts',
            'packages/extension/src/**/*.test.ts',
            'packages/watchdog/src/**/*.test.ts',
          ],
        },
      },
      {
        /*
         * The phase acceptance tests (`tests/phase<N>/`).
         *
         * Its own project, not an extra include on `core`, so that
         * `--project phase` runs exactly the numbered exit tests from
         * PARITY_PLAN.md and nothing else. They import through `@cloak/core`
         * rather than by module path, which is deliberate: an exit test that
         * reached into `src/` could pass over a primitive the package does not
         * actually export.
         */
        resolve: { alias },
        test: {
          name: 'phase',
          globals: false,
          environment: 'node',
          include: ['tests/**/*.test.ts'],
        },
      },
      {
        /*
         * No React plugin here, deliberately.
         *
         * It was only ever providing the JSX transform; Fast Refresh is
         * meaningless in a test run. Keeping it coupled two things that do not
         * want the same Vite: `@vitejs/plugin-react@6` needs Vite 8 (which
         * vitest brings) while `electron-vite` pins the interface to Vite 7, and
         * having both in one tree is what produced a dev server that rendered a
         * blank window. esbuild's automatic JSX runtime does the same job here
         * with nothing to keep in step.
         */
        esbuild: { jsx: 'automatic', jsxImportSource: 'react' },
        resolve: { alias },
        test: {
          name: 'ui',
          globals: false,
          environment: 'jsdom',
          include: ['packages/ui/src/**/*.test.ts', 'packages/ui/src/**/*.test.tsx'],
          setupFiles: ['./packages/ui/src/renderer/__tests__/setup.ts'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'json-summary', 'html'],
      // `*.ts` and not `**`: a bare `**` swept in manifest.json, managed-schema.json
      // and firewall.test.ts.snap, which were reported at 0% and counted against the
      // thresholds. blocked.html was worse — the v8 remapper tried to parse it as
      // source and threw a rolldown error on `<!doctype html>` every run.
      include: [
        'packages/shared/src/**/*.ts',
        'packages/core/src/**/*.ts',
        // The watchdog ships in the product and is tested; leaving it out of the
        // measurement meant its thresholds were never actually enforced.
        'packages/watchdog/src/**/*.ts',
        // The extension's decision logic. Its MV3 entry points are excluded
        // below for the same reason the service's are: they are browser wiring
        // around functions that are covered here.
        'packages/extension/src/**/*.ts',
      ],
      exclude: [
        '**/*.test.ts',
        '**/index.ts',
        // Declaration-only modules: interfaces and type aliases compile to
        // nothing, so there is no behaviour to cover.
        'packages/shared/src/types/policy.ts',
        'packages/shared/src/types/profile.ts',
        'packages/shared/src/ipc/contract.ts',
        // Process entry points: argument parsing and a signal handler around a
        // call into code that is covered. They are exercised as real OS
        // processes by scripts/check-service.mjs, which the phase gate runs —
        // a unit test here could only re-assert what that script already
        // proves, and would do it without a real process, socket or signal.
        'packages/core/src/service/main.ts',
        'packages/watchdog/src/main.ts',
        // MV3 plumbing: an event listener and a `chrome.*` call per branch,
        // around the decision functions the tests do cover. Running them would
        // need a browser, which is what phase 6b's manual check is for.
        'packages/extension/src/background.ts',
        'packages/extension/src/content.ts',
        'packages/extension/src/blocked.ts',
      ],
      thresholds: { lines: 90, functions: 90, branches: 85, statements: 90 },
    },
  },
});
