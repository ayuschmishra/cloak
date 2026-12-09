import { useState, type JSX } from 'react';
import type { Policy, Profile, WebsiteCategory, YouTubeSurfaces } from '@cloak/shared';
import {
  APP_CATALOGUE,
  BROWSER_CATALOGUE,
  WEBSITE_CATEGORIES,
  capabilitiesFor,
  isUsableTitlePattern,
} from '@cloak/shared';
import { Dialog, DialogTabs, EntryList, Switch, useTextFilePicker } from './ct.js';
import { TagList } from './editors.js';
import { Icon } from './Icon.js';
import {
  addCategories,
  addWebsiteEntry,
  appEntries,
  exportLines,
  removeAppEntries,
  removeWebsiteEntries,
  websiteEntries,
  type ListSide,
} from '../core/blockEntries.js';
import {
  ADULT_SITES_PATTERN,
  ENTIRE_INTERNET_PATTERN,
  mergeDomains,
  parseDomainList,
  searchRule,
  shadowedExceptions,
} from '../core/website-rules.js';
import { mergeApps, parseAppList } from '../core/app-list.js';
import { downloadText } from '../core/csv.js';

export type EditorTab = 'websites' | 'exceptions' | 'apps' | 'app-exceptions' | 'youtube';

const TABS: readonly { value: EditorTab; label: string }[] = [
  { value: 'websites', label: 'Websites' },
  { value: 'exceptions', label: 'Website Exceptions' },
  { value: 'apps', label: 'Apps' },
  { value: 'app-exceptions', label: 'App Exceptions' },
  { value: 'youtube', label: 'YouTube' },
];

const MICROSOFT_STORE_TITLE = '*Microsoft Store*';
const MICROSOFT_STORE_EXE = 'WinStore.App.exe';

/**
 * "What does 'Study' block?" — Cold Turkey's block editor.
 *
 * Changes are made to a copy and only reach the service on Save, exactly as in
 * Cold Turkey; Close without saving throws the copy away. During a session the
 * lists are shown but nothing can be changed.
 */
export function BlockEditor({
  profile,
  profiles,
  locked,
  initialTab = 'websites',
  onSave,
  onClose,
}: {
  profile: Profile;
  profiles: readonly Profile[];
  locked: boolean;
  initialTab?: EditorTab;
  onSave: (next: Profile) => void;
  onClose: () => void;
}): JSX.Element {
  const [tab, setTab] = useState<EditorTab>(initialTab);
  const [draft, setDraft] = useState<Profile>(profile);
  const dirty = draft !== profile;
  const patchPolicy = (fn: (p: Policy) => Policy): void =>
    setDraft((d) => ({ ...d, policy: fn(d.policy) }));

  return (
    <Dialog
      wide
      title={`What does '${profile.name}' block?`}
      onClose={onClose}
      footer={
        locked ? (
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        ) : (
          <>
            <button type="button" className="btn" onClick={onClose}>
              Close without saving
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={!dirty}
              onClick={() => {
                onSave(draft);
                onClose();
              }}
            >
              Save
            </button>
          </>
        )
      }
    >
      <DialogTabs label="Block lists" tabs={TABS} value={tab} onChange={setTab} />
      {locked && (
        <p className="ct-note">
          <Icon name="lock" size={12} /> A session is running, so this block can&rsquo;t
          be changed until it ends.
        </p>
      )}
      {(tab === 'websites' || tab === 'exceptions') && (
        <WebsitesTab
          key={tab}
          side={tab === 'websites' ? 'block' : 'allow'}
          policy={draft.policy}
          others={profiles.filter((p) => p.id !== profile.id)}
          locked={locked}
          onPatch={patchPolicy}
          blockName={profile.name}
        />
      )}
      {(tab === 'apps' || tab === 'app-exceptions') && (
        <AppsTab
          key={tab}
          side={tab === 'apps' ? 'block' : 'allow'}
          policy={draft.policy}
          locked={locked}
          onPatch={patchPolicy}
          blockName={profile.name}
        />
      )}
      {tab === 'youtube' && (
        <YouTubeTab policy={draft.policy} locked={locked} onPatch={patchPolicy} />
      )}
    </Dialog>
  );
}

// ── websites ───────────────────────────────────────────────────────────────

