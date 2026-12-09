import { useRef, useState, type JSX } from 'react';
import type {
  CoreState,
  FirstDayOfWeek,
  LockdownLevel,
  LockSpec,
  Policy,
  Profile,
  ScheduleRule,
} from '@cloak/shared';
import {
  BREAK_HARD_MAX_MS,
  LOCKDOWN_LEVELS,
  capabilitiesFor,
  validateStopCode,
} from '@cloak/shared';
import { Dialog, InfoLine, SectionTitle, Switch } from '../components/ct.js';
import { BlockEditor, type EditorTab } from '../components/BlockEditor.js';
import { ScheduleDialog } from '../components/WeekSchedule.js';
import { BreakEditor } from '../components/BreakEditor.js';
import { LockEditor } from '../components/LockEditor.js';
import { Slider, Toggle } from '../components/editors.js';
import { Icon } from '../components/Icon.js';
import type { CoreClient } from '../core/CoreClient.js';
import { humanDuration, minuteOfDayLabel } from '../core/format.js';
import { blocksEverything } from '../core/blockEntries.js';

type Open =
  | { readonly kind: 'edit'; readonly id: string; readonly tab?: EditorTab }
  | {
      readonly kind: 'schedule' | 'breaks' | 'lockdown' | 'lock' | 'start';
      readonly id: string;
    };

export function scheduleSummary(rules: readonly ScheduleRule[]): string {
  const active = rules.filter((r) => r.enabled);
  if (active.length === 0)
    return rules.length === 0 ? 'Blocked at all times' : 'Schedule paused';
  return `Scheduled · ${String(active.length)} slot${active.length === 1 ? '' : 's'}`;
}

export function breaksSummary(policy: Policy): string {
  if (!policy.breaks.enabled) return 'No breaks';
  switch (policy.breaks.spec.kind) {
    case 'pomodoro':
      return 'Pomodoro breaks';
    case 'allowance':
      return 'Allowance';
    case 'reward':
      return 'Reward breaks';
    case 'sessions':
      return 'Break sessions';
    default:
      return 'Earned breaks';
  }
}

export function lockSummary(lock: LockSpec): string {
  switch (lock.kind) {
    case 'timer':
      return 'Timer lock';
    case 'delay':
      return 'Delay lock';
    case 'timeRange':
      return 'Time-range lock';
    case 'schedule':
      return 'Schedule lock';
    default:
      return 'Stop-code lock';
  }
}

const LEVEL_NAME: Record<LockdownLevel, string> = {
  light: 'Light',
  strict: 'Strict',
  maximum: 'Maximum',
};

/**
 * Blocks — Cold Turkey's Website & App Blocks tab.
 *
 * One row per block. The switch starts it (Cloak asks how long first) or,
 * while it runs, asks for the stop code. The four links under the name open
 * its schedule, breaks, strictness and lock; clicking the name opens the lists.
 */
