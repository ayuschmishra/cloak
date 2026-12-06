import { useEffect, useId, useRef, useState, type JSX, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon.js';
import type { ListEntry } from '../core/blockEntries.js';

/**
 * The handful of controls the Cold Turkey layout is built from: the condensed
 * uppercase section heading, the pill switch with its On/Off word, the modal
 * dialog with a title and a Save / Close footer, the centred list box with
 * Select and Remove selected, and the green menu button (Import ▾).
 */

export function SectionTitle({
  children,
  extra,
}: {
  children: ReactNode;
  extra?: ReactNode;
}): JSX.Element {
  return (
    <div className="ct-section-head">
      <h2 className="ct-title">{children}</h2>
      {extra !== undefined && <div className="ct-section-extra">{extra}</div>}
    </div>
  );
}

/** A note in the middle of an empty section: ⓘ No active blocks right now. */
export function InfoLine({ children }: { children: ReactNode }): JSX.Element {
  return (
    <p className="ct-info">
      <Icon name="info" size={13} strokeWidth={2.2} />
      <span>{children}</span>
    </p>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  onText = 'On',
  offText = 'Off',
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** The accessible name; the visible word is On/Off. */
  label: string;
  disabled?: boolean;
  onText?: string;
  offText?: string;
}): JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className="ct-switch"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="ct-switch-track" aria-hidden="true">
        <span className="ct-switch-knob" />
      </span>
      <span className="ct-switch-text">{checked ? onText : offText}</span>
    </button>
  );
}

/** A setting: a sentence, and a switch under it — Cold Turkey's Settings rows. */
export function SettingSwitch({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
  yesNo = false,
  onText,
  offText,
}: {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  yesNo?: boolean;
  onText?: string;
  offText?: string;
}): JSX.Element {
  const id = useId();
  return (
    <div className="ct-setting">
      <span id={id} className="ct-setting-label">
        {label}
      </span>
      {hint !== undefined && <span className="ct-setting-hint">{hint}</span>}
      <Switch
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        label={typeof label === 'string' ? label : 'Setting'}
        {...(yesNo ? { onText: 'Yes', offText: 'No' } : {})}
        {...(onText === undefined ? {} : { onText })}
        {...(offText === undefined ? {} : { offText })}
      />
    </div>
  );
}

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}): JSX.Element {
  const id = useId();
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="ct-overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className={`ct-dialog${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
      >
        <h2 id={id} className="ct-title ct-dialog-title">
          {title}
        </h2>
        <div className="ct-dialog-body">{children}</div>
        {footer !== undefined && <div className="ct-dialog-foot">{footer}</div>}
      </div>
    </div>
  );
}

