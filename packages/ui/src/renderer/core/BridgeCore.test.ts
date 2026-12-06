import { describe, expect, it, vi } from 'vitest';
import { BridgeCore, cloakBridge, restoreCode, type CloakBridge } from './BridgeCore.js';

/** A bridge that answers however the test wants. */
function fakeBridge(over: Partial<CloakBridge> = {}): CloakBridge {
  return {
    request: () => Promise.resolve(undefined),
    subscribe: () => () => undefined,
    connection: () => Promise.resolve({ state: 'connected', detail: null }),
    onConnectionChange: () => () => undefined,
    onQuickStart: () => () => undefined,
    ...over,
  };
}

describe('recovering the error code an IPC hop threw away', () => {
  /*
   * Electron's `invoke` rejects with an Error carrying a message and nothing
   * else, so a CloakError's `code` does not survive. The interface keys its
   * wording on that code — "a session is locked" and "the service is not
   * running" need completely different words — so the main process prefixes it
   * into the message and this reads it back.
   */
  it('reads the code off the prefix and removes it from the message', () => {
    const err = restoreCode(new Error('[E_SESSION_FROZEN] Not permitted while locked.'));
    expect((err as { code?: string }).code).toBe('E_SESSION_FROZEN');
    expect(err.message).toBe('Not permitted while locked.');
  });

  it('sees through the framing Electron wraps around it', () => {
    const err = restoreCode(
      new Error(
        "Error invoking remote method 'cloak:request': Error: [E_NO_SERVICE] Not connected.",
      ),
    );
    expect((err as { code?: string }).code).toBe('E_NO_SERVICE');
    expect(err.message).toBe('Not connected.');
  });

  it('only reads a prefix, never a code mentioned in passing', () => {
    // A message that talks about a code is not a message carrying one. Matching
    // anywhere in the text would turn an explanation into a wrong verdict.
    const err = restoreCode(new Error('The service replied with E_SESSION_FROZEN once.'));
    expect((err as { code?: string }).code).toBeUndefined();
    expect(err.message).toBe('The service replied with E_SESSION_FROZEN once.');
  });

  it('passes through anything that is not shaped like an error', () => {
    expect(restoreCode('plain string').message).toBe('plain string');
    expect(restoreCode(undefined).message).toBe('undefined');
  });
});

describe('the bridge core', () => {
  it('forwards a request and returns exactly what came back', async () => {
    const request = vi.fn().mockResolvedValue({ sessionState: 'idle' });
    const core = new BridgeCore(fakeBridge({ request }));
    await expect(core.request('state.get', undefined)).resolves.toEqual({
      sessionState: 'idle',
    });
    expect(request).toHaveBeenCalledWith('state.get', undefined);
  });

  it('rethrows a refusal with its code intact', async () => {
    const core = new BridgeCore(
      fakeBridge({
        request: () => Promise.reject(new Error('[E_SESSION_FROZEN] no')),
      }),
    );
    await expect(core.request('profiles.save', {} as never)).rejects.toMatchObject({
      code: 'E_SESSION_FROZEN',
    });
  });

  it('reports itself disconnected until the bridge says otherwise', () => {
    const core = new BridgeCore(fakeBridge());
    // Constructed optimistic would tell the interface a service is there before
    // anything has answered, and the first screen would be built on a guess.
    expect(core.connected).toBe(false);
  });

  it('follows the connection as it changes', () => {
    const notifiers: ((s: {
      state: 'connected' | 'unavailable';
      detail: null;
    }) => void)[] = [];
    const core = new BridgeCore(
      fakeBridge({
        onConnectionChange: (fn) => {
          notifiers.push(fn);
          return () => undefined;
        },
      }),
    );
    const notify = notifiers[0];
    notify?.({ state: 'connected', detail: null });
    expect(core.connected).toBe(true);
    notify?.({ state: 'unavailable', detail: null });
    expect(core.connected).toBe(false);
  });

  it('passes a subscription straight through', () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn().mockReturnValue(unsubscribe);
    const core = new BridgeCore(fakeBridge({ subscribe }));
    const listener = vi.fn();
    expect(core.subscribe(listener)).toBe(unsubscribe);
    expect(subscribe).toHaveBeenCalledWith(listener);
  });
});

describe('finding the bridge', () => {
  it('is null in a plain browser, so the preview falls back to the fake', () => {
    expect(cloakBridge()).toBeNull();
  });

  it('is whatever the preload put on the window', () => {
    const bridge = fakeBridge();
    (globalThis as { cloak?: CloakBridge }).cloak = bridge;
    try {
      expect(cloakBridge()).toBe(bridge);
    } finally {
      delete (globalThis as { cloak?: CloakBridge }).cloak;
    }
  });
});
