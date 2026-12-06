/**
 * Supporting-domain resolution (blueprint §6).
 *
 * A strict allowlist that only permits `github.com` produces an unstyled, broken
 * GitHub, because the page pulls scripts, images and auth from other hosts. That
 * failure teaches the user that Cloak is broken rather than that they are focused,
 * so it has to be handled.
 *
 * The trade-off is explicit: turning `allowDependencies` on widens the allowlist
 * by exactly the hosts listed here, and the UI shows the user which ones were added.
 * It is never a wildcard.
 */

/**
 * Asset-only CDNs that essentially every site needs and that serve no browsable
 * content of their own. Added once when `allowDependencies` is on.
 *
 * Note the omissions: no `*.amazonaws.com`, no `*.cloudfront.net`, no
 * `*.akamaihd.net`. Those front arbitrary origins, so allowing them would punch a
 * hole straight through the allowlist.
 */
export const UNIVERSAL_DEPENDENCIES: readonly string[] = Object.freeze([
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'ajax.googleapis.com',
]);

/**
 * Per-site supporting hosts. Keys are matched against the *rule* the user wrote
 * and against its base domain, so allowing `docs.google.com` also picks up the
 * `google.com` entry.
 */
export const SITE_DEPENDENCIES: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    'github.com': [
      'githubassets.com',
      'githubusercontent.com',
      'github.githubassets.com',
      'avatars.githubusercontent.com',
      'raw.githubusercontent.com',
      'objects.githubusercontent.com',
      'ghcr.io',
      'api.github.com',
    ],
    'gitlab.com': ['gitlab-static.net', 'gitlab.io'],
    'google.com': [
      'gstatic.com',
      'googleapis.com',
      'googleusercontent.com',
      'ggpht.com',
      'accounts.google.com',
      'apis.google.com',
    ],
    'stackoverflow.com': ['sstatic.net', 'stackexchange.com', 'gravatar.com'],
    'stackexchange.com': ['sstatic.net', 'gravatar.com'],
    'wikipedia.org': ['wikimedia.org', 'upload.wikimedia.org', 'wikidata.org'],
    'youtube.com': [
      'ytimg.com',
      'googlevideo.com',
      'ggpht.com',
      'youtube-nocookie.com',
      'yt3.ggpht.com',
      'gstatic.com',
    ],
    'notion.so': ['notion-static.com', 'notion.site', 'notion.com'],
    'arxiv.org': ['static.arxiv.org', 'export.arxiv.org'],
    'kaggle.com': ['kaggleusercontent.com', 'storage.googleapis.com', 'gstatic.com'],
    'huggingface.co': ['hf.co', 'cdn-lfs.huggingface.co', 'cdn-lfs-us-1.hf.co'],
    'claude.ai': ['anthropic.com', 'claudeusercontent.com'],
    'chatgpt.com': [
      'openai.com',
      'oaistatic.com',
      'oaiusercontent.com',
      'cdn.oaistatic.com',
    ],
    'openai.com': ['oaistatic.com', 'oaiusercontent.com'],
    'overleaf.com': ['overleaf.io'],
    'npmjs.com': ['npmjs.org', 'registry.npmjs.org'],
    'pypi.org': ['pythonhosted.org', 'files.pythonhosted.org'],
    'crates.io': ['static.crates.io', 'docs.rs'],
    'linkedin.com': ['licdn.com'],
    'reddit.com': ['redd.it', 'redditstatic.com', 'redditmedia.com'],
    'coursera.org': [
      'coursera-course-photos.s3.amazonaws.com',
      'd3njjcbhbojbot.cloudfront.net',
    ],
    'onlinedegree.iitm.ac.in': ['iitm.ac.in', 'seek.onlinedegree.iitm.ac.in'],
    'nptel.ac.in': ['iitm.ac.in'],
  });

/** Case-insensitive lookup of the dependency table for one rule. */
export function dependenciesFor(rule: string, base: string): readonly string[] {
  const direct = SITE_DEPENDENCIES[rule.toLowerCase()];
  if (direct) return direct;
  return SITE_DEPENDENCIES[base.toLowerCase()] ?? [];
}
