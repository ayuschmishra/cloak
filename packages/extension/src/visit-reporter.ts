/**
 * Reports a completed site-visit dwell to the Cloak service — `POST /visit`
 * (parity plan phase 13), the write-side counterpart to `PolicyClient`'s
 * read-side `/policy`.
 *
 * Fire-and-forget, deliberately: a failed report changes nothing about how
 * this extension already decided to handle the tab (`decideNavigation`
 * already ran, and blocking a page never depended on statistics), and it is
 * not queued or retried — the next dwell to complete is a fresh attempt, not
 * a backlog. Statistics are a nice-to-have on top of a filter that has
 * already done its job; they must never become a reason navigation waits on
 * a network call to localhost.
 */
import type { Fetcher } from './policy-client.js';

export interface VisitReport {
  readonly target: string;
  readonly startedAtWallClock: number;
  readonly endedAtWallClock: number;
  readonly incognito: boolean;
}

/** `/policy`'s own URL with the path swapped for `/visit` — same host, same port. */
export function visitUrlFrom(policyUrl: string): string {
  return policyUrl.replace(/\/policy$/, '/visit');
}

export interface VisitReporterOptions {
  readonly url?: string | undefined;
  readonly token: () => Promise<string | null>;
  readonly fetcher: Fetcher;
}

export class VisitReporter {
  readonly #url: string;
  readonly #token: () => Promise<string | null>;
  readonly #fetcher: Fetcher;

  constructor(options: VisitReporterOptions) {
    this.#url = options.url ?? visitUrlFrom('http://127.0.0.1:47113/policy');
    this.#token = options.token;
    this.#fetcher = options.fetcher;
  }

  /**
   * Never throws or rejects — see the module doc comment on why this is
   * fire-and-forget. Every step that can fail (reading the token, the
   * network call itself) is inside the same guard, not just the fetch: a
   * caller that awaits this is never left holding a rejected promise over a
   * statistics report.
   */
  async report(visit: VisitReport): Promise<void> {
    try {
      const token = await this.#token();
      // No token means sealed, the same "cannot be the filter" state
      // `PolicyClient` refuses to pretend otherwise in — nothing to report to.
      if (token === null || token === '') return;
      await this.#fetcher(this.#url, {
        headers: { 'x-cloak-token': token, 'content-type': 'application/json' },
        method: 'POST',
        body: JSON.stringify(visit),
      });
    } catch {
      /* fire-and-forget */
    }
  }
}
