import { useRef, useState, type JSX, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon.js';

/**
 * The small controls every rules editor is built from.
 *
 * All four editors — websites, applications, YouTube, and the profile itself —
 * are lists of strings and rows of switches. Keeping those two shapes in one
 * place means "read-only while a session runs" is written once rather than four
 * times, which matters: a single editor that forgot to check `disabled` would be
 * a control the interface offers and the core refuses.
 */

/**
 * An editable list of strings, shown as chips.
 *
 * Duplicates are folded on the way in and comparison is case-insensitive,
 * because `GitHub.com` and `github.com` are the same rule and a list containing
 * both is a list someone will later read as two.
 */
export function TagList({
  items,
  onChange,
  placeholder,
  disabled = false,
  label,
  tone = 'neutral',
  suggestions = [],
  normalise = (v: string): string => v.trim().toLowerCase(),
  render,
}: {
  items: readonly string[];
  onChange: (next: readonly string[]) => void;
  placeholder: string;
  disabled?: boolean;
  label: string;
  tone?: 'neutral' | 'focus' | 'attention';
  /** Quick-adds. Ones already in the list are shown pressed rather than hidden. */
  suggestions?: readonly { value: string; label: string }[];
  normalise?: (raw: string) => string;
  /** How a stored value is shown, when it is not what the person would call it. */
  render?: (value: string) => string;
}): JSX.Element {
  const [draft, setDraft] = useState('');

  const add = (raw: string): void => {
    const value = normalise(raw);
    if (value === '') return;
    if (items.some((i) => i.toLowerCase() === value.toLowerCase())) {
      setDraft('');
      return;
    }
    onChange([...items, value]);
    setDraft('');
  };

  const remove = (value: string): void => {
    onChange(items.filter((i) => i !== value));
  };

  return (
    <div className="col" style={{ gap: 8 }}>
      <span className="row dim" style={{ gap: 6, fontSize: 11.5, fontWeight: 600 }}>
        {label.toUpperCase()}
        <span style={{ marginLeft: 'auto', fontWeight: 500 }}>{items.length}</span>
      </span>

      <div className="row wrap" style={{ gap: 6 }}>
        {items.length === 0 && (
          <span className="dim" style={{ fontSize: 12 }}>
            Nothing yet
          </span>
        )}
        {items.map((item) => (
          <span key={item} className={`chip${tone === 'neutral' ? '' : ` tone-${tone}`}`}>
            {render?.(item) ?? item}
            {!disabled && (
              <button
                type="button"
                className="chip-x"
                aria-label={`Remove ${item}`}
                onClick={() => remove(item)}
              >
                <Icon name="x" size={11} strokeWidth={2.6} />
              </button>
            )}
          </span>
        ))}
      </div>

      {!disabled && (
        <div className="row" style={{ gap: 7 }}>
          <input
            className="field"
            value={draft}
            placeholder={placeholder}
            aria-label={label}
            autoComplete="off"
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add(draft);
              }
            }}
          />
          <button
            type="button"
            className="btn"
            disabled={draft.trim() === ''}
            onClick={() => add(draft)}
          >
            <Icon name="plus" size={13} /> Add
          </button>
        </div>
      )}

      {suggestions.length > 0 && !disabled && (
        <div className="row wrap" style={{ gap: 5 }}>
          {suggestions.map((s) => {
            const present = items.some((i) => i.toLowerCase() === s.value.toLowerCase());
            return (
              <button
                key={s.value}
                type="button"
                className={`btn sm${present ? ' primary' : ''}`}
                aria-pressed={present}
                onClick={() => (present ? remove(s.value) : add(s.value))}
              >
                {present && <Icon name="check" size={11} strokeWidth={2.6} />}
                {s.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** A button that reads a plain-text file the user picks and hands over its text. */
export function ImportTextButton({
  label,
  onText,
  onError,
  disabled = false,
}: {
  label: string;
  onText: (text: string) => void;
  onError: (message: string) => void;
  disabled?: boolean;
}): JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className="btn sm"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Icon name="plus" size={12} /> {label}
      </button>
      <input
        ref={input}
        type="file"
        accept=".txt,text/plain"
        hidden
        aria-label={label}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file === undefined) return;
          void file
            .text()
            .then(onText)
            .catch(() => onError('Could not read that file.'));
        }}
      />
    </>
  );
}

/** A labelled switch with a sentence of explanation under it. */
export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled = false,
  icon,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  hint?: ReactNode;
  disabled?: boolean;
  icon?: IconName;
}): JSX.Element {
  return (
    // Cold Turkey's settings row: the sentence, a line of explanation, and a
    // switch under it with its On/Off word. Still a real checkbox underneath,
    // so the label, keyboard and screen-reader behaviour are the browser's own.
    <label className={`ct-toggle${disabled ? ' disabled' : ''}`}>
      <span className="ct-toggle-label">
        {icon !== undefined && <Icon name={icon} size={13} />}
        {label}
      </span>
      {hint !== undefined && <span className="ct-toggle-hint">{hint}</span>}
      <span className="ct-toggle-control">
        <input
          type="checkbox"
          className="ct-check-switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span aria-hidden="true">{checked ? 'On' : 'Off'}</span>
      </span>
    </label>
  );
}

/**
 * Which profile the rules screens are editing.
 *
 * Websites, Applications and YouTube each edit one section of one profile, so
 * every one of them needs to say which — otherwise the obvious mistake is
 * carefully building an allowlist on the wrong set of rules.
 */
export function ProfileBar({
  profiles,
  selectedId,
  onSelect,
  locked,
}: {
  profiles: readonly { id: string; name: string }[];
  selectedId: string;
  onSelect: (id: string) => void;
  locked: boolean;
}): JSX.Element {
  return (
    <div className="row wrap" style={{ gap: 7, alignItems: 'center' }}>
      <span className="dim" style={{ fontSize: 12 }}>
        Editing
      </span>
      {profiles.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`btn sm${p.id === selectedId ? ' primary' : ''}`}
          aria-pressed={p.id === selectedId}
          onClick={() => onSelect(p.id)}
        >
          {p.name}
        </button>
      ))}
      {locked && (
        <span className="chip tone-attention" style={{ marginLeft: 'auto' }}>
          <Icon name="lock" size={11} /> View only during a session
        </span>
      )}
    </div>
  );
}

/** A whole-number range control with its value read out beside the label. */
export function Slider({
  label,
  value,
  min,
  max,
  suffix,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  disabled: boolean;
  onChange: (value: number) => void;
}): JSX.Element {
  return (
    <div className="col" style={{ gap: 5 }}>
      <div className="row" style={{ gap: 8 }}>
        <span className="dim grow" style={{ fontSize: 12 }}>
          {label}
        </span>
        <span className="mono" style={{ fontSize: 13, fontWeight: 600 }}>
          {value} {suffix}
        </span>
      </div>
      <input
        className="break-slider"
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        disabled={disabled}
        aria-label={label}
        style={{ ['--earned' as string]: '100%' }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}
