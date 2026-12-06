import { describe, expect, it } from 'vitest';
import * as shared from './index.js';

/**
 * Guards the public surface of @cloak/shared.
 *
 * The browser extension, the service and the renderer all import from here, so an
 * accidentally dropped export is a runtime failure in three places at once.
 */
describe('package surface', () => {
  it('exposes a semver-shaped version and an integer protocol version', () => {
    expect(shared.CLOAK_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Number.isInteger(shared.IPC_PROTOCOL_VERSION)).toBe(true);
    expect(shared.IPC_PROTOCOL_VERSION).toBeGreaterThan(0);
  });

  it.each([
    'normalizeHost',
    'parseHostRule',
    'hostMatchesRule',
    'toUrl',
    'isLoopback',
    'isPrivateNetwork',
    'isIpLiteral',
    'baseDomain',
    'CompiledWebsitePolicy',
    'CompiledAppPolicy',
    'decideYouTube',
    'parseYouTubeUrl',
    'isYouTubeUrl',
    'isProtectedProcess',
    'expandCategories',
    'categoryOf',
    'capabilitiesFor',
    'isAtLeast',
    'isEnforcing',
    'isMutable',
    'allow',
    'block',
    'CloakError',
    'SessionFrozenError',
    'IllegalTransitionError',
    'TamperedStateError',
    'PolicyValidationError',
  ])('exports %s', (name) => {
    expect(shared).toHaveProperty(name);
  });

  it('has no runtime dependency on Node built-ins', async () => {
    // This package must load inside the browser extension. Importing node:crypto
    // or node:fs here would break the Fortress at run time, not build time.
    const { readFileSync } = await import('node:fs');
    const { globSync } = await import('node:fs');
    const files = globSync('packages/shared/src/**/*.ts').filter(
      (f: string) => !f.endsWith('.test.ts'),
    );
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, `${f} imports a Node built-in`).not.toMatch(/from\s+'node:/);
    }
  });
});
