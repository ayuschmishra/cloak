import {
  DEFAULT_APP_SETTINGS,
  applyAppSettingsPatch,
  type AppSettingsPatch,
  type ShellState,
} from '../../shell/app-settings.js';

/**
 * The window's view of the app's own settings — tray, sign-in, notifications.
 *
 * A sibling of `CoreClient`, not part of it: these never reach the service,
 * and a fake service that also faked the shell would blur which of the two
 * holds what.
 */
export interface ShellClient {
  get(): Promise<ShellState>;
  set(patch: AppSettingsPatch): Promise<ShellState>;
}

interface ShellBridge {
  readonly shell?: ShellClient;
}

/**
 * The real shell, via the preload bridge, or an in-memory stand-in when there
 * is none — the preview build and the tests. The stand-in reports sign-in
 * launch as unavailable, which is also the truth for a development build.
 */
export function chooseShell(): ShellClient {
  const bridge = (globalThis as { cloak?: ShellBridge }).cloak;
  if (bridge?.shell !== undefined) return bridge.shell;
  return new MemoryShell();
}

export class MemoryShell implements ShellClient {
  #state: ShellState;

  constructor(initial: Partial<ShellState> = {}) {
    this.#state = {
      settings: DEFAULT_APP_SETTINGS,
      launchAtSignIn: false,
      launchAtSignInAvailable: false,
      ...initial,
    };
  }

  get(): Promise<ShellState> {
    return Promise.resolve(this.#state);
  }

  set(patch: AppSettingsPatch): Promise<ShellState> {
    this.#state = {
      ...this.#state,
      settings: applyAppSettingsPatch(this.#state.settings, patch),
      launchAtSignIn:
        this.#state.launchAtSignInAvailable && typeof patch.launchAtSignIn === 'boolean'
          ? patch.launchAtSignIn
          : this.#state.launchAtSignIn,
    };
    return Promise.resolve(this.#state);
  }
}