/** Tabs inside a dialog, underlined in green like the page tabs. */
export function DialogTabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: readonly { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}): JSX.Element {
  return (
    <div className="ct-dtabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          role="tab"
          aria-selected={value === t.value}
          className="ct-dtab"
          onClick={() => onChange(t.value)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export interface MenuItem {
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
}

/** A button that opens a small menu under it. */
export function MenuButton({
  label,
  items,
  icon,
  primary = false,
  disabled = false,
}: {
  label: string;
  items: readonly MenuItem[];
  icon?: IconName;
  primary?: boolean;
  disabled?: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent): void => {
      if (ref.current !== null && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
  return (
    <div className="ct-menu-wrap" ref={ref}>
      <button
        type="button"
        className={`btn${primary ? ' primary' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        {icon !== undefined && <Icon name={icon} size={13} />}
        {label}
        <Icon name="chevron-down" size={12} strokeWidth={2.4} />
      </button>
      {open && (
        <div className="ct-menu" role="menu">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The entry box, the centred list and the buttons under it.
 *
 * Click selects one entry, Ctrl-click adds to the selection, Delete removes the
 * selection, and double-click puts an entry back in the box for editing.
 */
export function EntryList({
  label,
  entries,
  placeholder,
  disabled,
  onAdd,
  onRemove,
  onExport,
  importItems = [],
  addKind,
  error,
  empty = 'Nothing here yet.',
}: {
  label: string;
  entries: readonly ListEntry[];
  placeholder: string;
  disabled: boolean;
  /** Returns an error to show, or null when the entry was taken. */
  onAdd: (text: string) => string | null;
  onRemove: (keys: ReadonlySet<string>) => void;
  onExport: () => void;
  importItems?: readonly MenuItem[];
  /** Extra control beside the box, e.g. a kind picker. */
  addKind?: ReactNode;
  error?: string | null;
  empty?: string;
}): JSX.Element {
  const [draft, setDraft] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [problem, setProblem] = useState<string | null>(null);
  const shown = problem ?? error ?? null;

  const add = (): void => {
    if (draft.trim() === '') return;
    const err = onAdd(draft);
    setProblem(err);
    if (err === null) setDraft('');
  };
  const removable = entries.filter((e) => selected.has(e.key) && e.removable);
  const remove = (): void => {
    if (removable.length === 0) return;
    onRemove(new Set(removable.map((e) => e.key)));
    setSelected(new Set());
  };

  return (
    <div className="ct-entries">
      {!disabled && (
        <div className="ct-entry-row">
          <input
            className="field"
            value={draft}
            placeholder={placeholder}
            aria-label={label}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setDraft(e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
          />
          {addKind}
          <button type="button" className="btn primary" onClick={add}>
            <Icon name="plus" size={13} strokeWidth={2.4} /> Add
          </button>
          {importItems.length > 0 && (
            <MenuButton label="Import" items={importItems} primary />
          )}
        </div>
      )}
      {shown !== null && (
        <p className="ct-error" role="alert">
          {shown}
        </p>
      )}
      <ul
        className="ct-listbox"
        role="listbox"
        aria-label={`${label} list`}
        aria-multiselectable="true"
        tabIndex={0}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'Delete' || e.key === 'Backspace') remove();
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            setSelected(new Set(entries.map((x) => x.key)));
          }
        }}
      >
        {entries.length === 0 && <li className="ct-listbox-empty">{empty}</li>}
        {entries.map((e) => (
          <li
            key={e.key}
            role="option"
            aria-selected={selected.has(e.key)}
            title={e.note}
            className={e.removable ? '' : 'fixed'}
            onClick={(ev) => {
              if (disabled) return;
              setSelected((s) => {
                const n = new Set(ev.ctrlKey || ev.metaKey ? s : []);
                if (n.has(e.key) && (ev.ctrlKey || ev.metaKey)) n.delete(e.key);
                else n.add(e.key);
                return n;
              });
            }}
            onDoubleClick={() => {
              if (disabled || !e.removable) return;
              setDraft(e.label.replace(/^(category|title): /, ''));
              onRemove(new Set([e.key]));
            }}
          >
            {e.label}
            {!e.removable && <Icon name="lock" size={11} />}
          </li>
        ))}
      </ul>
      <div className="ct-list-foot">
        <button
          type="button"
          className="btn"
          onClick={onExport}
          disabled={entries.length === 0}
        >
          <Icon name="upload" size={13} /> Export…
        </button>
        {!disabled && (
          <>
            <MenuButton
              label="Select"
              items={[
                {
                  label: 'Select all',
                  onSelect: () => setSelected(new Set(entries.map((x) => x.key))),
                },
                { label: 'Deselect all', onSelect: () => setSelected(new Set()) },
              ]}
            />
            <button
              type="button"
              className="btn ghost"
              disabled={removable.length === 0}
              onClick={remove}
            >
              Remove selected
            </button>
          </>
        )}
        <span className="ct-count">
          {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
        </span>
      </div>
    </div>
  );
}

/** Hidden file input, opened by `open()`. */
export function useTextFilePicker(onText: (text: string) => void): {
  input: JSX.Element;
  open: () => void;
} {
  const ref = useRef<HTMLInputElement>(null);
  return {
    open: () => ref.current?.click(),
    input: (
      <input
        ref={ref}
        type="file"
        accept=".txt,text/plain"
        hidden
        aria-label="Import from a file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file === undefined) return;
          void file.text().then(onText);
        }}
      />
    ),
  };
}