function WebsitesTab({
  side,
  policy,
  others,
  locked,
  onPatch,
  blockName,
}: {
  side: ListSide;
  policy: Policy;
  others: readonly Profile[];
  locked: boolean;
  onPatch: (fn: (p: Policy) => Policy) => void;
  blockName: string;
}): JSX.Element {
  const { websites, lockdown } = policy;
  const [note, setNote] = useState<string | null>(null);
  const [picking, setPicking] = useState<'categories' | 'search' | 'copy' | null>(null);
  const entries = websiteEntries(websites, lockdown, side);
  const patch = (next: Partial<Policy['websites']>): void =>
    onPatch((p) => ({ ...p, websites: { ...p.websites, ...next } }));

  const file = useTextFilePicker((text) => {
    const parsed = parseDomainList(text);
    const list = side === 'block' ? websites.deny : websites.allow;
    const { next, added } = mergeDomains(list, parsed.domains);
    if (added > 0) patch(side === 'block' ? { deny: next } : { allow: next });
    setNote(
      `Added ${String(added)} site${added === 1 ? '' : 's'} from the file.` +
        (parsed.skipped > 0 ? ` ${String(parsed.skipped)} skipped — not a website.` : ''),
    );
  });

  const importItems = [
    { label: 'Website categories…', onSelect: () => setPicking('categories') },
    { label: 'Websites from file…', onSelect: file.open },
    ...(side === 'block'
      ? [
          {
            label: 'The entire internet',
            onSelect: () => {
              const r = addWebsiteEntry(
                websites,
                lockdown,
                'block',
                ENTIRE_INTERNET_PATTERN,
              );
              if (r.ok) patch(r.patch);
            },
          },
          {
            label: 'All adult websites',
            onSelect: () => {
              const has = websites.urlRules.some(
                (x) => x.action === 'deny' && x.pattern === ADULT_SITES_PATTERN,
              );
              patch({
                urlRules: has
                  ? websites.urlRules
                  : [
                      ...websites.urlRules,
                      { pattern: ADULT_SITES_PATTERN, action: 'deny' },
                    ],
                denyCategories: [
                  ...new Set([...websites.denyCategories, 'adult' as const]),
                ],
              });
            },
          },
          { label: 'All searches containing…', onSelect: () => setPicking('search') },
        ]
      : []),
    ...(others.length > 0
      ? [{ label: 'Sites from another block…', onSelect: () => setPicking('copy') }]
      : []),
  ];

  const shadowed = side === 'allow' ? shadowedExceptions(websites, lockdown) : [];

  return (
    <div className="ct-tab-body">
      {file.input}
      <EntryList
        label={side === 'block' ? 'Blocked websites' : 'Website exceptions'}
        entries={entries}
        placeholder={
          side === 'block'
            ? 'Enter URL, then click add…'
            : 'Enter URL to allow, then click add…'
        }
        disabled={locked}
        importItems={importItems}
        onAdd={(text) => {
          const r = addWebsiteEntry(websites, lockdown, side, text);
          if (!r.ok) return r.error;
          patch(r.patch);
          setNote(null);
          return null;
        }}
        onRemove={(keys) => patch(removeWebsiteEntries(websites, lockdown, side, keys))}
        onExport={() =>
          downloadText(
            `${blockName}-${side === 'block' ? 'websites' : 'exceptions'}.txt`,
            exportLines(entries),
          )
        }
        empty={
          side === 'block'
            ? 'No websites blocked yet.'
            : 'No exceptions. Sites added here are never blocked by this block.'
        }
      />
      {note !== null && <p className="ct-note">{note}</p>}
      {picking === 'categories' && (
        <CategoryPicker
          selected={side === 'block' ? websites.denyCategories : websites.allowCategories}
          onDone={(cats) => {
            patch(
              addCategories(
                { ...websites, denyCategories: [], allowCategories: [] },
                side,
                cats,
              ),
            );
            setPicking(null);
          }}
          onCancel={() => setPicking(null)}
        />
      )}
      {picking === 'search' && (
        <PromptRow
          label="Block searches containing"
          placeholder="poker tips"
          onDone={(phrase) => {
            const rule = searchRule(phrase, 'deny');
            if (
              rule !== null &&
              !websites.urlRules.some((r) => r.pattern === rule.pattern)
            ) {
              patch({ urlRules: [...websites.urlRules, rule] });
            }
            setPicking(null);
          }}
          onCancel={() => setPicking(null)}
        />
      )}
      {picking === 'copy' && (
        <div className="ct-inline-pick">
          <span>Copy sites from:</span>
          {others.map((o) => (
            <button
              key={o.id}
              type="button"
              className="btn sm"
              onClick={() => {
                const s = o.policy.websites;
                const seen = new Set(
                  websites.urlRules.map((r) => r.pattern.toLowerCase()),
                );
                patch({
                  allow: mergeDomains(websites.allow, s.allow).next,
                  deny: mergeDomains(websites.deny, s.deny).next,
                  allowCategories: [
                    ...new Set([...websites.allowCategories, ...s.allowCategories]),
                  ],
                  denyCategories: [
                    ...new Set([...websites.denyCategories, ...s.denyCategories]),
                  ],
                  urlRules: [
                    ...websites.urlRules,
                    ...s.urlRules.filter((r) => !seen.has(r.pattern.toLowerCase())),
                  ],
                });
                setNote(`Copied ${o.name}'s sites. Nothing was removed.`);
                setPicking(null);
              }}
            >
              {o.name}
            </button>
          ))}
          <button type="button" className="btn sm ghost" onClick={() => setPicking(null)}>
            Cancel
          </button>
        </div>
      )}
      {shadowed.length > 0 && (
        <p className="ct-note warn">
          <Icon name="alert" size={12} /> {shadowed.map((r) => r.pattern).join(', ')}{' '}
          {shadowed.length === 1 ? 'can’t' : 'can’t'} open at Light, because its whole
          site is on the Websites tab. Block the site with a page rule instead, or use
          Strict.
        </p>
      )}
      {side === 'allow' && (
        <div className="ct-options">
          <label className="ct-check">
            <input
              type="checkbox"
              checked={websites.allowDependencies}
              disabled={locked}
              onChange={(e) => patch({ allowDependencies: e.target.checked })}
            />
            Also allow the sites an exception needs to load (fonts, scripts)
          </label>
          <label className="ct-check">
            <input
              type="checkbox"
              checked={websites.allowLoopback}
              disabled={locked}
              onChange={(e) => patch({ allowLoopback: e.target.checked })}
            />
            Allow localhost
          </label>
          <label className="ct-check">
            <input
              type="checkbox"
              checked={websites.allowPrivateNetwork}
              disabled={locked}
              onChange={(e) => patch({ allowPrivateNetwork: e.target.checked })}
            />
            Allow your local network (printer, router)
          </label>
        </div>
      )}
      <p className="ct-help">
        {side === 'block' ? (
          <>
            <code>reddit.com</code> blocks the site and every subdomain ·{' '}
            <code>reddit.com/r/funny</code> one page · <code>*casino*</code> any address
            with the word
            <br />
            Tip: to block the entire internet, add <code>*.*</code> yourself, then put the
            sites you still need in Website Exceptions.
          </>
        ) : (
          <>
            An exception is never blocked by this block, even if it matches the Websites
            tab. Pages and words need the Cloak browser extension.
          </>
        )}
      </p>
    </div>
  );
}

