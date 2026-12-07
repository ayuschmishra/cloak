/**
 * The keep-on-top timer window.
 *
 * In the app the preload exposes `cloak.timer`, and the main process opens a
 * small always-on-top window in the top-right corner of the screen, like the
 * Windows Clock's compact view. In a plain browser (the preview) there is no
 * bridge, so a popup stands in for it.
 */
export interface TimerWindowBridge {
  keepOnTop(): Promise<void>;
  backToFull(): Promise<void>;
  close(): Promise<void>;
}

export function timerWindow(): TimerWindowBridge {
  const bridged = (globalThis as { cloak?: { timer?: TimerWindowBridge } }).cloak?.timer;
  if (bridged !== undefined) return bridged;
  return {
    keepOnTop: () => {
      const w = 260;
      const h = 250;
      const left = (window.screen.availWidth || 1280) - w - 16;
      window.open(
        `${window.location.pathname}${window.location.search}#mini`,
        'cloak-mini',
        `popup,width=${String(w)},height=${String(h)},left=${String(left)},top=16`,
      );
      return Promise.resolve();
    },
    backToFull: () => {
      (window.opener as Window | null)?.focus();
      window.close();
      return Promise.resolve();
    },
    close: () => {
      window.close();
      return Promise.resolve();
    },
  };
}
