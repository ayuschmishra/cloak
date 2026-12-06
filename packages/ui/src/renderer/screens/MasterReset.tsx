import { useEffect, useState, type JSX } from 'react';
import type { ResetStatus } from '@cloak/shared';
import { Icon } from '../components/Icon.js';
import { clockDuration, humanDuration } from '../core/format.js';

/**
 * The 48-hour master reset (design rules R1 and R9).
 *
 * This replaced the emergency unlock, and the difference is visible in the first
 * ten lines: that screen was a state machine with six stages, a reason box, a
 * confirmation phrase, a held button and sometimes a password. This one has
 * three states, no inputs, and nothing the user can get wrong.
 *
 * That is the whole design. The emergency unlock asked the user to prove they
 * meant it, which meant a user in a genuine emergency had to perform
 * deliberateness while their situation got worse — and every one of those steps
 * was a thing that could fail, be forgotten, or be locked out. The reset asks
 * for nothing and cannot be failed. What it asks for instead is time, and time
 * is the one cost a person cannot be unable to pay.
 *
 * Nothing here enforces anything or decides anything (design rule R8). The
 * countdown is credited by the service and arrives in pushed state; this screen
 * renders whatever it is handed and calls four RPCs.
 */
export function MasterReset({
  status,
  profileName,
  remainingSessionMs,
  onStart,
  onCancel,
  onComplete,
  onClose,
}: {
  status: ResetStatus;
  /** Null when no session is running — the reset does not need one. */
  profileName: string | null;
  remainingSessionMs: number | null;
  onStart: () => void;
  onCancel: () => void;
  onComplete: () => void;
  onClose: () => void;
}): JSX.Element {
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [busy, setBusy] = useState(false);

  // A countdown that stops moving is indistinguishable from a broken one, so the
  // screen says when it last heard from the service rather than leaving the user
  // to guess. It never counts down on its own — see the note in `Running`.
  const [staleFor, setStaleFor] = useState(0);
  useEffect(() => {
    setStaleFor(0);
    if (status.kind !== 'running') return undefined;
    const id = setInterval(() => setStaleFor((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [status]);

  const act = (fn: () => void): void => {
    setBusy(true);
    fn();
    // Cleared by the next pushed state arriving as a new `status`; the timeout is
    // only so a failed RPC does not leave the buttons dead forever.
    setTimeout(() => setBusy(false), 2_000);
  };

  useEffect(() => {
    setBusy(false);
  }, [status]);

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
      aria-label="Master reset"
    >
      <div
        className="card"
        style={{ width: 'min(520px, 100%)', boxShadow: 'var(--shadow-lg)' }}
      >
        <header
          className="card-head"
          style={{ background: 'var(--tone-attention-soft)', borderColor: 'transparent' }}
        >
          <span className="card-title" style={{ color: 'var(--tone-attention)' }}>
            <Icon name="clock" size={16} />
            48-hour reset
          </span>
        </header>

        <div className="card-body">
          {status.kind === 'not-started' && (
            <NotStarted
              profileName={profileName}
              remainingSessionMs={remainingSessionMs}
              busy={busy}
              onStart={() => act(onStart)}
              onClose={onClose}
            />
          )}

          {status.kind === 'running' && (
            <Running
              status={status}
              staleFor={staleFor}
              busy={busy}
              confirming={confirmingCancel}
              onAskCancel={() => setConfirmingCancel(true)}
              onKeepWaiting={() => setConfirmingCancel(false)}
              onCancel={() => {
                setConfirmingCancel(false);
                act(onCancel);
              }}
              onClose={onClose}
            />
          )}

          {status.kind === 'complete' && (
            <Complete busy={busy} onComplete={() => act(onComplete)} onClose={onClose} />
          )}
        </div>
      </div>
    </div>
  );
}

function NotStarted({
  profileName,
  remainingSessionMs,
  busy,
  onStart,
  onClose,
}: {
  profileName: string | null;
  remainingSessionMs: number | null;
  busy: boolean;
  onStart: () => void;
  onClose: () => void;
}): JSX.Element {
  return (
    <div className="col" style={{ gap: 14 }}>
      <h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 650 }}>
        Forgotten your stop code?
      </h2>
      <div className="step-body">
        {profileName !== null && remainingSessionMs !== null && (
          <p className="muted" style={{ marginTop: 0, fontSize: 13, lineHeight: 1.55 }}>
            Your <strong>{profileName}</strong> session has{' '}
            <strong>{humanDuration(remainingSessionMs)}</strong> left. If you know your
            stop code, closing this and using it is much faster.
          </p>
        )}
        <p className="muted" style={{ fontSize: 13, lineHeight: 1.55 }}>
          The reset is the way out that needs nothing from you — no code, no password, no
          reason to type. It takes <strong>48 hours</strong>, and then Cloak ends the
          session, removes every restriction and clears your stop code so you can set a
          new one.
        </p>
        <p className="muted" style={{ fontSize: 13, lineHeight: 1.55 }}>
          You can start it now and cancel any time. Nothing changes until the 48 hours are
          up.
        </p>
        {/*
         * Said plainly, because it is the part people will otherwise discover by
         * trying it. Shutting the machine down does not stop the clock, but only
         * 24 of the 48 hours can be credited while Cloak is not running — the
         * rest has to pass with the app on.
         */}
        <p className="dim" style={{ fontSize: 12, lineHeight: 1.5 }}>
          Time keeps counting while your computer is off, up to 24 hours in total. Beyond
          that, Cloak needs to be running for the clock to move.
        </p>
      </div>
      <div className="row" style={{ gap: 9 }}>
        <button type="button" className="btn primary grow" onClick={onClose}>
          {profileName === null ? 'Close' : 'Return to focus session'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onStart}>
          Start the 48-hour reset
        </button>
      </div>
    </div>
  );
}

function Running({
  status,
  staleFor,
  busy,
  confirming,
  onAskCancel,
  onKeepWaiting,
  onCancel,
  onClose,
}: {
  status: Extract<ResetStatus, { kind: 'running' }>;
  staleFor: number;
  busy: boolean;
  confirming: boolean;
  onAskCancel: () => void;
  onKeepWaiting: () => void;
  onCancel: () => void;
  onClose: () => void;
}): JSX.Element {
  const { remainingMs, durationMs, fraction, offlineRemainingMs, offlineCreditedMs } =
    status.progress;

  return (
    <div className="col" style={{ gap: 15 }}>
      <h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 650 }}>Reset in progress</h2>

      <div className="col" style={{ gap: 8, alignItems: 'center' }}>
        {/*
         * Rendered from the pushed value and never extrapolated between pushes.
         *
         * The number is *credited* time, not elapsed time: the service decides
         * what the last second was worth, and while the machine was off it may
         * have been worth nothing. A UI that ticked down on its own would show a
         * countdown running out before the service agreed it had, which is the
         * one thing a screen about a guaranteed exit must not do.
         */}
        <span className="countdown" style={{ fontSize: 34 }}>
          {clockDuration(remainingMs)}
        </span>
        <span className="dim" style={{ fontSize: 11.5 }}>
          left of 48 hours
        </span>
        <div
          className="bar"
          style={{ width: '100%', height: 10, flex: 'none' }}
          role="progressbar"
          aria-valuenow={Math.round(fraction * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Reset progress"
        >
          <i
            style={{
              width: `${String(fraction * 100)}%`,
              background:
                'linear-gradient(90deg, var(--tone-attention-grad-from), var(--tone-attention-grad-to))',
            }}
          />
        </div>
      </div>

      <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.55 }}>
        You can close this window, use your computer, or shut it down. The reset carries
        on. When it finishes, Cloak ends the session and removes every restriction by
        itself — you do not have to be here.
      </p>

      <div className="col" style={{ gap: 4 }}>
        <span className="dim" style={{ fontSize: 12 }}>
          {offlineCreditedMs > 0
            ? `${humanDuration(offlineCreditedMs)} of that was credited while Cloak was not running.`
            : 'All of it has been credited with Cloak running.'}
        </span>
        <span className="dim" style={{ fontSize: 12 }}>
          {humanDuration(offlineRemainingMs)} of the off-computer allowance left.
        </span>
      </div>

      {staleFor > 5 && (
        <div className="banner tone-attention">
          <Icon name="alert" size={14} />
          <span>
            Waiting for Cloak — last update {staleFor}s ago. The countdown is safe: it is
            kept by the service, not by this window.
          </span>
        </div>
      )}

      {confirming ? (
        <div className="col" style={{ gap: 10 }}>
          {/*
           * The two numbers side by side, because that is the decision.
           *
           * `durationMs` is the full 48 hours and `remainingMs` is what is
           * actually left; a cancel trades the second for the first. Showing
           * only "starts again from zero" leaves the user to do that
           * subtraction themselves at the moment they are least inclined to.
           */}
          <span style={{ fontSize: 13, lineHeight: 1.55 }}>
            Cancelling starts again from zero. You have{' '}
            <strong>{clockDuration(remainingMs)}</strong> left now; cancel and the next
            reset will take the full <strong>{humanDuration(durationMs)}</strong> again.
          </span>
          <div className="row" style={{ gap: 9 }}>
            <button type="button" className="btn primary grow" onClick={onKeepWaiting}>
              Keep waiting
            </button>
            <button
              type="button"
              className="btn danger"
              disabled={busy}
              onClick={onCancel}
            >
              Cancel the reset
            </button>
          </div>
        </div>
      ) : (
        <div className="row" style={{ gap: 9 }}>
          <button type="button" className="btn primary grow" onClick={onClose}>
            Close
          </button>
          <button type="button" className="btn" onClick={onAskCancel}>
            Cancel the reset
          </button>
        </div>
      )}
    </div>
  );
}

