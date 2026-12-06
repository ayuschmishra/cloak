import { useEffect, useState, type JSX } from 'react';
import type { StopCodeStatus } from '@cloak/shared';
import { Icon } from '../components/Icon.js';
import { humanDuration } from '../core/format.js';

/**
 * Ending a session with the stop code — the second door (blueprint §16, R1).
 *
 * Two things this screen must not do. It must not present itself as the *only*
 * way out, because a forgotten code would then read as a lockout; the 48-hour
 * reset is always offered underneath, in plain words. And it must not scold. A
 * stop code that has to be used apologetically is a stop code people route
 * around, and the point of having one is that leaving deliberately beats leaving
 * by uninstalling the application.
 */
export function StopSession({
  status,
  profileName,
  remainingMs,
  onSubmit,
  onCancel,
  onUseMasterReset,
}: {
  status: StopCodeStatus;
  profileName: string;
  remainingMs: number;
  /** Resolves with an error message, or null when the session ended. */
  onSubmit: (code: string) => Promise<string | null>;
  onCancel: () => void;
  onUseMasterReset: () => void;
}): JSX.Element {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [waitMs, setWaitMs] = useState(status.lockoutRemainingMs);

  // The wait is the core's, counted down here only so the number moves. When it
  // reaches zero the button re-enables and the core decides for itself whether
  // the attempt is accepted.
  useEffect(() => {
    if (waitMs <= 0) return undefined;
    const id = setInterval(() => setWaitMs((ms) => Math.max(0, ms - 1000)), 1000);
    return () => clearInterval(id);
  }, [waitMs]);

  const isPin = status.kind === 'pin';
  const submit = (): void => {
    if (busy || code === '') return;
    setBusy(true);
    void onSubmit(code).then((problem) => {
      setBusy(false);
      setError(problem);
      if (problem !== null) setCode('');
    });
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'color-mix(in srgb, var(--surface) 82%, transparent)',
        backdropFilter: 'blur(8px)',
        display: 'grid',
        placeItems: 'center',
        zIndex: 100,
        padding: 24,
      }}
      role="dialog"
      aria-modal="true"
      aria-label="End session with your stop code"
    >
      <div
        className="card"
        style={{ width: 'min(460px, 100%)', boxShadow: 'var(--shadow-lg)' }}
      >
        <header className="card-head">
          <span className="card-title">
            <Icon name="lock" size={16} />
            End this session
          </span>
        </header>

        <div className="card-body">
          <div className="col" style={{ gap: 14 }}>
            <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>
              Your <strong>{profileName}</strong> session has{' '}
              <strong>{humanDuration(remainingMs)}</strong> left. Entering your{' '}
              {isPin ? 'PIN' : 'passphrase'} restores your normal settings straight away
              and records the session as ended early.
            </p>

            <input
              className={`field${isPin ? ' mono' : ''}`}
              type="password"
              inputMode={isPin ? 'numeric' : 'text'}
              autoFocus
              value={code}
              disabled={waitMs > 0}
              onChange={(e) => {
                setCode(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submit();
              }}
              aria-label={isPin ? 'Stop PIN' : 'Stop passphrase'}
              autoComplete="off"
            />

            {error !== null && (
              <span
                className="row"
                style={{ gap: 7, color: 'var(--tone-danger)', fontSize: 12.5 }}
              >
                <Icon name="alert" size={13} /> {error}
              </span>
            )}

            <div className="row" style={{ gap: 9 }}>
              <button type="button" className="btn primary grow" onClick={onCancel}>
                <Icon name="check" size={14} /> Keep going
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || waitMs > 0 || code === ''}
                onClick={submit}
              >
                {waitMs > 0 ? `Wait ${String(Math.ceil(waitMs / 1000))}s` : 'End session'}
              </button>
            </div>

            <hr className="divider" style={{ margin: '2px -16px' }} />

            {/*
             * Design rule R1: never let this screen look like the only door.
             *
             * The honest version of this sentence got longer when the door
             * behind it changed. The emergency unlock could be described as
             * asking for something instead of a code, which sounded like an
             * alternative of the same size. The reset asks for two days, and
             * saying so here — rather than after the user clicks — is the
             * difference between an offer and a trap.
             */}
            <p className="dim" style={{ margin: 0, fontSize: 12, lineHeight: 1.5 }}>
              Forgotten it? You can still get out with the 48-hour reset — it needs no
              code, but it takes two days.{' '}
              <button
                type="button"
                className="btn sm ghost"
                style={{ padding: '2px 8px' }}
                onClick={onUseMasterReset}
              >
                48-hour reset
              </button>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
