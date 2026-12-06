import type { JSX } from 'react';
import { Icon, type IconName } from './Icon.js';
import type { ExtensionStatus, Hint } from '../core/hints.js';
import logoUrl from '../assets/logo-small.png';

export type ScreenId = 'dashboard' | 'blocks' | 'stats' | 'settings';

const NAV: readonly { id: ScreenId; label: string; icon: IconName }[] = [
  { id: 'dashboard', label: 'Dashboard', icon: 'gauge' },
  { id: 'blocks', label: 'Blocks', icon: 'shield' },
  { id: 'stats', label: 'Statistics', icon: 'pie' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

const HINT_LABEL: Partial<Record<Hint['id'], string>> = {
  deadSchedules: 'Schedule won’t start',
  lightSchedules: 'Schedules at Light',
};

/**
 * Cold Turkey's sidebar: the wordmark, four tabs, and one button pinned to the
 * bottom. Cold Turkey uses that spot for "Activate pro"; Cloak has nothing to
 * sell, so it holds the browser extension's status — Cold Turkey's red
 * "fix extensions" button when something is wrong.
 *
 * Every tab stays open during a session. What a running session freezes is
 * refused by the service, and each screen shows its controls as read-only.
 */
export function Sidebar({
  current,
  onNavigate,
  locked,
  extension,
  onExtension,
  hints = [],
  onHint,
}: {
  /** Shown as small buttons above the extension button, as Cold Turkey does. */
  hints?: readonly Hint[];
  onHint?: (hint: Hint) => void;
  current: ScreenId;
  onNavigate: (id: ScreenId) => void;
  locked: boolean;
  extension: ExtensionStatus;
  onExtension: () => void;
}): JSX.Element {
  return (
    <nav className="sidebar" aria-label="Main">
      <div className="brand">
        <img className="brand-mark" src={logoUrl} alt="" width={26} height={26} />
        <span className="brand-words">
          <span className="brand-small">{locked ? 'Session locked' : 'Focus'}</span>
          <span className="brand-name">CLOAK</span>
        </span>
      </div>

      <div className="nav-group">
        {NAV.map((item) => (
          <button
            key={item.id}
            type="button"
            className="nav-item"
            aria-current={current === item.id ? 'page' : undefined}
            aria-label={item.label}
            title={item.label}
            onClick={() => onNavigate(item.id)}
          >
            <Icon name={item.icon} size={14} strokeWidth={2.1} className="nav-icon" />
            {item.label}
          </button>
        ))}
      </div>

      <div className="sidebar-foot">
        {hints
          .filter((h) => h.id !== 'extension')
          .map((h) => (
            <button
              key={h.id}
              type="button"
              className={`hint-btn tone-${h.tone}`}
              title={h.title}
              onClick={() => onHint?.(h)}
            >
              {HINT_LABEL[h.id] ?? h.title}
            </button>
          ))}
        {extension !== null && (
          <button
            type="button"
            className={`ext-btn${extension === 'connected' ? '' : ' bad'}`}
            title={
              extension === 'connected'
                ? 'The Cloak browser extension is answering'
                : 'Cloak has not heard from its browser extension recently. That is normal while your browser is closed.'
            }
            onClick={onExtension}
          >
            {extension === 'connected'
              ? 'Extension connected'
              : extension === 'gap'
                ? 'Filtering is off'
                : 'Fix extension'}
          </button>
        )}
      </div>
    </nav>
  );
}