function CategoryPicker({
  selected,
  onDone,
  onCancel,
}: {
  selected: readonly WebsiteCategory[];
  onDone: (cats: readonly WebsiteCategory[]) => void;
  onCancel: () => void;
}): JSX.Element {
  const [picked, setPicked] = useState<ReadonlySet<WebsiteCategory>>(new Set(selected));
  return (
    <div className="ct-inline-pick col">
      <div className="ct-cat-grid">
        {WEBSITE_CATEGORIES.map((c) => (
          <label key={c} className="ct-check">
            <input
              type="checkbox"
              checked={picked.has(c)}
              onChange={(e) =>
                setPicked((s) => {
                  const n = new Set(s);
                  if (e.target.checked) n.add(c);
                  else n.delete(c);
                  return n;
                })
              }
            />
            {c.replace(/-/g, ' ')}
          </label>
        ))}
      </div>
      <div className="row" style={{ gap: 8 }}>
        <button
          type="button"
          className="btn primary sm"
          onClick={() => onDone([...picked])}
        >
          Use these categories
        </button>
        <button type="button" className="btn sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function PromptRow({
  label,
  placeholder,
  onDone,
  onCancel,
}: {
  label: string;
  placeholder: string;
  onDone: (text: string) => void;
  onCancel: () => void;
}): JSX.Element {
  const [text, setText] = useState('');
  return (
    <div className="ct-inline-pick">
      <span>{label}</span>
      <input
        className="field"
        value={text}
        aria-label={label}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && text.trim() !== '' && onDone(text)}
      />
      <button
        type="button"
        className="btn primary sm"
        disabled={text.trim() === ''}
        onClick={() => onDone(text)}
      >
        Add
      </button>
      <button type="button" className="btn sm ghost" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

// ── applications ───────────────────────────────────────────────────────────

type AppKind = 'program' | 'title';

function AppsTab({
  side,
  policy,
  locked,
  onPatch,
  blockName,
}: {
  side: ListSide;
  policy: Policy;
  locked: boolean;
  onPatch: (fn: (p: Policy) => Policy) => void;
  blockName: string;
}): JSX.Element {
  const { apps, lockdown } = policy;
  const caps = capabilitiesFor(lockdown);
  const [kind, setKind] = useState<AppKind>('program');
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const entries = appEntries(apps, side);
  const patch = (next: Partial<Policy['apps']>): void =>
    onPatch((p) => ({ ...p, apps: { ...p.apps, ...next } }));
  const list = side === 'block' ? apps.deny : apps.allow;
  const setList = (next: readonly string[]): void =>
    patch(side === 'block' ? { deny: next } : { allow: next });

  const file = useTextFilePicker((text) => {
    const { entries: parsed, skipped } = parseAppList(text);
    const { next, added } = mergeApps(list, parsed);
    if (added > 0) setList(next);
    setNote(
      `Added ${String(added)} app${added === 1 ? '' : 's'} from the file.` +
        (skipped > 0 ? ` ${String(skipped)} skipped — not an app.` : ''),
    );
  });

  const catalogue = [
    ...(side === 'allow' ? [{ group: 'Browsers', apps: BROWSER_CATALOGUE }] : []),
    ...APP_CATALOGUE,
  ];

  return (
    <div className="ct-tab-body">
      {file.input}
      <EntryList
        label={side === 'block' ? 'Blocked apps' : 'App exceptions'}
        entries={entries}
        placeholder={
          kind === 'title'
            ? 'Window title, e.g. *YouTube*'
            : 'discord.exe, a full path, or a folder ending in \\'
        }
        disabled={locked}
        addKind={
          side === 'block' ? (
            <select
              className="field ct-select"
              aria-label="What to add"
              value={kind}
              onChange={(e) => setKind(e.target.value as AppKind)}
            >
              <option value="program">Program or folder</option>
              <option value="title">Window title</option>
            </select>
          ) : undefined
        }
        importItems={[
          { label: 'Apps from a list…', onSelect: () => setPicking(true) },
          { label: 'Apps from file…', onSelect: file.open },
          ...(side === 'block'
            ? [
                {
                  label: 'The Microsoft Store',
                  onSelect: () =>
                    patch({
                      deny: mergeApps(apps.deny, [MICROSOFT_STORE_EXE]).next,
                      windowTitles: apps.windowTitles.includes(MICROSOFT_STORE_TITLE)
                        ? apps.windowTitles
                        : [...apps.windowTitles, MICROSOFT_STORE_TITLE],
                    }),
                },
              ]
            : []),
        ]}
        onAdd={(text) => {
          const t = text.trim();
          if (side === 'block' && kind === 'title') {
            if (!isUsableTitlePattern(t)) return 'That pattern would match every window.';
            if (!apps.windowTitles.some((w) => w.toLowerCase() === t.toLowerCase())) {
              patch({ windowTitles: [...apps.windowTitles, t] });
            }
            return null;
          }
          const { entries: parsed } = parseAppList(t);
          if (parsed.length === 0) return `“${t}” isn’t a program Cloak can recognise.`;
          setList(mergeApps(list, parsed).next);
          return null;
        }}
        onRemove={(keys) => patch(removeAppEntries(apps, side, keys))}
        onExport={() =>
          downloadText(
            `${blockName}-${side === 'block' ? 'apps' : 'app-exceptions'}.txt`,
            exportLines(entries),
          )
        }
        empty={side === 'block' ? 'No apps blocked yet.' : 'No app exceptions.'}
      />
      {note !== null && <p className="ct-note">{note}</p>}
      {picking && (
        <div className="ct-inline-pick col">
          {catalogue.map((g) => (
            <TagList
              key={g.group}
              label={g.group}
              items={list.filter((a) => g.apps.some((x) => x.exe === a.toLowerCase()))}
              placeholder=""
              disabled={locked}
              suggestions={g.apps.map((a) => ({ value: a.exe, label: a.name }))}
              onChange={(next) => {
                const others = list.filter(
                  (a) => !g.apps.some((x) => x.exe === a.toLowerCase()),
                );
                setList([...others, ...next]);
              }}
            />
          ))}
          <button
            type="button"
            className="btn sm"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setPicking(false)}
          >
            Done
          </button>
        </div>
      )}
      {side === 'block' ? (
        <div className="ct-options">
          {!caps.appTermination && (
            <p className="ct-note warn">
              <Icon name="alert" size={12} /> Light lockdown blocks websites only. Apps on
              this list are closed at Strict and Maximum.
            </p>
          )}
          <label className="ct-check">
            <input
              type="checkbox"
              checked={apps.defaultAction === 'block'}
              disabled={locked}
              onChange={(e) =>
                patch({ defaultAction: e.target.checked ? 'block' : 'allow' })
              }
            />
            Block every app that isn&rsquo;t on App Exceptions
          </label>
          <p className="ct-help">
            Off by default. Tick it only if you want every app closed except the ones in
            App Exceptions.
          </p>
          <label className="ct-check">
            <input
              type="checkbox"
              checked={apps.terminateOnLaunch}
              disabled={locked || !caps.appTermination}
              onChange={(e) => patch({ terminateOnLaunch: e.target.checked })}
            />
            Act on a blocked app while it is running
          </label>
          <label className="ct-field-row">
            Action to take when blocking apps
            <select
              className="field ct-select"
              aria-label="Action to take when blocking apps"
              value={apps.blockAction}
              disabled={locked || !caps.appTermination}
              onChange={(e) =>
                patch({ blockAction: e.target.value as Policy['apps']['blockAction'] })
              }
            >
              <option value="force-close">Force close</option>
              <option value="minimize">Minimise</option>
            </select>
          </label>
        </div>
      ) : (
        <p className="ct-help">
          Programs here are never closed by this block. Windows&rsquo; own programs,
          security software and Cloak itself are always protected.
        </p>
      )}
    </div>
  );
}

