/**
 * The page a refused navigation lands on.
 *
 * Reads its explanation from the query string rather than asking the service,
 * so it renders even when the service is unreachable — which is exactly when it
 * is most likely to be shown.
 */
const params = new URLSearchParams(window.location.search);

const REASONS: Record<string, string> = {
  'youtube-surface-blocked': 'That part of YouTube is switched off for this session.',
  'youtube-unapproved': 'That video is not on this session’s approved list.',
  'default-block': 'That page is not on this session’s allowlist.',
  'explicit-deny': 'This site is on this session’s block list.',
  'category-deny': 'This site falls under a category blocked for this session.',
  'url-rule-deny': 'This page matches a rule blocked for this session.',
  'malformed-input':
    'That address could not be understood, so it was treated as blocked.',
};

const why = document.getElementById('why');
const target = document.getElementById('target');
if (why !== null) {
  why.textContent =
    REASONS[params.get('reason') ?? ''] ??
    'This page is outside the rules you set when the session started.';
}
if (target !== null) target.textContent = params.get('target') ?? '';