function Complete({
  busy,
  onComplete,
  onClose,
}: {
  busy: boolean;
  onComplete: () => void;
  onClose: () => void;
}): JSX.Element {
  return (
    <div className="col" style={{ gap: 14 }}>
      <h2 style={{ margin: 0, fontSize: 16.5, fontWeight: 650 }}>The wait is over</h2>
      <div className="step-body">
        <p className="muted" style={{ marginTop: 0, fontSize: 13, lineHeight: 1.55 }}>
          48 hours have been credited. Finishing the reset ends any session that is
          running, removes every restriction, and clears your stop code.
        </p>
        <p className="muted" style={{ fontSize: 13, lineHeight: 1.55 }}>
          Your profiles, schedules and history are kept. This is a reset, not an
          uninstall.
        </p>
        {/*
         * Reached only with nothing enforced: while a session is locked (or stuck
         * in `failed`), the service cashes a finished countdown in itself rather
         * than waiting for this button. So the only person who sees this screen
         * is one who started a reset with nothing running, and for them the stop
         * code is still worth one deliberate click before it goes.
         */}
        <p className="dim" style={{ fontSize: 12, lineHeight: 1.5 }}>
          Nothing is enforced right now, so Cloak has waited for you to confirm rather
          than clearing your stop code while you were away.
        </p>
      </div>
      <div className="row" style={{ gap: 9 }}>
        <button type="button" className="btn grow" onClick={onClose}>
          Not now
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={busy}
          onClick={onComplete}
        >
          Finish the reset
        </button>
      </div>
    </div>
  );
}
