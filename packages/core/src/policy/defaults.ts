import type {
  AppPolicy,
  BreakPolicy,
  LockdownLevel,
  Policy,
  Profile,
  WebsitePolicy,
  YouTubePolicy,
  YouTubeSurfaces,
} from '@cloak/shared';
import {
  BREAK_HARD_MAX_MS,
  DEFAULT_ACCRUAL_SPEC,
  DEFAULT_BREAK_POLICY,
  DEFAULT_LOCK,
} from '@cloak/shared';

/**
 * Seeded profiles and sensible defaults (blueprint §3).
 *
 * These exist so a first-time user can be in a working focus session in three
 * clicks. Every one of them is editable; none can be deleted, so the profile list
 * is never empty.
 */

const LOCKED_DOWN_SURFACES: YouTubeSurfaces = {
  shorts: false,
  homeFeed: false,
  recommendations: false,
  trending: false,
  comments: false,
  search: false,
  subscriptions: false,
  liveChat: false,
};

/*
 * `DEFAULT_EMERGENCY` used to sit here.
 *
 * Every seeded policy below carried one: a five-minute hold for Study, half an
 * hour plus a password for Deep Work, a minute for Light Focus. All of it went
 * with the emergency unlock in parity plan phase 8.4. A profile no longer says
 * anything about how you get out, because the way out is the same for every
 * profile and no profile can make it slower — see `types/policy.ts`.
 */

/**
 * Break rules per profile.
 *
 * Every profile allows breaks, including Deep Work. A profile that forbids them
 * would be saying "you may not step away from this machine for two hours", which
 * Cloak has no business saying — and since a break only ever moves the session's
 * end *later*, there is nothing to protect by refusing one. What varies is how
 * generous the arithmetic is, which is a matter of the profile's character
 * rather than its safety.
 *
 * None of the four shipped profiles below sets `relief` — every one of them
 * inherits `DEFAULT_BREAK_POLICY`'s `relief: 'none'` (parity plan phase 12).
 * That stays a deliberate, unchanged default: relief is opt-in, chosen per
 * policy by whoever is configuring the session, not something a built-in
 * profile decides on a user's behalf. See `shared/src/types/breaks.ts`.
 */
const DEEP_WORK_BREAKS: BreakPolicy = Object.freeze({
  ...DEFAULT_BREAK_POLICY,
  // Short and infrequent: the point of this profile is an unbroken stretch.
  maxBreakMs: 10 * 60_000,
  cooldownMs: 25 * 60_000,
  spec: { ...DEFAULT_ACCRUAL_SPEC, earnRatio: 0.1, totalBudgetMs: 20 * 60_000 },
});

const LIGHT_BREAKS: BreakPolicy = Object.freeze({
  ...DEFAULT_BREAK_POLICY,
  maxBreakMs: BREAK_HARD_MAX_MS,
  cooldownMs: 5 * 60_000,
  spec: { ...DEFAULT_ACCRUAL_SPEC, earnRatio: 0.25 },
});

function websites(
  allow: readonly string[],
  allowCategories: WebsitePolicy['allowCategories'] = [],
): WebsitePolicy {
  return {
    allow,
    deny: [],
    allowCategories,
    denyCategories: [],
    allowDependencies: true,
    allowLoopback: true,
    allowPrivateNetwork: true,
    defaultAction: 'block',
    urlRules: [],
  };
}

function apps(allow: readonly string[]): AppPolicy {
  return {
    allow,
    deny: [],
    defaultAction: 'block',
    terminateOnLaunch: true,
    allowedBrowsers: [],
    blockAction: 'force-close',
    windowTitles: [],
  };
}

function youtube(
  enabled: boolean,
  overrides: Partial<YouTubePolicy> = {},
): YouTubePolicy {
  return {
    enabled,
    allowedChannels: [],
    allowedVideos: [],
    allowedPlaylists: [],
    surfaces: LOCKED_DOWN_SURFACES,
    blockIfUnfiltered: true,
    ...overrides,
  };
}

/** Applications almost everyone needs regardless of what they are working on. */
/**
 * Deliberately no Firefox here (parity plan phase 11b).
 *
 * Every profile built from this list is Strict or Maximum — an allowlist
 * lockdown whose whole promise is that nothing unapproved reaches the user.
 * Firefox is Gecko-based; Cloak's website filter is a Chrome MV3 extension
 * that structurally cannot run in it, ever. Allowing it here would be
 * seeding every default profile with an open door around the one thing
 * Strict and Maximum exist to guarantee — the hosts-file denylist still
 * applies to it like any other process, but the allowlist half of the
 * promise would be silently absent for anyone who used it. `catalogue.ts`
 * still offers Firefox in the app editor for anyone building their own
 * profile with eyes open about that trade-off; it just is not seeded into
 * the profiles that specifically promise an allowlist.
 */
const BASELINE_APPS: readonly string[] = [
  'chrome.exe',
  'msedge.exe',
  'notepad.exe',
  'calc.exe',
  'explorer.exe',
  'snippingtool.exe',
];

export const STUDY_POLICY: Policy = {
  lockdown: 'strict',
  websites: websites(
    ['onlinedegree.iitm.ac.in', 'nptel.ac.in', 'wolframalpha.com', 'desmos.com'],
    ['documentation', 'academic', 'reference', 'cloud-storage'],
  ),
  apps: apps([
    ...BASELINE_APPS,
    'obsidian.exe',
    'acrobat.exe',
    'winword.exe',
    'onenote.exe',
  ]),
  youtube: youtube(true, {
    allowedChannels: ['@3blue1brown', '@mitocw', '@veritasium', '@statquest'],
    surfaces: { ...LOCKED_DOWN_SURFACES, search: true },
  }),
  breaks: DEFAULT_BREAK_POLICY,
  lock: DEFAULT_LOCK,
};

