import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { FakeCore } from './core/FakeCore.js';
import { BridgeCore, cloakBridge } from './core/BridgeCore.js';
import type { CoreClient } from './core/CoreClient.js';
import './styles/global.css';
import './styles/ct.css';
import './styles/mine.css';
import { MiniTimer } from './components/TimerCard.js';

/**
 * Renderer entry point.
 *
 * Inside Electron the preload exposes `window.cloak` and the app talks to the
 * real service. In a plain browser — the preview build, the layout check — there
 * is no bridge and it runs against `FakeCore`.
 *
 * The choice is made by what is actually there rather than by a build flag,
 * which matters: this file used to construct `FakeCore` unconditionally, in
 * packaged builds as much as in the preview, so the shipped application ran
 * against an in-memory stand-in and no build produced a real one. A flag would
 * have been one more thing to set wrong. The bridge either exists or it does not.
 */

/**
 * The preview starts **idle**; `?locked=1` starts it mid-session.
 *
 * Idle is the default because it is the only state you can walk the whole
 * product from: set a stop code in Settings, start a session, take a break, end
 * it with the code. Starting locked skipped straight to the prettiest screen and
 * made half the features unreachable — Settings is frozen during a session, so
 * the stop code could not be set, so it could not be tried.
 *
 * `?locked=1` still exists for looking at the active screen directly, and the
 * layout check uses it. `?failed=1` opens the recovery screen, which has no
 * route through the interface by design — it replaces the interface.
 * `?extension=off` starts with the browser extension silent, for the
 * dashboard's extension hint.
 */
function chooseCore(): CoreClient {
  const bridge = cloakBridge();
  if (bridge !== null) return new BridgeCore(bridge);

  const params = new URLSearchParams(window.location.search);
  const fake = new FakeCore({
    startLocked: params.get('locked') === '1',
    startFailed: params.get('failed') === '1',
    live: true,
  });
  if (params.get('extension') === 'off') fake.setFilterRunning(false);
  return fake;
}

const core = chooseCore();

const container = document.getElementById('root');
if (container === null) throw new Error('#root is missing from index.html');

// The keep-on-top window loads this same page with #mini.
const isMini = window.location.hash === '#mini';

createRoot(container).render(
  <StrictMode>{isMini ? <MiniTimer core={core} /> : <App core={core} />}</StrictMode>,
);
