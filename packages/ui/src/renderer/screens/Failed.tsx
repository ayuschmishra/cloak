import { useState, type JSX } from 'react';
import type { CoreState } from '@cloak/shared';
import { Banner, Card } from '../components/primitives.js';
import { Icon } from '../components/Icon.js';

/**
 * The screen for when Cloak does not know what it did to the machine.
 *
 * `failed` is reached two ways: enforcement could not be applied when a session
 * started, or — the one that matters — the state file was unreadable or had been
 * tampered with, so the service came back not knowing what the previous run left
 * behind. In both cases restrictions may still be in force, and Cloak cannot say
 * which. Phase 3 found that this state left the interface showing an ordinary
 * idle dashboard: the machine restricted, no session visible, the way out
 * refusing because there was no session to end, and nothing anywhere that could
 * undo it. Restricted with no way out is the exact thing design rule R1 forbids.
 *
 * So this takes the whole window rather than appearing as a banner. Everything
 * else the interface could show — a dashboard, statistics, a profile editor — is
 * describing a machine whose actual state is unknown, and showing any of it
 * alongside this would imply the rest is trustworthy.
 *
 * Three things it must do, in order:
 *
 *  1. Say what is true, including the part Cloak does not know. "Something went
 *     wrong" is not enough when the consequence is that the user's browser may
 *     still be blocking sites.
 *  2. Offer the one-click undo, which is `session.recover` — it replays the
 *     journal and puts hosts, firewall and DNS back.
 *  3. Point at the way out that does not need Cloak's own code to work, because
 *     the code being wrong is one of the reasons to be on this screen.
 */
export function Failed({
  state,
  onRecover,
  onMasterReset,
}: {
  state: CoreState;
  onRecover: () => Promise<void>;
  onMasterReset: () => void;
}): JSX.Element {
  const [phase, setPhase] = useState<'idle' | 'working' | 'failed'>('idle');
  const [error, setError] = useState<string | null>(null);

  const recover = (): void => {
    setPhase('working');
    setError(null);
    void onRecover()
      .then(() => {
        // No success branch on purpose. A recovery that worked moves the core
        // out of `failed`, the pushed state replaces this screen, and the user
        // lands on the dashboard. Declaring success here and then being wrong
        // would be the worst outcome available on this screen.
      })
      .catch((e: unknown) => {
        setPhase('failed');
        setError(e instanceof Error ? e.message : String(e));
      });
  };

  return (
    <div className="failed-screen">
      <div className="failed-inner">
        <div className="failed-head">
          <span className="failed-mark" aria-hidden="true">
            <Icon name="alert" size={22} />
          </span>
          <div className="col" style={{ gap: 3 }}>
            <h1>Cloak could not finish putting your machine back</h1>
            <p className="dim" style={{ fontSize: 13 }}>
              No session is running. Some restrictions from the last one may still be in
              place.
            </p>
          </div>
        </div>

        <Card>
          <p style={{ margin: 0, lineHeight: 1.65 }}>
            The last session ended, but Cloak could not confirm it had undone everything
            it changed — the hosts file, the firewall rules, and the DNS settings.{' '}
            <strong>It does not know which of them are still applied.</strong> Sites or
            applications may still be blocked until this is put right.
          </p>
          {state.protectionDetail !== null && (
            <p className="dim mono" style={{ fontSize: 12, marginTop: 10 }}>
              {state.protectionDetail}
            </p>
          )}
        </Card>

        <Card title="Undo the last session's changes" icon="shield">
          <p style={{ marginTop: 0, lineHeight: 1.6 }}>
            Cloak keeps a record of every change it makes before it makes it. This replays
            that record backwards and restores what was there before.
          </p>
          <button
            type="button"
            className="btn primary"
            onClick={recover}
            disabled={phase === 'working'}
          >
            {phase === 'working' ? 'Putting things back…' : 'Undo and restore'}
          </button>

          {phase === 'failed' && (
            <div style={{ marginTop: 12 }}>
              <Banner tone="danger">
                <strong>That did not work.</strong> {error ?? ''} Use the manual steps
                below — they do not depend on Cloak running at all.
              </Banner>
            </div>
          )}
        </Card>

        {/*
         * The reset, on the screen that needs it most.
         *
         * `failed` is the one state where Cloak's own restore has already been
         * tried and did not work, so an exit that depends on nothing but time is
         * worth more here than anywhere else — and `MASTER_RESET` is a legal
         * transition out of `failed` precisely so that this card is not a lie.
         * It sits between the undo above and the manual commands below because
         * that is its place in the order of resort: slower than a retry, and not
         * something the user should reach for before trying one, but it needs no
         * administrator, no typing, and no working knowledge of the hosts file.
         */}
        <Card title="Or wait it out" icon="clock">
          <p style={{ marginTop: 0, lineHeight: 1.6 }}>
            {state.reset.kind === 'running'
              ? 'A 48-hour reset is already running. When it finishes, Cloak clears everything it applied and returns to a clean state — you do not have to be at the computer for it.'
              : 'The 48-hour reset needs nothing from you but time. It clears everything Cloak applied and returns it to a clean state, and it works even if the button above keeps failing.'}
          </p>
          <button type="button" className="btn" onClick={onMasterReset}>
            <Icon name="clock" size={14} />{' '}
            {state.reset.kind === 'running'
              ? 'See the reset countdown'
              : state.reset.kind === 'complete'
                ? 'Finish the 48-hour reset'
                : 'Open the 48-hour reset'}
          </button>
        </Card>

        <Card title="If that does not work" icon="terminal">
          {/*
            Printed here rather than only in a file, because the situation this
            screen exists for is one where the user may not be able to reach the
            internet to look anything up.
          */}
          <p style={{ marginTop: 0, lineHeight: 1.6 }}>
            These put the machine back without Cloak. Run them in a PowerShell window
            opened with <strong>Run as administrator</strong>.
          </p>
          <pre className="recover-commands">
            {`Remove-NetFirewallRule -Group 'Cloak'
Set-NetFirewallProfile -Profile Domain,Private,Public -DefaultOutboundAction Allow
notepad C:\\Windows\\System32\\drivers\\etc\\hosts`}
          </pre>
          <p className="dim" style={{ fontSize: 12.5, lineHeight: 1.6 }}>
            In the hosts file, delete everything from the line beginning{' '}
            <code># &gt;&gt;&gt; CLOAK SESSION</code> down to the line beginning{' '}
            <code># &lt;&lt;&lt; CLOAK SESSION</code>, including both of those lines, then
            save. The full instructions, and what to do if Windows will not let you save,
            are in <strong>RECOVERY.md</strong> in the Cloak install folder.
          </p>
        </Card>
      </div>
    </div>
  );
}
