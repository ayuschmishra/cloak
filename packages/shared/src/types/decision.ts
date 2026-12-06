/**
 * The result of asking the policy engine "may this happen?".
 *
 * Every decision carries a reason, because the UI shows the user exactly why
 * something was blocked and the history logs it.
 */
export type DecisionVerdict = 'allow' | 'block';

export type DecisionReason =
  | 'explicit-allow'
  | 'explicit-deny'
  | 'category-allow'
  | 'category-deny'
  | 'dependency-allow'
  | 'loopback-allow'
  | 'private-network-allow'
  | 'default-allow'
  | 'default-block'
  | 'url-rule-allow'
  | 'url-rule-deny'
  | 'youtube-channel-allow'
  | 'youtube-video-allow'
  | 'youtube-playlist-allow'
  | 'youtube-surface-allow'
  | 'youtube-surface-blocked'
  | 'youtube-unapproved'
  | 'protected-process'
  | 'malformed-input';

export interface Decision {
  readonly verdict: DecisionVerdict;
  readonly reason: DecisionReason;
  /** The rule that decided it, for display: e.g. 'github.com' or 'social-media'. */
  readonly rule: string | null;
}

export function allow(reason: DecisionReason, rule: string | null = null): Decision {
  return Object.freeze({ verdict: 'allow' as const, reason, rule });
}

export function block(reason: DecisionReason, rule: string | null = null): Decision {
  return Object.freeze({ verdict: 'block' as const, reason, rule });
}
