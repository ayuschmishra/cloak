/**
 * @cloak/extension — the YouTube Fortress browser extension.
 *
 * The exported surface is the *decision* logic, deliberately separated from the
 * MV3 plumbing that calls it. `background.ts` and `content.ts` are thin: they
 * translate browser events into calls on these functions and translate the
 * answers back into browser actions. Everything worth testing lives here and is
 * testable without a browser.
 */
export {
  DEFAULT_BRIDGE_URL,
  POLL_INTERVAL_MS,
  PolicyClient,
  SEALED_POLICY,
  type Fetcher,
  type PolicyClientOptions,
  type PolicyState,
} from './policy-client.js';
export {
  SURFACE_RULES,
  rulesFor,
  selectorsFor,
  styleSheetFor,
  type SurfaceRule,
} from './surfaces.js';
export {
  blockedPageUrl,
  decideNavigation,
  type NavigationAction,
  type NavigationOptions,
} from './navigation.js';
