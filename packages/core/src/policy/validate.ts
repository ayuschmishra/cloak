import {
  BREAK_HARD_MAX_MS,
  CompiledTitleRules,
  CompiledWebsiteRules,
  PolicyValidationError,
  capabilitiesFor,
  parseHostRule,
  validateBreakGate,
  validateBreakSpec,
  validateLockSpec,
  type Policy,
} from '@cloak/shared';
import { breakPolicyOf } from './defaults.js';

export interface ValidationIssue {
  readonly severity: 'error' | 'warning';
  readonly field: string;
  readonly message: string;
}

/**
 * Checks a policy before it can be committed.
 *
 * Errors block the commit. Warnings are shown to the user but do not — a rule that
 * is merely unusual is the user's business, and Cloak should not be paternalistic
 * about how someone wants to configure their own focus session.
 */
export function validatePolicy(policy: Policy): readonly ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (field: string, message: string): void => {
    issues.push({ severity: 'error', field, message });
  };
  const warn = (field: string, message: string): void => {
    issues.push({ severity: 'warning', field, message });
  };

  /*
   * There is still nothing to validate about the *guaranteed* way out.
   *
   * Six checks used to stand here, guarding the emergency unlock's hold time,
   * confirmation phrase, reason length and cooldown against a policy that arrived
   * from disk or IPC rather than from a TypeScript call site. All six went with
   * the unlock in parity plan phase 8.4, and the reason they were not replaced by
   * equivalents for the 48-hour reset is the interesting part: the reset takes no
   * configuration, so there is no field a malicious or corrupt profile could set
   * to make *that* exit slower. Design rule R9.
   *
   * `lock` (phase 10) is a genuinely different case, checked just below: it
   * governs the *everyday* door, which a policy has always been allowed to
   * shape — Cloak had exactly one lock type before phase 10 named it, and the
   * new ones are more of the same freedom, not less. What is checked here is
   * only that a lock arriving from disk or IPC is *well-formed* — a `delay`
   * within Cold Turkey's own 1-minute-to-40-day range, a window that is not
   * empty — the same kind of defence the breaks section below already gives
   * every other field a policy has.
   */

  // ── lock ──────────────────────────────────────────────────────────────────
  for (const issue of validateLockSpec(policy.lock)) {
    err(issue.field, issue.message);
  }

  // ── breaks ────────────────────────────────────────────────────────────────
  // A break pauses the countdown and touches nothing else, so none of these can
  // weaken a session. They are checked because a policy arriving from disk or IPC
  // with, say, an earn ratio of 40 would hand out a lifetime of break time.
  const breaks = breakPolicyOf(policy);
  if (breaks.maxBreakMs > BREAK_HARD_MAX_MS) {
    err(
      'breaks.maxBreakMs',
      `A single break cannot exceed ${String(BREAK_HARD_MAX_MS / 60_000)} minutes.`,
    );
  }
  if (breaks.minBreakMs <= 0) {
    err('breaks.minBreakMs', 'The shortest break must be longer than zero.');
  }
  if (breaks.minBreakMs > breaks.maxBreakMs) {
    err(
      'breaks.minBreakMs',
      'The shortest break cannot be longer than the longest break.',
    );
  }
  if (breaks.cooldownMs < 0) err('breaks.cooldownMs', 'The cooldown cannot be negative.');
  // A two-member union, so this mostly fires on data that did not come from a
  // TypeScript call site — untyped JSON from disk or an old, pre-phase-12
  // record. `'full'` needs nothing further validated about it: relief has no
  // configuration of its own beyond the enum, because what it opens is derived
  // from the plan already in force at break time, not from anything the user
  // sets here — see `reliefPlanFor`.
  if (breaks.relief !== 'none' && breaks.relief !== 'full') {
    err('breaks.relief', 'Unknown relief setting.');
  }

  // What each break type earns or grants and how a break may be gated open —
  // parity plan phase 12b. Delegated to `breaks.ts` the same way `lock` is
  // delegated to `validateLockSpec`: both are discriminated unions whose
  // fields only make sense per-arm, so the per-arm checks live beside the
  // type rather than duplicated here.
  for (const issue of validateBreakSpec(breaks.spec)) {
    err(issue.field, issue.message);
  }
  for (const issue of validateBreakGate(breaks.gate)) {
    err(issue.field, issue.message);
  }
  if (
    breaks.enabled &&
    (breaks.spec.kind === 'accrual' || breaks.spec.kind === 'reward') &&
    breaks.spec.earnRatio === 0
  ) {
    warn(
      'breaks.spec.earnRatio',
      'Breaks are on but none can ever be earned, so the button will never enable.',
    );
  }

  // ── websites ──────────────────────────────────────────────────────────────
  const caps = capabilitiesFor(policy.lockdown);
  if (caps.websiteAllowlist && policy.websites.defaultAction === 'allow') {
    err(
      'websites.defaultAction',
      `${policy.lockdown} lockdown is allowlist-first, so anything unmatched must be blocked.`,
    );
  }

  for (const rule of [...policy.websites.allow, ...policy.websites.deny]) {
    if (parseHostRule(rule) === null) {
      err('websites', `"${rule}" is not a domain Cloak can understand.`);
      continue;
    }
    // A bare TLD matches every site under it — almost always a typo.
    if (!rule.includes('.') || /^\*?\.?[a-z]{2,}$/i.test(rule.replace(/^\*\./, ''))) {
      if (!rule.replace(/^\*\./, '').includes('.')) {
        warn(
          'websites',
          `"${rule}" covers an entire top-level domain. Did you mean a specific site?`,
        );
      }
    }
  }

  if (
    policy.websites.defaultAction === 'block' &&
    policy.websites.allow.length === 0 &&
    policy.websites.allowCategories.length === 0
  ) {
    warn(
      'websites.allow',
      'Nothing is allowed, so every website will be blocked for the whole session.',
    );
  }

  // The hosts file cannot see these — only the extension can — so they are
  // checked with the same parser the extension decides with, isolated from the
  // allow/deny lists above so a bad host rule and a bad URL pattern are never
  // reported as the same field.
  if (policy.websites.urlRules.length > 0) {
    const compiled = CompiledWebsiteRules.compile({
      allow: [],
      deny: [],
      allowCategories: [],
      denyCategories: [],
      allowDependencies: false,
      allowLoopback: false,
      allowPrivateNetwork: false,
      defaultAction: 'block',
      urlRules: policy.websites.urlRules,
    });
    for (const bad of compiled.invalidRules) {
      err('websites.urlRules', `"${bad}" is not a URL pattern Cloak can understand.`);
    }
  }

  // ── applications ──────────────────────────────────────────────────────────
  if (caps.appTermination && policy.apps.defaultAction === 'block') {
    if (policy.apps.allow.length === 0) {
      warn(
        'apps.allow',
        'No applications are allowed. Only system-protected programs will run.',
      );
    }
  }
  if (
    policy.apps.blockAction !== 'force-close' &&
    policy.apps.blockAction !== 'minimize'
  ) {
    err('apps.blockAction', 'Unknown action for blocked applications.');
  }
  // Window-title rules are extension-independent and checked with the same
  // matcher the sweeper will use, so the editor refuses exactly what would be
  // refused here. A pattern that matches every window is the one real hazard.
  const titleRules = CompiledTitleRules.compile(policy.apps.windowTitles);
  for (const bad of titleRules.invalidPatterns) {
    err(
      'apps.windowTitles',
      `"${bad}" is blank or matches every window — add some of the title's text.`,
    );
  }

  // ── youtube ───────────────────────────────────────────────────────────────
  if (policy.youtube.enabled) {
    const nothingAllowed =
      policy.youtube.allowedChannels.length === 0 &&
      policy.youtube.allowedVideos.length === 0 &&
      policy.youtube.allowedPlaylists.length === 0;
    if (nothingAllowed && policy.youtube.surfaces.homeFeed) {
      warn(
        'youtube',
        'The home feed is on but nothing is approved, so YouTube will be empty rather than blocked.',
      );
    }
    for (const id of policy.youtube.allowedVideos) {
      if (!/^[A-Za-z0-9_-]{11}$/.test(id)) {
        err('youtube.allowedVideos', `"${id}" is not a valid YouTube video ID.`);
      }
    }
  }

  return issues;
}

/** Throws `PolicyValidationError` if the policy has any errors. Warnings pass. */
export function assertPolicyValid(policy: Policy): void {
  const errors = validatePolicy(policy).filter((i) => i.severity === 'error');
  if (errors.length > 0) {
    throw new PolicyValidationError(errors.map((e) => `${e.field}: ${e.message}`));
  }
}
