import type { Decision } from '../types/decision.js';
import { allow, block } from '../types/decision.js';
import type { AppPolicy } from '../types/policy.js';
import { basename, isProtectedProcess } from './protected-processes.js';
import type { HardeningUnprotect } from './protected-processes.js';

/**
 * Application control (blueprint §8).
 *
 * Rules may be written as a bare executable name (`discord.exe`) or an absolute
 * path (`C:\Program Files\Foo\foo.exe`). Windows paths are case-insensitive, so
 * everything is compared lowercased, and both separators are accepted because
 * users paste paths from all sorts of places.
 */

interface CompiledAppRule {
  readonly kind: 'name' | 'path';
  readonly value: string;
  readonly source: string;
}

function compileRule(source: string): CompiledAppRule | null {
  const raw = source.trim().replace(/["']/g, '');
  if (raw === '') return null;

  const looksLikePath = /[\\/]/.test(raw) || /^[a-z]:/i.test(raw);
  return {
    kind: looksLikePath ? 'path' : 'name',
    value: raw.toLowerCase().replace(/\//g, '\\'),
    source: raw,
  };
}

function ruleMatches(rule: CompiledAppRule, executable: string): boolean {
  const exe = executable.trim().replace(/["']/g, '').toLowerCase().replace(/\//g, '\\');
  if (rule.kind === 'name') {
    return basename(exe) === rule.value;
  }
  // A directory rule covers everything beneath it.
  if (rule.value.endsWith('\\')) return exe.startsWith(rule.value);
  return exe === rule.value || exe.startsWith(`${rule.value}\\`);
}

export class CompiledAppPolicy {
  readonly #allow: readonly CompiledAppRule[];
  readonly #deny: readonly CompiledAppRule[];
  readonly #policy: AppPolicy;
  readonly invalidRules: readonly string[];

  private constructor(
    policy: AppPolicy,
    allowRules: CompiledAppRule[],
    denyRules: CompiledAppRule[],
    invalid: string[],
  ) {
    this.#policy = policy;
    this.#allow = Object.freeze(allowRules);
    this.#deny = Object.freeze(denyRules);
    this.invalidRules = Object.freeze(invalid);
  }

  static compile(policy: AppPolicy): CompiledAppPolicy {
    const invalid: string[] = [];
    const compile = (sources: readonly string[]): CompiledAppRule[] => {
      const out: CompiledAppRule[] = [];
      for (const s of sources) {
        const r = compileRule(s);
        if (r === null) invalid.push(s);
        else out.push(r);
      }
      return out;
    };
    return new CompiledAppPolicy(
      policy,
      compile(policy.allow),
      compile(policy.deny),
      invalid,
    );
  }

  /**
   * May this executable run?
   *
   * The protected-process check comes first and cannot be overridden — see
   * `protected-processes.ts` for why. `unprotect` narrows that floor for
   * exactly four names while a phase 9 hard block is on; omit it everywhere
   * else.
   */
  decide(executable: string, unprotect?: HardeningUnprotect): Decision {
    if (executable.trim() === '') return block('malformed-input', executable);

    if (isProtectedProcess(executable, unprotect)) {
      return allow('protected-process', basename(executable));
    }

    for (const rule of this.#deny) {
      if (ruleMatches(rule, executable)) return block('explicit-deny', rule.source);
    }
    for (const rule of this.#allow) {
      if (ruleMatches(rule, executable)) return allow('explicit-allow', rule.source);
    }

    return this.#policy.defaultAction === 'allow'
      ? allow('default-allow', null)
      : block('default-block', null);
  }

  /**
   * Should a running process be closed?
   *
   * Distinct from `decide` because a policy can block an application without
   * Cloak force-closing it — Light lockdown warns rather than terminates.
   */
  shouldTerminate(executable: string, unprotect?: HardeningUnprotect): boolean {
    if (!this.#policy.terminateOnLaunch) return false;
    if (isProtectedProcess(executable, unprotect)) return false;
    return this.decide(executable, unprotect).verdict === 'block';
  }
}
