/**
 * "Would this be blocked?" — answered without starting a session.
 *
 * The point is that a user editing an allowlist can check a URL against it
 * *before* committing to three hours behind it. Getting an allowlist subtly
 * wrong is the failure mode that makes a focus tool unusable: you sit down to
 * work, the one site you need is missing, and the only ways out are the ones
 * designed to be slow.
 *
 * This runs the same compiled policy the enforcer runs. It does not re-implement
 * the decision anywhere, because a preview that disagrees with enforcement is
 * worse than no preview.
 */

import type { Policy } from '../types/policy.js';
import type { Decision } from '../types/decision.js';
import { CompiledWebsiteRules } from './website-matcher.js';
import { CompiledAppPolicy } from './app-matcher.js';
import { decideYouTube } from './youtube-matcher.js';

export type PreviewKind = 'website' | 'application' | 'youtube';

export interface PreviewResult {
  readonly target: string;
  readonly kind: PreviewKind;
  readonly decision: Decision;
}

/**
 * Whether a sample names an executable rather than a web address.
 *
 * `.exe` is the whole test. It is a Windows product, the app policy is written
 * in executable names, and anything cleverer — guessing from the absence of a
 * dot, say — would misread a bare hostname like `localhost`.
 */
export function looksLikeExecutable(sample: string): boolean {
  return /\.exe$/i.test(sample.trim());
}

/**
 * Decides a list of samples.
 *
 * The policies are compiled once for the whole list rather than once per sample,
 * which matters when the interface previews a typed URL against an allowlist of
 * a few hundred rules on every keystroke.
 */
export function preview(
  policy: Policy,
  samples: readonly string[],
): readonly PreviewResult[] {
  const websites = CompiledWebsiteRules.compile(policy.websites);
  const apps = CompiledAppPolicy.compile(policy.apps);

  return samples.map((sample) => {
    const target = sample.trim();
    if (looksLikeExecutable(target)) {
      return { target, kind: 'application' as const, decision: apps.decide(target) };
    }
    // The Fortress first, and only where it applies: `decideYouTube` returns null
    // when it is off or the URL is not YouTube, which is the signal to fall
    // through to the ordinary website rules rather than to invent an answer.
    const youtube = decideYouTube(target, policy.youtube);
    if (youtube !== null) return { target, kind: 'youtube' as const, decision: youtube };
    return { target, kind: 'website' as const, decision: websites.decide(target) };
  });
}

/**
 * Decides one sample.
 *
 * Delegates rather than repeating the routing: two copies of "is this an
 * executable, is this YouTube, otherwise a website" would be two things to keep
 * in step, and the preview's whole value is that it agrees with enforcement.
 */
export function previewOne(policy: Policy, sample: string): PreviewResult {
  return preview(policy, [sample])[0] as PreviewResult;
}
