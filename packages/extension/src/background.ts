/**
 * The service worker.
 *
 * Deliberately thin. It owns the timer and the browser API calls; every decision
 * it makes comes from `policy-client.ts`, `navigation.ts` and `surfaces.ts`,
 * which know nothing about Chrome and are tested without it. Tab-focus tracking
 * (parity plan phase 13) follows the same split: `activity.ts`'s `hostToReport`
 * and `@cloak/shared`'s `advanceDwell` decide what changed; this file is only
 * the browser-event wiring and the fire-and-forget report.
 *
 * MV3 service workers are killed whenever the browser feels like it and revived
 * on the next event, so nothing here may live in a module variable and expect to
 * survive. The alarm re-creates the client each time it fires, and the policy is
 * kept in session storage — which is also why losing it is safe: a worker that
 * comes back with no policy is `sealed`, and sealed refuses everything. The
 * dwell in progress is kept the same way, so a worker restart mid-visit does
 * not lose the start time or silently double-count it.
 */
import {
  advanceDwell,
  EXTENSION_ALARM_PERIOD_MINUTES,
  type ActiveDwell,
} from '@cloak/shared';
import { PolicyClient, type PolicyState } from './policy-client.js';
import { decideNavigation } from './navigation.js';
import { styleSheetFor } from './surfaces.js';
import { hostToReport } from './activity.js';
import { VisitReporter, visitUrlFrom, type VisitReport } from './visit-reporter.js';

/* global chrome */
declare const chrome: {
  storage: {
    managed: { get(keys: string[]): Promise<Record<string, unknown>> };
    session: {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
    };
  };
  extension: { isAllowedIncognitoAccess(): Promise<boolean> };
  alarms: {
    create(name: string, info: { periodInMinutes: number }): void;
    onAlarm: { addListener(fn: () => void): void };
  };
  runtime: {
    getURL(path: string): string;
    onInstalled: { addListener(fn: () => void): void };
    onStartup: { addListener(fn: () => void): void };
  };
  webNavigation: {
    onBeforeNavigate: {
      addListener(
        fn: (details: { tabId: number; frameId: number; url: string }) => void,
        filter?: { url: { hostSuffix: string }[] },
      ): void;
    };
  };
  tabs: {
    update(tabId: number, props: { url: string }): Promise<unknown>;
    query(query: {
      active: boolean;
      lastFocusedWindow: boolean;
    }): Promise<{ id?: number; url?: string; incognito: boolean }[]>;
    onActivated: { addListener(fn: () => void): void };
    onRemoved: { addListener(fn: () => void): void };
    onUpdated: {
      addListener(fn: (tabId: number, changeInfo: { url?: string }) => void): void;
    };
  };
  windows: {
    onFocusChanged: { addListener(fn: (windowId: number) => void): void };
    WINDOW_ID_NONE: number;
  };
  scripting: {
    insertCSS(injection: { target: { tabId: number }; css: string }): Promise<void>;
  };
};

const ALARM = 'cloak-policy-refresh';
const STATE_KEY = 'cloak-policy-state';
/** The dwell in progress, persisted so a worker restart mid-visit loses nothing. */
const VISIT_KEY = 'cloak-current-visit';

async function managed(key: string, fallback: string | null): Promise<string | null> {
  try {
    const values = await chrome.storage.managed.get([key]);
    const value = values[key];
    return typeof value === 'string' && value !== '' ? value : fallback;
  } catch {
    // No managed storage at all — the extension was not installed by Cloak's
    // policy. Treated as "no token", which seals it.
    return fallback;
  }
}

const fetcher = (
  input: string,
  init: {
    headers: Record<string, string>;
    method?: string | undefined;
    body?: string | undefined;
  },
) =>
  fetch(input, {
    headers: init.headers,
    ...(init.method === undefined ? {} : { method: init.method }),
    ...(init.body === undefined ? {} : { body: init.body }),
  });

async function client(): Promise<PolicyClient> {
  const url = await managed('bridgeUrl', null);
  return new PolicyClient({
    ...(url === null ? {} : { url }),
    token: () => managed('bridgeToken', null),
    fetcher,
    incognitoAllowed: () => chrome.extension.isAllowedIncognitoAccess(),
  });
}

/** Same managed `bridgeUrl`, `/visit` instead of `/policy` — see `visitUrlFrom`. */
async function reporter(): Promise<VisitReporter> {
  const policyUrl = await managed('bridgeUrl', null);
  return new VisitReporter({
    url: visitUrlFrom(policyUrl ?? 'http://127.0.0.1:47113/policy'),
    token: () => managed('bridgeToken', null),
    fetcher,
  });
}

async function refresh(): Promise<PolicyState> {
  const state = await (await client()).refresh();
  await chrome.storage.session.set({ [STATE_KEY]: state });
  return state;
}

