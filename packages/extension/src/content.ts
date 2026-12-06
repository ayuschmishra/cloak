/**
 * The content script.
 *
 * Its whole job is to keep the stylesheet applied. The service worker injects it
 * first, before the page paints; this re-applies it, because YouTube is a
 * single-page application — navigating from a lecture to the home page never
 * reloads the document, so nothing else would run again.
 */
import { styleSheetFor } from './surfaces.js';
import type { PolicyState } from './policy-client.js';
import { SEALED_POLICY } from './policy-client.js';

/* global chrome */
declare const chrome: {
  storage: { session: { get(keys: string[]): Promise<Record<string, unknown>> } };
};

const STYLE_ID = 'cloak-fortress';
const STATE_KEY = 'cloak-policy-state';

async function policy(): Promise<ReturnType<typeof styleSheetFor> | null> {
  const stored = (await chrome.storage.session.get([STATE_KEY]))[STATE_KEY] as
    PolicyState | undefined;
  if (stored === undefined) return styleSheetFor(SEALED_POLICY);
  switch (stored.kind) {
    case 'filtering':
      return styleSheetFor(stored.youtube);
    case 'idle':
      return null;
    case 'sealed':
      return styleSheetFor(SEALED_POLICY);
  }
}

async function apply(): Promise<void> {
  const css = await policy();
  const existing = document.getElementById(STYLE_ID);
  if (css === null || css === '') {
    existing?.remove();
    return;
  }
  if (existing instanceof HTMLStyleElement) {
    if (existing.textContent !== css) existing.textContent = css;
    return;
  }
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = css;
  // `documentElement` rather than `head`: at document_start there is no head yet,
  // and waiting for one is how a feed gets a chance to paint.
  document.documentElement.append(style);
}

void apply();

// YouTube announces its own client-side navigations. Listening for them costs
// nothing and covers the case a MutationObserver would handle far more
// expensively — a page that changes without a load.
window.addEventListener('yt-navigate-finish', () => void apply());
document.addEventListener('DOMContentLoaded', () => void apply());
