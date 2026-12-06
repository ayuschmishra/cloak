import type { WebsiteCategory } from '../types/policy.js';

/**
 * Seed domains for each category.
 *
 * These are convenience bundles, not a security boundary: a category is expanded
 * into ordinary allow/deny rules when the policy is compiled, and the user can
 * always see and edit the result. Deliberately conservative — a category that
 * silently allows too much is worse than one the user has to top up by hand.
 *
 * `adult` and `gambling` intentionally ship empty: those need a maintained
 * blocklist (StevenBlack's hosts, or similar) which Cloak imports at install
 * time rather than hardcoding here. Because Cloak is allowlist-first, they are
 * already blocked by default at Strict and above.
 */
export const CATEGORY_DOMAINS: Readonly<Record<WebsiteCategory, readonly string[]>> =
  Object.freeze({
    documentation: [
      'developer.mozilla.org',
      'docs.python.org',
      'readthedocs.io',
      'readthedocs.org',
      'docs.rs',
      'devdocs.io',
      'w3schools.com',
      'docs.oracle.com',
      'learn.microsoft.com',
      'docs.microsoft.com',
      'pkg.go.dev',
      'nodejs.org',
      'typescriptlang.org',
      'react.dev',
      'developer.android.com',
      'docs.djangoproject.com',
      'flask.palletsprojects.com',
      'numpy.org',
      'pandas.pydata.org',
      'scikit-learn.org',
      'pytorch.org',
      'tensorflow.org',
      'matplotlib.org',
      'scipy.org',
    ],
    'developer-tools': [
      'github.com',
      'gitlab.com',
      'bitbucket.org',
      'stackoverflow.com',
      'stackexchange.com',
      'npmjs.com',
      'pypi.org',
      'crates.io',
      'maven.org',
      'hub.docker.com',
      'huggingface.co',
      'kaggle.com',
      'colab.research.google.com',
      'replit.com',
      'codepen.io',
      'regex101.com',
      'jsonformatter.org',
      'postman.com',
    ],
    academic: [
      'arxiv.org',
      'scholar.google.com',
      'jstor.org',
      'sciencedirect.com',
      'springer.com',
      'link.springer.com',
      'ieee.org',
      'ieeexplore.ieee.org',
      'nature.com',
      'pubmed.ncbi.nlm.nih.gov',
      'ncbi.nlm.nih.gov',
      'researchgate.net',
      'semanticscholar.org',
      'acm.org',
      'dl.acm.org',
      'biorxiv.org',
      'ssrn.com',
      'overleaf.com',
      'zotero.org',
      'mendeley.com',
      'nptel.ac.in',
      'onlinedegree.iitm.ac.in',
      'ocw.mit.edu',
      'coursera.org',
      'edx.org',
    ],
    reference: [
      'wikipedia.org',
      'wiktionary.org',
      'wolframalpha.com',
      'britannica.com',
      'merriam-webster.com',
      'dictionary.com',
      'thesaurus.com',
      'archive.org',
    ],
    email: [
      'mail.google.com',
      'gmail.com',
      'outlook.com',
      'outlook.office.com',
      'outlook.live.com',
      'mail.proton.me',
      'proton.me',
      'zoho.com',
      'fastmail.com',
    ],
    'cloud-storage': [
      'drive.google.com',
      'docs.google.com',
      'sheets.google.com',
      'slides.google.com',
      'dropbox.com',
      'onedrive.live.com',
      'sharepoint.com',
      'notion.so',
      'obsidian.md',
      'box.com',
    ],
    'ai-assistants': [
      'claude.ai',
      'chatgpt.com',
      'chat.openai.com',
      'gemini.google.com',
      'perplexity.ai',
      'copilot.microsoft.com',
      'poe.com',
      'mistral.ai',
    ],
    news: [
      'news.google.com',
      'bbc.com',
      'bbc.co.uk',
      'reuters.com',
      'apnews.com',
      'theguardian.com',
      'nytimes.com',
      'thehindu.com',
      'indianexpress.com',
      'ndtv.com',
      'hackernews.com',
      'news.ycombinator.com',
    ],
    'social-media': [
      'facebook.com',
      'instagram.com',
      'twitter.com',
      'x.com',
      'reddit.com',
      'tiktok.com',
      'snapchat.com',
      'linkedin.com',
      'discord.com',
      'threads.net',
      'threads.com',
      'tumblr.com',
      'pinterest.com',
      'quora.com',
      'mastodon.social',
      'bsky.app',
      'telegram.org',
      'web.whatsapp.com',
    ],
    video: [
      'youtube.com',
      'youtu.be',
      'netflix.com',
      'primevideo.com',
      'hotstar.com',
      'jiocinema.com',
      'twitch.tv',
      'vimeo.com',
      'dailymotion.com',
      'hulu.com',
      'disneyplus.com',
      'crunchyroll.com',
    ],
    shopping: [
      'amazon.com',
      'amazon.in',
      'flipkart.com',
      'myntra.com',
      'ebay.com',
      'aliexpress.com',
      'etsy.com',
      'meesho.com',
      'ajio.com',
      'nykaa.com',
    ],
    gaming: [
      'steampowered.com',
      'steamcommunity.com',
      'epicgames.com',
      'roblox.com',
      'itch.io',
      'chess.com',
      'lichess.org',
      'miniclip.com',
      'poki.com',
      'battle.net',
    ],
    dating: [
      'tinder.com',
      'bumble.com',
      'hinge.co',
      'okcupid.com',
      'match.com',
      'pof.com',
      'badoo.com',
      'grindr.com',
      'happn.com',
      'zoosk.com',
      'eharmony.com',
      'meetic.com',
      'shaadi.com',
      'bharatmatrimony.com',
      'jeevansathi.com',
      'trulymadly.com',
    ],
    // The search engines themselves. Google, Bing and Yahoo are pinned to their
    // search host (`www.`/`search.`) rather than the bare domain, so blocking
    // "search engines" does not also take out Gmail, Drive or Maps.
    'search-engines': [
      'www.google.com',
      'www.bing.com',
      'duckduckgo.com',
      'search.yahoo.com',
      'search.brave.com',
      'yandex.com',
      'baidu.com',
      'ecosia.org',
      'startpage.com',
      'qwant.com',
      'ask.com',
    ],
    // Web proxies and anonymisers — the sites whose whole purpose is to reach a
    // blocked page around the block. VPN *apps* are handled by the firewall, not here.
    proxies: [
      'hidemyass.com',
      'proxysite.com',
      'croxyproxy.com',
      'kproxy.com',
      'hide.me',
      'hidester.com',
      'whoer.net',
      '4everproxy.com',
      'vpnbook.com',
      'proxfree.com',
      'filterbypass.me',
      'zend2.com',
    ],
    // Populated at install time from an imported blocklist, not hardcoded.
    gambling: [],
    adult: [],
  });

/** Expands a set of categories into a flat, de-duplicated domain list. */
export function expandCategories(
  categories: readonly WebsiteCategory[],
): readonly string[] {
  const out = new Set<string>();
  for (const c of categories) {
    for (const d of CATEGORY_DOMAINS[c] ?? []) out.add(d);
  }
  return [...out];
}

/** Which category a domain came from, for explaining a decision in the UI. */
export function categoryOf(domain: string): WebsiteCategory | null {
  const needle = domain.toLowerCase();
  for (const [cat, domains] of Object.entries(CATEGORY_DOMAINS)) {
    if (domains.includes(needle)) return cat as WebsiteCategory;
  }
  return null;
}