// ── YouTube ────────────────────────────────────────────────────────────────

const SURFACES: readonly { key: keyof YouTubeSurfaces; label: string }[] = [
  { key: 'shorts', label: 'Shorts' },
  { key: 'homeFeed', label: 'Home feed' },
  { key: 'recommendations', label: 'Recommendations' },
  { key: 'trending', label: 'Trending' },
  { key: 'search', label: 'Search' },
  { key: 'subscriptions', label: 'Subscriptions' },
  { key: 'comments', label: 'Comments' },
  { key: 'liveChat', label: 'Live chat' },
];

function YouTubeTab({
  policy,
  locked,
  onPatch,
}: {
  policy: Policy;
  locked: boolean;
  onPatch: (fn: (p: Policy) => Policy) => void;
}): JSX.Element {
  const { youtube } = policy;
  const patch = (next: Partial<Policy['youtube']>): void =>
    onPatch((p) => ({ ...p, youtube: { ...p.youtube, ...next } }));
  return (
    <div className="ct-tab-body">
      <div className="ct-setting">
        <span className="ct-setting-label">
          Allow only <strong>approved channels, playlists and videos</strong> on YouTube
        </span>
        <span className="ct-setting-hint">
          Off: YouTube is treated like any other website on the Websites tab.
        </span>
        <Switch
          label="Filter YouTube for this block"
          checked={youtube.enabled}
          disabled={locked}
          onChange={(enabled) => patch({ enabled })}
        />
      </div>
      {youtube.enabled && (
        <div className="ct-yt">
          <div className="col" style={{ gap: 14 }}>
            <TagList
              label="Channels"
              items={youtube.allowedChannels}
              disabled={locked}
              placeholder="@3blue1brown or a UC… id"
              tone="focus"
              normalise={(v) => v.trim()}
              onChange={(allowedChannels) => patch({ allowedChannels })}
            />
            <TagList
              label="Playlists"
              items={youtube.allowedPlaylists}
              disabled={locked}
              placeholder="PL… id"
              tone="focus"
              normalise={(v) => v.trim()}
              onChange={(allowedPlaylists) => patch({ allowedPlaylists })}
            />
            <TagList
              label="Individual videos"
              items={youtube.allowedVideos}
              disabled={locked}
              placeholder="11-character video id"
              tone="focus"
              normalise={(v) => v.trim()}
              onChange={(allowedVideos) => patch({ allowedVideos })}
            />
          </div>
          <div className="col" style={{ gap: 6 }}>
            <span className="ct-sub">Parts of YouTube that stay reachable</span>
            {SURFACES.map((s) => (
              <label key={s.key} className="ct-check">
                <input
                  type="checkbox"
                  checked={youtube.surfaces[s.key]}
                  disabled={locked}
                  onChange={(e) =>
                    patch({
                      surfaces: { ...youtube.surfaces, [s.key]: e.target.checked },
                    })
                  }
                />
                {s.label}
              </label>
            ))}
            <span className="ct-sub" style={{ marginTop: 8 }}>
              If the browser extension isn&rsquo;t running
            </span>
            <label className="ct-check">
              <input
                type="checkbox"
                checked={youtube.blockIfUnfiltered}
                disabled={locked}
                onChange={(e) => patch({ blockIfUnfiltered: e.target.checked })}
              />
              Block YouTube entirely
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
