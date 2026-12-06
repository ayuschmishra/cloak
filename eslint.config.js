// @ts-check
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-ext/**',
      '**/dist-sea/**',
      '**/out/**',
      '**/build/**',
      '**/node_modules/**',
      '**/coverage/**',
      'packages/ui/preview/**',
      'packages/ui/release/**',
      // Bundled by build-install-helpers.mjs — generated, not source.
      'packages/ui/resources/install/**',
      // Delivered files, not source. Kept in step with .prettierignore — the two
      // drifting apart is what made the format step platform-dependent.
      'Claude outputs/**',
      '**/*.d.ts',
    ],
  },
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: [
            '*.config.ts',
            '*.config.js',
            '*.config.mjs',
            'packages/*/*.config.ts',
          ],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'inline-type-imports' },
      ],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: true },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      'no-restricted-syntax': [
        'error',
        {
          // Design rule: elapsed time must never come from the wall clock.
          // MonotonicClock is the only sanctioned source. See docs/DEVELOPMENT_PLAN.md R-clock.
          selector: "MemberExpression[object.name='Date'][property.name='now']",
          message:
            'Date.now() is banned in Cloak. Use MonotonicClock for elapsed time, or WallClock.now() when a real timestamp is genuinely needed.',
        },
      ],
    },
  },
  {
    // Tests and the clock implementation itself are allowed to touch the wall clock.
    files: ['**/*.test.ts', '**/*.spec.ts', '**/clock/**', '**/scripts/**'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  {
    // The renderer talks to the DOM and to React; those globals are legitimate there.
    files: ['packages/ui/src/**/*.{ts,tsx}'],
    rules: {
      // A React component's props are frequently optional-by-design.
      '@typescript-eslint/no-unnecessary-condition': 'off',
    },
  },
  {
    files: ['**/*.js', '**/*.mjs', '*.config.ts', 'packages/*/*.config.ts'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    // The MV3 entry points declare `chrome` so the browser API is typed without
    // pulling in @types/chrome for two files. The declaration reads as an unused
    // variable to the rule; it is the type of a global the browser supplies.
    // Last in the array, so it wins over the recommended configs rather than
    // being re-enabled by them.
    files: ['packages/extension/src/background.ts', 'packages/extension/src/content.ts'],
    rules: { '@typescript-eslint/no-unused-vars': 'off' },
  },
);
