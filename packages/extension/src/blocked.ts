/**
 * The page a refused navigation lands on.
 *
 * Reads its explanation from the query string rather than asking the service,
 * so it renders even when the service is unreachable — which is exactly when it
 * is most likely to be shown.
 *
 * Styled after the Site Guard blocked page in the Cloak app's black, green and
 * beige theme: the mascot floats and blinks in CSS, and its eyes follow the
 * pointer here.
 */
declare const chrome: {
  tabs: {
    getCurrent(): Promise<{ id?: number } | undefined>;
    remove(tabId: number): Promise<void>;
  };
};

const params = new URLSearchParams(window.location.search);

const REASONS: Record<string, string> = {
  'youtube-surface-blocked': 'That part of YouTube is switched off for this session.',
  'youtube-unapproved': 'That video is not on this session’s approved list.',
  'default-block': 'It isn’t on this session’s allowlist.',
  'explicit-deny': 'It’s on this session’s block list.',
  'category-deny': 'It falls under a category blocked for this session.',
  'url-rule-deny': 'It matches a rule blocked for this session.',
  'malformed-input': 'The address could not be understood, so it was treated as blocked.',
};

/** The host to name on the page, without `www.`; null when the target is unreadable. */
export function hostOf(target: string | null): string | null {
  if (target === null || target === '') return null;
  try {
    const host = new URL(target).hostname.toLowerCase().replace(/^www\./, '');
    return host === '' ? null : host;
  } catch {
    return null;
  }
}

const sub = document.getElementById('sub');
if (sub !== null) {
  const host = hostOf(params.get('target'));
  const reason = REASONS[params.get('reason') ?? ''];
  const lead =
    host === null
      ? ['This page is blocked during your focus session.']
      : [
          Object.assign(document.createElement('b'), { textContent: host }),
          ' is blocked during your focus session.',
        ];
  sub.replaceChildren(...lead, ...(reason === undefined ? [] : [' ', reason]));
}

const eyes = document.getElementById('eyes');
const mascot = document.getElementById('mascot');
if (
  eyes !== null &&
  mascot !== null &&
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches
) {
  window.addEventListener(
    'pointermove',
    (e: PointerEvent) => {
      const box = mascot.getBoundingClientRect();
      const dx = e.clientX - (box.left + box.width / 2);
      const dy = e.clientY - (box.top + box.height / 2);
      const dist = Math.hypot(dx, dy) || 1;
      const pull = Math.min(1, dist / 280);
      eyes.style.transform = `translate(${((dx / dist) * 7 * pull).toFixed(2)}px, ${((dy / dist) * 6 * pull).toFixed(2)}px)`;
    },
    { passive: true },
  );
}

document.getElementById('close')?.addEventListener('click', () => {
  void chrome.tabs.getCurrent().then((tab) => {
    if (tab?.id !== undefined) void chrome.tabs.remove(tab.id);
    else window.close();
  });
});
