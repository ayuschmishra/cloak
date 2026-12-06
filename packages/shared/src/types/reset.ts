/**
 * The 48-hour master reset, as a read model.
 *
 * The arithmetic lives in `@cloak/core`'s `MasterReset`; only the *shape* of its
 * answer lives here. It is in the shared package because both ends need it — the
 * core to produce it, the interface to render a countdown from it — and because
 * one declaration cannot drift from itself. `WeeklyStats` in `ipc/contract.ts`
 * learned that lesson first: a second interface with the same fields is a copy,
 * and a copy is a thing that goes stale.
 *
 * Nothing here is configurable and nothing here is a policy. That is deliberate:
 * design rule R9 says no code path may delay the reset or make it conditional,
 * and a way out that a profile could configure would be a way out a profile
 * could make worse.
 */

/** Where a running countdown has got to. All durations in milliseconds. */
export interface ResetProgress {
  /** When the countdown began, in wall clock. For display only. */
  readonly startedWall: number;
  /** Credited time — the only number that decides whether the reset is done. */
  readonly creditedMs: number;
  readonly remainingMs: number;
  readonly durationMs: number;
  /** 0 to 1, for a progress bar. */
  readonly fraction: number;
  readonly complete: boolean;
  /**
   * How much credit has come from time the service was not running.
   *
   * Surfaced rather than hidden because it is the one number a user might
   * reasonably dispute, and because it explains an otherwise baffling
   * observation: that a machine which spends its nights switched off can stop
   * making progress. See the offline cap in `master-reset.ts`.
   */
  readonly offlineCreditedMs: number;
  readonly offlineRemainingMs: number;
}

/**
 * Whether a countdown is running, and how it is going.
 *
 * `not-started` carries a `reason` because "not started" has more than one
 * cause: nobody started one, or the file was unreadable and therefore *reads* as
 * not started. The interface shows the same thing either way — no countdown, and
 * a button to begin one — but a support question is answerable with the reason
 * and unanswerable without it.
 */
export type ResetStatus =
  | { readonly kind: 'not-started'; readonly reason: string }
  | { readonly kind: 'running'; readonly progress: ResetProgress }
  | { readonly kind: 'complete'; readonly progress: ResetProgress };
