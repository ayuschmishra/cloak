import { contextBridge, ipcRenderer } from 'electron';
import type { CoreEvent, RequestName } from '@cloak/shared';
import type { AppSettingsPatch, ShellState } from '../shell/app-settings.js';

/** What the main process knows about its link to the service. */
export interface ConnectionStatus {
  readonly state: 'connecting' | 'connected' | 'unavailable';
  readonly detail: string | null;
}

/**
 * The renderer's only channel to anything privileged.
 *
 * `contextIsolation` is on and `nodeIntegration` is off, so the renderer gets
 * exactly these two functions and nothing else — no `require`, no filesystem,
 * no direct socket to the service. A compromised page (or a mistake of mine in
 * the React tree) cannot reach past this boundary.
 */
const api = {
  request: (method: RequestName, params: unknown): Promise<unknown> =>
    ipcRenderer.invoke('cloak:request', method, params),

  subscribe: (listener: (event: CoreEvent) => void): (() => void) => {
    const handler = (_e: unknown, event: CoreEvent): void => listener(event);
    ipcRenderer.on('cloak:event', handler);
    return () => ipcRenderer.removeListener('cloak:event', handler);
  },

  /**
   * Whether the service is reachable, and why not when it is not.
   *
   * Its own channel rather than a new `CoreEvent`. `CoreEvent` is the service's
   * vocabulary, and "the window cannot reach the service" is not something the
   * service can ever say — inventing a variant for it would put a message in
   * that union that no service will ever send.
   */
  connection: (): Promise<ConnectionStatus> =>
    ipcRenderer.invoke('cloak:connection') as Promise<ConnectionStatus>,

  onConnectionChange: (listener: (status: ConnectionStatus) => void): (() => void) => {
    const handler = (_e: unknown, status: ConnectionStatus): void => listener(status);
    ipcRenderer.on('cloak:connection', handler);
    return () => ipcRenderer.removeListener('cloak:connection', handler);
  },

  /** The tray's quick-start, which the renderer turns into a real session. */
  onQuickStart: (listener: (minutes: number) => void): (() => void) => {
    const handler = (_e: unknown, minutes: number): void => listener(minutes);
    ipcRenderer.on('cloak:quick-start', handler);
    return () => ipcRenderer.removeListener('cloak:quick-start', handler);
  },

  /**
   * The app's own settings — tray, sign-in, notifications.
   *
   * Its own pair of channels, not a `RequestName`: these are the window's
   * business, held by the main process, and never reach the service. Nothing
   * here can change what is blocked.
   */
  /**
   * The keep-on-top timer: a small always-on-top window in the top-right corner
   * of the screen. Window management only — it shows the same state the main
   * window does and cannot change a session.
   */
  timer: {
    keepOnTop: (): Promise<void> =>
      ipcRenderer.invoke('cloak:timer:keep-on-top') as Promise<void>,
    backToFull: (): Promise<void> =>
      ipcRenderer.invoke('cloak:timer:back') as Promise<void>,
    close: (): Promise<void> => ipcRenderer.invoke('cloak:timer:close') as Promise<void>,
  },

  shell: {
    get: (): Promise<ShellState> =>
      ipcRenderer.invoke('cloak:shell:get') as Promise<ShellState>,
    set: (patch: AppSettingsPatch): Promise<ShellState> =>
      ipcRenderer.invoke('cloak:shell:set', patch) as Promise<ShellState>,
  },
};

contextBridge.exposeInMainWorld('cloak', api);

export type CloakBridge = typeof api;
