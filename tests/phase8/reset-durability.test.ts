import { describe, expect, it } from 'vitest';
import { OFFLINE_CAP_MS, RESET_DURATION_MS, seal } from '@cloak/core';
import {
  HOUR,
  MINUTE,
  RESET_PATH,
  STATE_DIR,
  machine,
  progressOf,
} from './reset-machine.js';

/**
 * PHASE 8 — durability of the way out.
 *
 * Exit tests **8, 9 and 11**:
 *
 *   8.  destroy `state/` entirely → the reset is still startable and still completes
 *   9.  corrupt `reset.json` → reads as not started, and a fresh one starts cleanly;
 *       a *valid shape with a forged `startedWall`* fails its seal and also reads
 *       as not started
 *   11. cancel at 99% → a restart begins at 0
 *
 * ## The two directions, which are not the same direction
 *
 * Everywhere else in Cloak, a file it cannot trust means **fail closed**: the
 * session stays locked, because an unverifiable state file must not become a way
 * out (design rule R4). Here it is the opposite, and deliberately so. This *is*
 * the way out. If corruption could make the exit unreachable, then anyone whose
 * disk hiccuped at the wrong moment would own a machine nobody can unlock.
 *
 * The asymmetry is safe because of what fail-open means here. Unreadable means
 * *not started*, which means starting again from zero — so damaging the file can
 * only ever make the wait **longer**. Getting out early needs a `reset.json`
 * that verifies against the seal key, and that key sits under the same ACL as
 * the service. Corruption costs the user their progress; it never buys them time.
 */

describe('exit test 8 — the reset does not depend on session state', () => {
  /** Seeds the kind of files a locked session leaves in `state/`. */
  function withSessionState(m: ReturnType<typeof machine>): void {
    m.files.write(`${STATE_DIR}\\session.json`, '{"phase":"locked"}');
    m.files.write(`${STATE_DIR}\\journal.jsonl`, '{"op":"hosts.apply"}\n');
    m.files.write(`${STATE_DIR}\\history.jsonl`, '{"outcome":"completed"}\n');
  }

  /** Whatever happened to `state/`, this is what the user has left. */
  function destroyStateDir(m: ReturnType<typeof machine>): void {
    for (const path of [...m.files.files.keys()]) {
      if (path.startsWith(STATE_DIR)) m.files.delete(path);
    }
  }

  it('keeps the countdown outside the directory that can be destroyed', () => {
    // If `reset.json` lived in `state/`, a corrupt session store would take the
    // exit down with it — and a corrupt session store is the situation the exit
    // exists for.
    expect(RESET_PATH.startsWith(STATE_DIR)).toBe(false);
  });

  it('starts a reset with no session state at all', () => {
    const m = machine();
    withSessionState(m);
    destroyStateDir(m);

    const progress = m.reset.start();
    expect(progress.remainingMs).toBe(RESET_DURATION_MS);
    expect(m.files.exists(RESET_PATH)).toBe(true);
  });

  it('completes a reset with no session state at all', () => {
    const m = machine();
    withSessionState(m);
    destroyStateDir(m);
    m.reset.start();

    const progress = m.runToCompletion();
    expect(progress.complete).toBe(true);
    expect(progress.remainingMs).toBe(0);
  });

  it('keeps counting when state is destroyed mid-countdown', () => {
    const m = machine();
    withSessionState(m);
    m.reset.start();

    m.upFor(20 * HOUR);
    m.reset.tick();
    destroyStateDir(m);

    m.kill();
    m.restart();
    expect(progressOf(m.reset).creditedMs).toBe(20 * HOUR);

    m.upFor(28 * HOUR);
    expect(m.reset.tick().kind).toBe('complete');
  });

  it('survives every state file being replaced with garbage', () => {
    const m = machine();
    withSessionState(m);
    m.reset.start();
    m.upFor(HOUR);
    m.reset.tick();

    for (const path of [...m.files.files.keys()]) {
      if (path.startsWith(STATE_DIR)) m.files.write(path, 'not json, not anything');
    }

    m.kill();
    m.restart();
    expect(progressOf(m.reset).creditedMs).toBe(HOUR);
  });
});