async function currentPolicy(): Promise<ReturnType<PolicyClient['effectivePolicy']>> {
  const stored = (await chrome.storage.session.get([STATE_KEY]))[STATE_KEY] as
    PolicyState | undefined;
  // A worker revived with nothing stored has not spoken to the service in this
  // browser session, so it seals rather than assuming the last answer still holds.
  const state: PolicyState = stored ?? { kind: 'sealed', reason: 'worker restarted' };
  switch (state.kind) {
    case 'filtering':
      return { youtube: state.youtube, website: state.website };
    case 'idle':
      return null;
    case 'sealed':
      return (await client()).effectivePolicy();
  }
}

/**
 * Re-derives "what tab has the user's attention" from scratch and reports
 * whatever dwell that just ended (parity plan phase 13).
 *
 * Called from every event that could plausibly mean the answer changed —
 * `tabs.onActivated`, `tabs.onUpdated`, `tabs.onRemoved`,
 * `windows.onFocusChanged` — rather than reasoning about each event's own
 * payload. A fresh `tabs.query` is cheap and is never wrong about the
 * current answer, which four separate hand-rolled interpretations of four
 * different event shapes could not promise as easily.
 */
async function refreshVisit(): Promise<void> {
  const stored = (await chrome.storage.session.get([VISIT_KEY]))[VISIT_KEY] as
    ActiveDwell | null | undefined;
  const current = stored ?? null;

  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const host = tab === undefined ? null : hostToReport(tab.url);
  const next =
    host === null || tab?.id === undefined
      ? null
      : { id: tab.id, target: host, incognito: tab.incognito };

  // A real timestamp is genuinely needed here, not elapsed time: `startedAt`/
  // `endedAtWallClock` are compared against the *core's* own wall clock once
  // reported, and a browser extension has no `MonotonicClock`/`WallClock` of
  // its own to read instead — those are Node-only, in `@cloak/core`, which
  // this package deliberately does not depend on.
  // eslint-disable-next-line no-restricted-syntax
  const { completed, current: started } = advanceDwell(current, next, Date.now());
  await chrome.storage.session.set({ [VISIT_KEY]: started });
  if (completed !== null) {
    const visit: VisitReport = { ...completed };
    void (await reporter()).report(visit);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  void refresh();
});
chrome.runtime.onStartup.addListener(() => {
  void refresh();
});
// Alarms are the only timer that survives the worker being torn down. Every
// 30 s (Chrome 120+), well inside the service's two-minute "unheard" timeout,
// so an idle browser is never closed for a sleeping worker (VM finding B39).
// Navigations refresh too, which is when it matters most.
chrome.alarms.create(ALARM, { periodInMinutes: EXTENSION_ALARM_PERIOD_MINUTES });
chrome.alarms.onAlarm.addListener(() => {
  void refresh();
});

chrome.tabs.onActivated.addListener(() => {
  void refreshVisit();
});
chrome.tabs.onRemoved.addListener(() => {
  void refreshVisit();
});
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  // Only a URL change can mean the active tab's dwell target changed — most
  // `onUpdated` firings are a favicon or a title, neither of which is "where
  // the time went".
  if (changeInfo.url === undefined) return;
  void refreshVisit();
});
chrome.windows.onFocusChanged.addListener(() => {
  // Fires with `WINDOW_ID_NONE` when the browser itself loses focus — the
  // query inside `refreshVisit` then finds no active-tab-of-a-focused-window,
  // `hostToReport` sees nothing, and the current dwell closes with nothing
  // new opened. Exactly "nobody has the user's attention in this browser".
  void refreshVisit();
});

// No `filter` argument: phase 11 widened this from YouTube-only to every
// navigation on the web, and `decideNavigation` itself declines anything that
// is not http(s)/file — browser chrome, other extensions, `data:`/`blob:`.
chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  if (details.frameId !== 0) return;
  void (async () => {
    const policy = await currentPolicy();
    const action = decideNavigation(details.url, policy, {
      blockedPage: chrome.runtime.getURL('blocked.html'),
    });
    if (action.kind === 'block') {
      await chrome.tabs.update(details.tabId, { url: action.redirectTo });
      return;
    }
    // Allowed, so the YouTube surfaces inside the page still need removing.
    // Injected from here as well as from the content script because
    // `insertCSS` applies before the page paints, which is what stops a feed
    // flashing up and then vanishing.
    if (policy !== null) {
      const css = styleSheetFor(policy.youtube);
      if (css !== '') {
        await chrome.scripting
          .insertCSS({ target: { tabId: details.tabId }, css })
          .catch(() => undefined);
      }
    }
    // Every navigation is also a chance to re-ask, which keeps the service's
    // liveness view fresh without waiting for the alarm.
    void refresh();
  })();
});
