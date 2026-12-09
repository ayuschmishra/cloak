/**
 * How often the browser extension checks in, and how long the service waits
 * before it counts the extension as gone (VM finding B39).
 *
 * Both sides read these from here so they can't drift apart again. With a
 * one-minute alarm and 30 s / 60 s "unheard" timeouts, an idle browser whose
 * service worker had gone to sleep missed a check-in and was closed mid-block
 * even though its extension worked. The alarm now fires every 30 s (Chrome 120
 * is the first version that honours a period below one minute), and both
 * timeouts are two minutes, so several check-ins must be missed in a row
 * before the service acts.
 */

/** The extension's refresh alarm period. Needs Chrome/Edge 120 or later. */
export const EXTENSION_ALARM_PERIOD_MINUTES = 0.5;

/** The oldest Chromium that honours `EXTENSION_ALARM_PERIOD_MINUTES`. */
export const EXTENSION_MINIMUM_CHROME_VERSION = 120;

/** How long the YouTube filter may go unheard from before it counts as gone. */
export const YOUTUBE_FILTER_UNHEARD_MS = 120_000;

/** How long the website filter may go unheard from before it counts as gone. */
export const WEBSITE_FILTER_UNHEARD_MS = 120_000;