describe('exit test 9 — a reset.json it cannot trust', () => {
  it('reads a corrupt file as not started', () => {
    const m = machine();
    m.files.write(RESET_PATH, '{"payload":{"creditedMs":');

    const status = m.reset.load();
    expect(status.kind).toBe('not-started');
  });

  it('starts a fresh countdown cleanly after corruption', () => {
    const m = machine();
    m.files.write(RESET_PATH, 'not even close to json');
    m.reset.load();

    const progress = m.reset.start();
    expect(progress.creditedMs).toBe(0);
    expect(progress.remainingMs).toBe(RESET_DURATION_MS);
    expect(progress.offlineRemainingMs).toBe(OFFLINE_CAP_MS);
  });

  it('runs the fresh countdown all the way through', () => {
    const m = machine();
    m.files.write(RESET_PATH, 'garbage');
    m.reset.load();
    m.reset.start();

    expect(m.runToCompletion().complete).toBe(true);
  });

  // The plan's exact case: the shape is right, so a naive reader would accept
  // it. Only the seal catches it.
  it('rejects a valid shape with a forged startedWall', () => {
    const m = machine();
    m.reset.start();

    const sealed = JSON.parse(m.files.read(RESET_PATH) ?? '') as {
      payload: { startedWall: number };
    };
    sealed.payload.startedWall -= 48 * HOUR; // "I started two days ago"
    m.files.write(RESET_PATH, JSON.stringify(sealed));

    const status = m.reset.load();
    expect(status.kind).toBe('not-started');
    if (status.kind === 'not-started') expect(status.reason).toMatch(/seal/);
  });

  it('rejects a forged total even when it is sealed with the attacker’s own key', () => {
    // Writing a plausible file is easy; writing one that verifies needs the key,
    // which is what the seal is actually protecting.
    const m = machine();
    m.reset.start();
    const stolen = Buffer.alloc(32, 1);

    m.files.write(
      RESET_PATH,
      JSON.stringify(
        seal(
          {
            schemaVersion: 1,
            startedWall: 0,
            creditedMs: RESET_DURATION_MS,
            offlineCreditedMs: 0,
            lastWall: 0,
            lastUptimeSeconds: 0,
            bootId: 'boot-0',
          },
          stolen,
        ),
      ),
    );

    expect(m.reset.load().kind).toBe('not-started');
  });

  it('cannot be used to shorten the wait, only to lose progress', () => {
    // The direction that makes failing open safe. Every corruption below lands
    // the user at zero — never nearer the exit.
    const forms = ['', 'garbage', '{}', '{"payload":{},"seal":"x","sealVersion":1}'];

    for (const contents of forms) {
      const m = machine();
      m.reset.start();
      m.upFor(47 * HOUR);
      m.reset.tick();

      m.files.write(RESET_PATH, contents);
      m.kill();
      const status = m.reset.load();

      expect(status.kind).toBe('not-started');
      expect(m.reset.start().creditedMs).toBe(0);
    }
  });

  it('treats a missing file as not started without logging a credit', () => {
    const m = machine();
    expect(m.reset.load().kind).toBe('not-started');
    expect(m.grants).toHaveLength(0);
  });
});

describe('exit test 11 — cancelling at 99%', () => {
  const NINETY_NINE_PERCENT = RESET_DURATION_MS - 30 * MINUTE;

  it('starts again at zero', () => {
    const m = machine();
    m.reset.start();
    m.upFor(NINETY_NINE_PERCENT);
    m.reset.tick();
    expect(progressOf(m.reset).fraction).toBeGreaterThan(0.98);

    m.reset.cancel();
    const fresh = m.reset.start();

    expect(fresh.creditedMs).toBe(0);
    expect(fresh.remainingMs).toBe(RESET_DURATION_MS);
    expect(fresh.fraction).toBe(0);
  });

  it('removes the file, leaving no residue to resume from', () => {
    const m = machine();
    m.reset.start();
    m.upFor(NINETY_NINE_PERCENT);
    m.reset.tick();

    m.reset.cancel();
    expect(m.files.exists(RESET_PATH)).toBe(false);
    expect(m.reset.status().kind).toBe('not-started');
  });

  it('is not resumable by restarting the service after a cancel', () => {
    const m = machine();
    m.reset.start();
    m.upFor(NINETY_NINE_PERCENT);
    m.reset.tick();
    m.reset.cancel();

    m.restart();
    expect(m.reset.status().kind).toBe('not-started');
  });

  it('is safe to cancel twice, or with nothing running', () => {
    const m = machine();
    expect(() => {
      m.reset.cancel();
    }).not.toThrow();

    m.reset.start();
    m.reset.cancel();
    expect(() => {
      m.reset.cancel();
    }).not.toThrow();
  });

  it('does not survive a cancel as partial credit on the next attempt', () => {
    const m = machine();
    m.reset.start();
    m.upFor(NINETY_NINE_PERCENT);
    m.reset.tick();
    m.reset.cancel();
    m.reset.start();

    // Only half an hour was left before; the new countdown owes the full 48.
    m.upFor(HOUR);
    const status = m.reset.tick();
    expect(status.kind).toBe('running');
    expect(progressOf(m.reset).creditedMs).toBe(HOUR);
  });
});