export const DEEP_WORK_POLICY: Policy = {
  lockdown: 'maximum',
  websites: websites([], ['documentation']),
  apps: apps([...BASELINE_APPS, 'code.exe', 'winword.exe']),
  youtube: youtube(true, { blockIfUnfiltered: true }),
  breaks: DEEP_WORK_BREAKS,
  lock: DEFAULT_LOCK,
};

export const CODING_POLICY: Policy = {
  lockdown: 'strict',
  websites: websites(
    ['github.com', 'stackoverflow.com', 'localhost'],
    ['documentation', 'developer-tools', 'ai-assistants'],
  ),
  apps: apps([
    ...BASELINE_APPS,
    'code.exe',
    'windowsterminal.exe',
    'cmd.exe',
    'powershell.exe',
    'pwsh.exe',
    'git-bash.exe',
    'docker desktop.exe',
    'pycharm64.exe',
    'idea64.exe',
  ]),
  youtube: youtube(false),
  breaks: DEFAULT_BREAK_POLICY,
  lock: DEFAULT_LOCK,
};

export const CUSTOM_POLICY: Policy = {
  lockdown: 'light',
  websites: {
    allow: [],
    deny: [],
    allowCategories: [],
    denyCategories: ['social-media', 'video', 'gaming', 'shopping'],
    allowDependencies: true,
    allowLoopback: true,
    allowPrivateNetwork: true,
    // Light lockdown is a denylist, so unmatched traffic is allowed through.
    defaultAction: 'allow',
    urlRules: [],
  },
  apps: {
    allow: [],
    deny: ['discord.exe', 'steam.exe', 'epicgameslauncher.exe', 'spotify.exe'],
    defaultAction: 'allow',
    terminateOnLaunch: false,
    allowedBrowsers: [],
    blockAction: 'force-close',
    windowTitles: [],
  },
  youtube: youtube(false),
  breaks: LIGHT_BREAKS,
  lock: DEFAULT_LOCK,
};

export interface ProfileSeed {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly accent: string;
  readonly description: string;
  readonly policy: Policy;
}

/**
 * A preset as it is first offered: nothing blocked wholesale.
 *
 * Blocking the entire internet (`*.*`) or every app is a choice the user makes
 * in the block's lists, never one a preset makes for them. The preset keeps its
 * exceptions, so adding `*.*` or ticking "Block every app" turns it into the
 * allowlist it describes.
 */
function openByDefault(policy: Policy): Policy {
  return {
    ...policy,
    websites: { ...policy.websites, defaultAction: 'allow' },
    apps: { ...policy.apps, defaultAction: 'allow' },
  };
}

export const BUILT_IN_PROFILES: readonly ProfileSeed[] = Object.freeze([
  {
    id: 'builtin-study',
    name: 'Study',
    icon: 'graduation-cap',
    accent: 'green',
    description:
      'Coursework, papers and approved lectures. Add *.* to close everything else.',
    policy: openByDefault(STUDY_POLICY),
  },
  {
    id: 'builtin-deep-work',
    name: 'Deep Work',
    icon: 'brain',
    accent: 'violet',
    description:
      'Maximum lockdown, minimal breaks. Add *.* for work that needs no internet.',
    policy: openByDefault(DEEP_WORK_POLICY),
  },
  {
    id: 'builtin-coding',
    name: 'Coding',
    icon: 'terminal',
    accent: 'blue',
    description: 'Repos, docs, package registries and your editor. No feeds.',
    policy: openByDefault(CODING_POLICY),
  },
  {
    id: 'builtin-custom',
    name: 'Light Focus',
    icon: 'sliders-horizontal',
    accent: 'amber',
    description:
      'A gentle denylist. Blocks the obvious distractions, leaves the rest alone.',
    policy: CUSTOM_POLICY,
  },
]);

/** Materialises the seeds into `Profile` records at first run. */
export function seedProfiles(nowWallClock: number): readonly Profile[] {
  return BUILT_IN_PROFILES.map((seed) => ({
    ...seed,
    createdAtWallClock: nowWallClock,
    updatedAtWallClock: nowWallClock,
    builtIn: true,
  }));
}

/** Preset session durations offered on the Focus screen (blueprint §2). */
export const DURATION_PRESETS_MINUTES: readonly number[] = Object.freeze([
  25, 45, 60, 120, 180,
]);

export const DEFAULT_LOCKDOWN: LockdownLevel = 'strict';

/**
 * The break rules for a policy, tolerating one that predates them.
 *
 * `Policy.breaks` is not optional, and for any policy built in this process it is
 * always there. A snapshot read from disk is the exception: it was frozen and
 * hashed before the field existed, so at runtime the property genuinely can be
 * missing however firmly the type says otherwise. Reading through a widened shape
 * is how that is said out loud — an `as BreakPolicy | undefined` would be a
 * redundant assertion to the compiler and get deleted by the next `--fix`.
 *
 * Filling in the defaults beats crashing the recovery path over a missing field.
 */
export function breakPolicyOf(policy: Policy): BreakPolicy {
  const { breaks } = policy as { breaks?: BreakPolicy };
  return breaks ?? DEFAULT_BREAK_POLICY;
}