export function Blocks({
  core,
  state,
  profiles,
  schedules,
  firstDayOfWeek,
  quickStartMinutes,
  onSaveProfile,
  onCreate,
  onDuplicate,
  onDelete,
  onExport,
  onImport,
  onStart,
  onStopRequest,
  onSaveSchedule,
  onDeleteSchedule,
  startingId = null,
}: {
  core?: CoreClient;
  state: CoreState;
  profiles: readonly Profile[];
  schedules: readonly ScheduleRule[];
  firstDayOfWeek: FirstDayOfWeek;
  /** From the tray: open the start dialog with this length filled in. */
  quickStartMinutes: number | null;
  onSaveProfile: (profile: Profile) => void;
  /** Resolves with the new block's id. */
  onCreate: () => string | null;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onExport: (id: string) => void;
  onImport: (text: string) => void;
  /** `passcode` is set as the stop code first; null keeps the current one. */
  onStart: (profileId: string, minutes: number, passcode: string | null) => void;
  onStopRequest: () => void;
  onSaveSchedule: (rule: ScheduleRule) => void;
  onDeleteSchedule: (id: string) => void;
  /** A block whose start is in flight: its switch shows on straight away. */
  startingId?: string | null;
}): JSX.Element {
  const locked = state.sessionState === 'locked';
  // Any state that has a snapshot is a block on its way in or running; showing
  // only `locked` left the switch off while enforcement was already applying.
  const runningId =
    state.snapshot !== null && state.sessionState !== 'idle'
      ? state.snapshot.profileId
      : startingId;
  const [open, setOpen] = useState<Open | null>(() =>
    quickStartMinutes !== null && profiles[0] !== undefined && !locked
      ? { kind: 'start', id: profiles[0].id }
      : null,
  );
  const [renaming, setRenaming] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = open === null ? undefined : profiles.find((p) => p.id === open.id);

  return (
    <div className="ct-page">
      <SectionTitle
        extra={
          !locked && (
            <>
              <button
                type="button"
                className="btn primary icon new-block"
                aria-label="New block"
                title="New block"
                onClick={() => {
                  const id = onCreate();
                  if (id !== null) setOpen({ kind: 'edit', id });
                }}
              >
                <Icon name="plus" size={14} strokeWidth={2.6} />
              </button>
              <button
                type="button"
                className="btn icon"
                aria-label="Import a block"
                title="Import a block from a file"
                onClick={() => fileInput.current?.click()}
              >
                <Icon name="download" size={14} />
              </button>
            </>
          )
        }
      >
        Website &amp; App Blocks
      </SectionTitle>
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label="Import a block file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file !== undefined) void file.text().then(onImport);
        }}
      />

      {profiles.length === 0 && <InfoLine>No blocks yet.</InfoLine>}

      <div className="ct-blocks">
        {profiles.map((p) => {
          const running = p.id === runningId;
          const rules = schedules.filter((s) => s.profileId === p.id);
          return (
            <div className={`ct-block${running ? ' running' : ''}`} key={p.id}>
              <div className="ct-block-top">
                {renaming === p.id ? (
                  <RenameField
                    name={p.name}
                    onDone={(name) => {
                      setRenaming(null);
                      if (name !== '' && name !== p.name) onSaveProfile({ ...p, name });
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="ct-block-name"
                    onClick={() => setOpen({ kind: 'edit', id: p.id })}
                    title="Edit what this block blocks"
                  >
                    {p.name}
                  </button>
                )}
                <span className="ct-block-tools">
                  {!locked && (
                    <button
                      type="button"
                      aria-label={`Rename ${p.name}`}
                      title="Rename"
                      onClick={() => setRenaming(p.id)}
                    >
                      <Icon name="edit" size={13} />
                    </button>
                  )}
                  {!locked && (
                    <button
                      type="button"
                      aria-label={`Duplicate ${p.name}`}
                      title="Duplicate"
                      onClick={() => onDuplicate(p.id)}
                    >
                      <Icon name="copy" size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Export ${p.name}`}
                    title="Export to a file"
                    onClick={() => onExport(p.id)}
                  >
                    <Icon name="upload" size={13} />
                  </button>
                  {!locked && !p.builtIn && (
                    <button
                      type="button"
                      aria-label={`Delete ${p.name}`}
                      title="Delete"
                      onClick={() => onDelete(p.id)}
                    >
                      <Icon name="trash" size={13} />
                    </button>
                  )}
                </span>
                <span className="grow" />
                <Switch
                  label={`${p.name} block`}
                  checked={running}
                  disabled={locked ? !running : running}
                  onChange={() =>
                    running ? onStopRequest() : setOpen({ kind: 'start', id: p.id })
                  }
                />
              </div>
              <div className="ct-block-links">
                <button
                  type="button"
                  onClick={() => setOpen({ kind: 'schedule', id: p.id })}
                >
                  {scheduleSummary(rules)}
                </button>
                <button
                  type="button"
                  onClick={() => setOpen({ kind: 'breaks', id: p.id })}
                >
                  {breaksSummary(p.policy)}
                </button>
                <button
                  type="button"
                  onClick={() => setOpen({ kind: 'lockdown', id: p.id })}
                >
                  {LEVEL_NAME[p.policy.lockdown]} lockdown
                </button>
                <button
                  type="button"
                  className="ct-lock-link"
                  onClick={() => setOpen({ kind: 'lock', id: p.id })}
                >
                  {running ? 'Locked' : lockSummary(p.policy.lock)}
                  <Icon
                    name={running ? 'lock' : 'lock-open'}
                    size={12}
                    strokeWidth={2.2}
                  />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {!locked && (
        <button
          type="button"
          className="btn primary ct-new new-block"
          onClick={() => {
            const id = onCreate();
            if (id !== null) setOpen({ kind: 'edit', id });
          }}
        >
          <Icon name="plus" size={13} strokeWidth={2.6} /> New block…
        </button>
      )}

      {current !== undefined && open?.kind === 'edit' && (
        <BlockEditor
          profile={current}
          profiles={profiles}
          locked={locked}
          {...(open.tab === undefined ? {} : { initialTab: open.tab })}
          onSave={onSaveProfile}
          onClose={() => setOpen(null)}
        />
      )}
      {current !== undefined && open?.kind === 'schedule' && (
        <ScheduleDialog
          profile={current}
          profiles={profiles}
          schedules={schedules}
          nowWallClock={state.nowWallClock}
          locked={locked}
          firstDayOfWeek={firstDayOfWeek}
          core={core}
          onSave={onSaveSchedule}
          onDelete={onDeleteSchedule}
          onClose={() => setOpen(null)}
        />
      )}
      {current !== undefined && open?.kind === 'breaks' && (
        <PolicyDialog
          title={`Breaks for '${current.name}'`}
          profile={current}
          locked={locked}
          onSave={onSaveProfile}
          onClose={() => setOpen(null)}
          render={(policy, patch) => (
            <BreaksForm policy={policy} locked={locked} onPatch={patch} />
          )}
        />
      )}
      {current !== undefined && open?.kind === 'lockdown' && (
        <PolicyDialog
          title={`How strict is '${current.name}'?`}
          profile={current}
          locked={locked}
          onSave={onSaveProfile}
          onClose={() => setOpen(null)}
          render={(policy, patch) => (
            <LockdownForm policy={policy} locked={locked} onPatch={patch} />
          )}
        />
      )}
      {current !== undefined && open?.kind === 'lock' && (
        <PolicyDialog
          title={`Lock '${current.name}'`}
          profile={current}
          locked={locked}
          onSave={onSaveProfile}
          onClose={() => setOpen(null)}
          render={(policy, patch) => (
            <div className="col" style={{ gap: 12 }}>
              <LockEditor
                lock={policy.lock}
                locked={locked}
                onChange={(lock) => patch((pol) => ({ ...pol, lock }))}
              />
            </div>
          )}
        />
      )}
      {current !== undefined && open?.kind === 'start' && (
        <StartDialog
          profile={current}
          stopCodeConfigured={state.stopCode.configured}
          initialMinutes={quickStartMinutes ?? 60}
          onStart={(minutes, passcode) => {
            setOpen(null);
            onStart(current.id, minutes, passcode);
          }}
          onClose={() => setOpen(null)}
          nowWallClock={state.nowWallClock}
        />
      )}
    </div>
  );
}

function RenameField({
  name,
  onDone,
}: {
  name: string;
  onDone: (name: string) => void;
}): JSX.Element {
  const [text, setText] = useState(name);
  return (
    <input
      className="field ct-rename"
      value={text}
      aria-label="Block name"
      autoFocus
      onChange={(e) => setText(e.target.value)}
      onBlur={() => onDone(text.trim())}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onDone(text.trim());
        if (e.key === 'Escape') onDone(name);
      }}
    />
  );
}

/** A small dialog that edits a copy of one block's policy and saves it on Save. */
function PolicyDialog({
  title,
  profile,
  locked,
  onSave,
  onClose,
  render,
}: {
  title: string;
  profile: Profile;
  locked: boolean;
  onSave: (profile: Profile) => void;
  onClose: () => void;
  render: (policy: Policy, patch: (fn: (p: Policy) => Policy) => void) => JSX.Element;
}): JSX.Element {
  const [policy, setPolicy] = useState(profile.policy);
  const dirty = policy !== profile.policy;
  return (
    <Dialog
      title={title}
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
                onSave({ ...profile, policy });
                onClose();
              }}
            >
              Save
            </button>
          </>
        )
      }
    >
      {locked && (
        <p className="ct-note">
          <Icon name="lock" size={12} /> Can&rsquo;t be changed while a session is
          running.
        </p>
      )}
      {render(policy, (fn) => setPolicy((p) => fn(p)))}
    </Dialog>
  );
}

function BreaksForm({
  policy,
  locked,
  onPatch,
}: {
  policy: Policy;
  locked: boolean;
  onPatch: (fn: (p: Policy) => Policy) => void;
}): JSX.Element {
  const patchBreaks = (next: Partial<Policy['breaks']>): void =>
    onPatch((p) => ({ ...p, breaks: { ...p.breaks, ...next } }));
  return (
    <div className="col" style={{ gap: 12 }}>
      <Toggle
        label="Allow breaks in this block"
        checked={policy.breaks.enabled}
        disabled={locked}
        onChange={(enabled) => patchBreaks({ enabled })}
        hint="A break pauses the countdown, so the block ends later. Whether it also unblocks anything is chosen below."
      />
      {policy.breaks.enabled && (
        <>
          <Slider
            label="Longest single break"
            value={policy.breaks.maxBreakMs / 60_000}
            min={1}
            max={BREAK_HARD_MAX_MS / 60_000}
            suffix="min"
            disabled={locked}
            onChange={(m) => patchBreaks({ maxBreakMs: m * 60_000 })}
          />
          <BreakEditor
            breaks={policy.breaks}
            locked={locked}
            onChange={(breaks) => onPatch((pol) => ({ ...pol, breaks }))}
          />
          <Slider
            label="Work between breaks"
            value={policy.breaks.cooldownMs / 60_000}
            min={0}
            max={60}
            suffix="min"
            disabled={locked}
            onChange={(m) => patchBreaks({ cooldownMs: m * 60_000 })}
          />
        </>
      )}
    </div>
  );
}

const LEVEL_TEXT: Record<LockdownLevel, string> = {
  light: 'Blocks the websites you list. Apps are left alone.',
  strict:
    'Blocks the websites you list, closes blocked apps, and blocks Task Manager, the clock and account settings, and the installer.',
  maximum: 'Everything in Strict, plus blocking VPNs and proxies.',
};

function LockdownForm({
  policy,
  locked,
  onPatch,
}: {
  policy: Policy;
  locked: boolean;
  onPatch: (fn: (p: Policy) => Policy) => void;
}): JSX.Element {
  const caps = capabilitiesFor(policy.lockdown);
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="ct-levels" role="radiogroup" aria-label="Lockdown level">
        {LOCKDOWN_LEVELS.map((l) => (
          <label key={l} className={`ct-level${policy.lockdown === l ? ' on' : ''}`}>
            <input
              type="radio"
              name="lockdown"
              value={l}
              checked={policy.lockdown === l}
              disabled={locked}
              onChange={() => onPatch((p) => ({ ...p, lockdown: l }))}
            />
            <span className="ct-level-name">{LEVEL_NAME[l]}</span>
            <span className="ct-level-text">{LEVEL_TEXT[l]}</span>
          </label>
        ))}
      </div>
      <ul className="ct-guards">
        <Guard
          on={caps.websiteAllowlist && blocksEverything(policy.websites)}
          label="Every website not excepted is blocked (add *.* to turn on)"
        />
        <Guard on={caps.appTermination} label="Blocked apps are closed" />
        <Guard on={caps.firewallRules} label="Per-app firewall rules" />
        <Guard on={caps.dnsLock} label="DNS pinned, DNS-over-HTTPS blocked" />
        <Guard on={caps.vpnResistance} label="VPNs and proxies blocked" />
        <Guard on={caps.frozenPolicy} label="Rules frozen for the session" />
      </ul>
    </div>
  );
}

function Guard({ on, label }: { on: boolean; label: string }): JSX.Element {
  return (
    <li className={on ? 'on' : ''}>
      <Icon name={on ? 'check' : 'x'} size={13} strokeWidth={2.4} /> {label}
    </li>
  );
}

const PRESETS = [25, 45, 60, 120, 180];

function StartDialog({
  profile,
  stopCodeConfigured,
  initialMinutes,
  nowWallClock,
  onStart,
  onClose,
}: {
  profile: Profile;
  stopCodeConfigured: boolean;
  initialMinutes: number;
  nowWallClock: number;
  onStart: (minutes: number, passcode: string | null) => void;
  onClose: () => void;
}): JSX.Element {
  const [passcode, setPasscode] = useState('');
  const typed = passcode.trim() === '' ? null : passcode;
  const passcodeProblem =
    typed === null
      ? null
      : validateStopCode(typed, /^\d+$/.test(typed) ? 'pin' : 'passphrase');
  const [mode, setMode] = useState<'for' | 'until'>('for');
  const [minutes, setMinutes] = useState(initialMinutes);
  const [untilMinute, setUntilMinute] = useState(() => {
    const d = new Date(nowWallClock + 2 * 3600_000);
    return d.getHours() * 60 - (d.getMinutes() % 15) + d.getMinutes();
  });
  const now = new Date(nowWallClock);
  const nowMinute = now.getHours() * 60 + now.getMinutes();
  const untilLength = (untilMinute - nowMinute + 1440) % 1440 || 1440;
  const length = mode === 'for' ? minutes : untilLength;
  const valid = Number.isFinite(length) && length >= 1 && length <= 1440;

  return (
    <Dialog
      title={`Start '${profile.name}'`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!valid || passcodeProblem !== null}
            onClick={() => onStart(length, typed)}
          >
            <Icon name="lock" size={13} /> Start and lock
          </button>
        </>
      }
    >
      <div className="col" style={{ gap: 14 }}>
        <div className="ct-radio-row" role="radiogroup" aria-label="How long">
          <label className="ct-check">
            <input
              type="radio"
              checked={mode === 'for'}
              onChange={() => setMode('for')}
            />
            For a set time
          </label>
          <label className="ct-check">
            <input
              type="radio"
              checked={mode === 'until'}
              onChange={() => setMode('until')}
            />
            Until a time
          </label>
        </div>
        {mode === 'for' ? (
          <div className="row wrap" style={{ gap: 8 }}>
            {PRESETS.map((m) => (
              <button
                key={m}
                type="button"
                className={`btn${minutes === m ? ' primary' : ''}`}
                onClick={() => setMinutes(m)}
              >
                {m < 60
                  ? `${String(m)} min`
                  : `${String(m / 60)} hour${m > 60 ? 's' : ''}`}
              </button>
            ))}
            <label className="row" style={{ gap: 6 }}>
              <input
                className="field"
                style={{ width: 80 }}
                type="number"
                min={1}
                max={1440}
                value={minutes}
                aria-label="Custom duration in minutes"
                onChange={(e) => setMinutes(Number(e.target.value))}
              />
              <span className="dim">minutes</span>
            </label>
          </div>
        ) : (
          <label className="row" style={{ gap: 8 }}>
            <span className="dim">Lock until</span>
            <input
              className="field"
              style={{ width: 120 }}
              type="time"
              aria-label="Lock until"
              value={minuteOfDayLabel(untilMinute)}
              onChange={(e) => {
                const [h, m] = e.target.value.split(':').map(Number);
                setUntilMinute((h ?? 0) * 60 + (m ?? 0));
              }}
            />
            <span className="dim">({humanDuration(untilLength * 60_000)})</span>
          </label>
        )}
        <label className="col" style={{ gap: 6 }}>
          Passcode to stop early (optional)
          <input
            className="field"
            type="password"
            autoComplete="new-password"
            aria-label="Passcode to stop early"
            placeholder={
              stopCodeConfigured
                ? 'Leave empty to keep your current passcode'
                : '4+ digit PIN or 8+ character phrase'
            }
            value={passcode}
            onChange={(e) => setPasscode(e.target.value)}
          />
          {passcodeProblem !== null && (
            <span className="ct-note warn">{passcodeProblem}</span>
          )}
        </label>
        <p className="ct-help">
          Once started, <strong>{profile.name}</strong> can&rsquo;t be edited, shortened
          or switched off — closing Cloak or restarting won&rsquo;t end it.{' '}
          {typed !== null || stopCodeConfigured
            ? 'Your passcode ends it early.'
            : 'Without a passcode, only the 48-hour reset can end it early.'}{' '}
          The 48-hour reset always works, even if you forget your passcode.
        </p>
      </div>
    </Dialog>
  );
}
