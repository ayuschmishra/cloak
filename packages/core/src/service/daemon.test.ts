import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CORE_METHODS,
  FROZEN_WHILE_LOCKED,
  type CoreEvent,
  type DwellReport,
  type Profile,
  type ScheduleRule,
  type SignInAutostart,
} from '@cloak/shared';
import { Daemon } from './daemon.js';
import { RecordingEnforcer } from './enforcer.js';
import { BrowserGuard } from './browser-guard.js';
import { FakeCommandRunner } from '../enforce/ports.js';
import { ForegroundTracker } from '../enforce/foreground.js';
import { CLOAK_EXTENSION_IDS } from '../enforce/blocklist.js';
import { RpcClient } from '../ipc/client.js';
import { endpointFor } from '../ipc/transport.js';
import { KeyStore } from '../keys/key-store.js';
import { STUDY_POLICY } from '../policy/defaults.js';
import { FakeMonotonicClock, FakeUptimeSource } from '../clock/monotonic-clock.js';
import { FakeWallClock } from '../clock/wall-clock.js';

const MIN = 60_000;
let dir: string;
let daemon: Daemon | null = null;
const clients: RpcClient[] = [];

/**
 * A fresh address per service instance.
 *
 * `join(dir, 'core.sock')` is a valid socket path on Linux and a permission
 * error on Windows, where an endpoint is a named-pipe name rather than a file.
 * `endpointFor` is the one place that knows the difference.
 */
const freshEndpoint = (): string =>
  endpointFor(`cloak-daemon-test-${randomBytes(6).toString('hex')}`, dir);

/**
 * A `KeyStore` that never shells out to real PowerShell for DPAPI wrapping.
 *
 * This suite boots dozens of real `Daemon`s, and `Daemon.start()` calls
 * `KeyStore.loadOrCreate()` — on a real Windows machine, the default
 * platform/runner would mean a real subprocess round trip on every single
 * one. That real wrapping is `key-store.test.ts`'s job to prove, not this
 * file's, so every `Daemon` here is given one of these instead (the same
 * `{ platform: 'linux' }` seam every other platform-gated adapter's tests use).
 */
const testKeyStore = (): KeyStore =>
  new KeyStore(join(dir, 'keys'), { platform: 'linux' });

/**
 * The plain hex secret straight off disk, for tests that build their own
 * `RpcClient` or send a real HTTP request instead of using `boot()`'s.
 *
 * Every `KeyStore` in this file is `{ platform: 'linux' }` (see
 * `testKeyStore`), so the on-disk envelope is always `CLOAKKEY1:plain:<hex>` —
 * this strips that tag rather than hex-decoding the whole tagged string,
 * which `Buffer.from` would do silently wrong (skipping the non-hex prefix
 * rather than refusing it).
 */
const rawSecretHex = (): string =>
  readFileSync(join(dir, 'keys', 'ipc.key'), 'utf8')
    .trim()
    .replace(/^CLOAKKEY1:plain:/, '');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-daemon-'));
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await daemon?.stop();
  daemon = null;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** The code `boot` sets, so tests that end a session have one to type. */
const BOOT_STOP_CODE = '3142';

interface BootExtras {
  /** `null` boots with no stop code, for the tests about needing one. */
  readonly stopCode?: string | null;
  readonly monotonic?: FakeMonotonicClock;
  readonly onLog?: (level: 'info' | 'warn', message: string) => void;
  readonly healthMs?: number;
  /** Reuse an address, so a test can restart the service on the same data dir. */
  readonly endpoint?: string;
  /** Drives schedule time. A schedule is a wall-clock thing, so it needs one. */
  readonly wallClock?: FakeWallClock;
  /**
   * Shortens the 48-hour countdown so a test can sit through one.
   *
   * The only seam of its kind in the product, and deliberately not reachable
   * from a policy, a setting or an RPC — see `DaemonOptions.reset`. A test that
   * could shorten the wait through anything a user can touch would be testing a
   * bug.
   */
  readonly resetDurationMs?: number;
  /** The escalation ladder's second stage (parity plan phase 11b). Absent in most tests. */
  readonly browserGuard?: BrowserGuard;
  /** A fixed port for a test that needs to hit the bridge itself directly. */
  readonly bridgePort?: number;
  /** Foreground-app time (parity plan phase 13b). Absent in most tests. */
  readonly foreground?: {
    poll(nowWallClock: number, active: boolean): Promise<DwellReport | null>;
  };
  readonly foregroundMs?: number;
  /** Which desktop sessions exist — for the sign-in autostart (batch 4). */
  readonly interactiveSessions?: () => Promise<readonly number[] | null>;
  readonly scheduleMs?: number;
}

async function boot(
  enforcer = new RecordingEnforcer(),
  extras: BootExtras = {},
): Promise<{
  daemon: Daemon;
  client: RpcClient;
  enforcer: RecordingEnforcer;
}> {
  // Clocks stay real unless a test asks otherwise: most of these assert on
  // behaviour that a frozen clock would quietly disable.
  const d = new Daemon({
    dataDir: dir,
    endpoint: extras.endpoint ?? freshEndpoint(),
    keyStore: testKeyStore(),
    enforcer,
    tickMs: 50,
    healthMs: extras.healthMs ?? 10_000,
    ...(extras.monotonic
      ? {
          monotonic: extras.monotonic,
          wallClock: extras.wallClock ?? new FakeWallClock(1_700_000_000_000),
          uptime: new FakeUptimeSource(3600),
        }
      : extras.wallClock
        ? { wallClock: extras.wallClock }
        : {}),
    ...(extras.resetDurationMs === undefined
      ? {}
      : { reset: { durationMs: extras.resetDurationMs } }),
    ...(extras.onLog ? { onLog: extras.onLog } : {}),
    ...(extras.browserGuard ? { browserGuard: extras.browserGuard } : {}),
    ...(extras.bridgePort === undefined ? {} : { bridgePort: extras.bridgePort }),
    ...(extras.foreground === undefined ? {} : { foreground: extras.foreground }),
    ...(extras.foregroundMs === undefined ? {} : { foregroundMs: extras.foregroundMs }),
    ...(extras.interactiveSessions === undefined
      ? {}
      : { interactiveSessions: extras.interactiveSessions }),
    ...(extras.scheduleMs === undefined ? {} : { scheduleMs: extras.scheduleMs }),
  });
  await d.start();
  daemon = d;

  const secret = Buffer.from(rawSecretHex(), 'hex');
  const client = new RpcClient({
    endpoint: d.endpoint,
    secret,
    connectTimeoutMs: 3_000,
    requestTimeoutMs: 3_000,
  });
  clients.push(client);
  await client.connect();

  /*
   * A stop code, unless a test says otherwise.
   *
   * Starting a session requires one, so a helper that did not set it would fail
   * most of this file for a reason none of those tests are about. The ones that
   * *are* about it pass `stopCode: null` and set their own.
   */
  if (extras.stopCode !== null) {
    // Only if there is not one already. A code set on a previous boot is still
    // in settings.json — that is the whole point of it persisting — and a
    // scheduled block may already have used it to start a session by now, in
    // which case setting it again is refused by R5 and rightly so.
    const existing = await client.request('settings.stopCode', undefined);
    if (!existing.configured) {
      await client.request('settings.setStopCode', {
        code: extras.stopCode ?? BOOT_STOP_CODE,
        kind: 'pin',
      });
    }
  }
  return { daemon: d, client, enforcer };
}

const startSession = (client: RpcClient, durationMs = 30 * MIN) =>
  client.request('session.start', {
    profileId: 'builtin-study',
    policy: STUDY_POLICY,
    origin: { kind: 'instant', durationMs },
  });

describe('the service', () => {
  it('generates its keys on first run and reuses them after', async () => {
    const { daemon: d } = await boot();
    const first = readFileSync(join(dir, 'keys', 'ipc.key'), 'utf8');
    await d.stop();
    daemon = null;

    const again = new Daemon({
      dataDir: dir,
      endpoint: freshEndpoint(),
      keyStore: testKeyStore(),
    });
    await again.start();
    daemon = again;
    expect(readFileSync(join(dir, 'keys', 'ipc.key'), 'utf8')).toBe(first);
    expect(new KeyStore(join(dir, 'keys')).initialised).toBe(true);
  });

  it('serves state over the authenticated pipe', async () => {
    const { client } = await boot();
    const state = await client.request('state.get', undefined);
    expect(state.sessionState).toBe('idle');
    expect(state.protocolVersion).toBeGreaterThan(0);
  });

  it('starts a session, applying enforcement first', async () => {
    const { client, enforcer } = await boot();
    const { sessionId } = await startSession(client);
    expect(sessionId).toMatch(/[0-9a-f-]{36}/);
    expect(enforcer.applied).toBe(true);

    const state = await client.request('state.get', undefined);
    expect(state.sessionState).toBe('locked');
    expect(state.snapshot?.durationMs).toBe(30 * MIN);
  });

  it('pushes state changes to connected clients', async () => {
    const { client } = await boot();
    const events: string[] = [];
    client.subscribe((e) => events.push(e.type));
    await startSession(client);
    await new Promise((r) => setTimeout(r, 200));
    expect(events).toContain('state');
  });
});

describe('every method the contract declares', () => {
  // The interface was built against an in-memory fake that answered more methods
  // than the service did. Three of them — stats.weekly, policy.preview and
  // session.cancelBeforeArm — were declared in the contract, called by real
  // screens, and would have come back E_UNKNOWN_METHOD against the real core.
  // Nothing caught it because nothing ever compared the two lists.
  it.each(CORE_METHODS)('is answered by the real service: %s', async (method) => {
    const { client } = await boot();
    let code: string | null = null;
    try {
      await client.request(method, undefined);
    } catch (e) {
      code = (e as { code?: string }).code ?? null;
    }
    // Bad or missing params are fine here — this asserts the method exists, not
    // that it accepts nothing. Only "no such method" is a failure.
    expect(code).not.toBe('E_UNKNOWN_METHOD');
  });
});

describe('R5 — a running session cannot be weakened over the wire', () => {
  it.each(FROZEN_WHILE_LOCKED)('refuses %s while locked', async (method) => {
    const { client } = await boot();
    await startSession(client);
    await expect(client.request(method, undefined as never)).rejects.toMatchObject({
      code: 'E_SESSION_FROZEN',
    });
  });

  it('leaves both exits and the break controls unfrozen', () => {
    // R1 outranks R5, and the list is the load-bearing part: an exit that is
    // frozen while locked is an exit that only works when you do not need it.
    // Breaks are here too because they cannot weaken anything — the worst a
    // break can do is make the session end later.
    for (const method of [
      'unlock.begin',
      'unlock.submitReason',
      'unlock.submitPhrase',
      'unlock.startHold',
      'unlock.releaseHold',
      'unlock.completeHold',
      'unlock.submitPassword',
      'unlock.cancel',
      'stop.submitCode',
      'break.start',
      'break.end',
      'session.recover',
    ] as const) {
      expect(FROZEN_WHILE_LOCKED).not.toContain(method);
    }
  });

  it('refuses a stop code and a break over the wire without freezing them', async () => {
    const { client } = await boot();
    await startSession(client);

    // Both are reachable while locked. They refuse on their own terms — no code
    // is set, and no break time has been earned yet — never with E_SESSION_FROZEN.
    await expect(
      client.request('stop.submitCode', { code: '4821' }),
      // Not E_SESSION_FROZEN: it reached the stop-code logic and was refused on
      // its own merits, which is the distinction this test exists to draw. The
      // code is wrong rather than missing because a session cannot start without
      // one being set.
    ).rejects.toMatchObject({ code: 'E_WRONG_STOP_CODE' });
    await expect(
      client.request('break.start', { durationMs: 5 * MIN }),
    ).rejects.toMatchObject({ code: 'E_BREAK_REFUSED' });
    await expect(client.request('break.end', undefined)).resolves.toMatchObject({
      active: false,
    });
  });

  it('refuses a stop code over the wire when the lock type says so — phase 10', async () => {
    const { client } = await boot();
    await client.request('settings.setStopCode', { code: '4821', kind: 'pin' });
    await client.request('session.start', {
      profileId: 'builtin-study',
      policy: { ...STUDY_POLICY, lock: { kind: 'timer' } },
      origin: { kind: 'instant', durationMs: 30 * MIN },
    });

    // Correct code and everything — refused purely on the lock type, never
    // reaching the stop-code guard at all.
    await expect(
      client.request('stop.submitCode', { code: '4821' }),
    ).rejects.toMatchObject({ code: 'E_LOCK_REFUSED' });
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'locked',
    });
  });

  it('validates the shape of what comes over the wire', async () => {
    const { client } = await boot();
    await expect(
      client.request('break.start', { durationMs: 'ten minutes' } as never),
    ).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
    await expect(
      client.request('settings.setStopCode', { code: '4821', kind: 'iris' } as never),
    ).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
  });

  it('sets a stop code between sessions and uses it to end the next one', async () => {
    const { client, enforcer } = await boot();
    await client.request('settings.setStopCode', { code: '4821', kind: 'pin' });
    await expect(client.request('settings.stopCode', undefined)).resolves.toMatchObject({
      configured: true,
      kind: 'pin',
    });

    await startSession(client);
    await expect(
      client.request('stop.submitCode', { code: '0000' }),
    ).rejects.toMatchObject({ code: 'E_WRONG_STOP_CODE' });
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'locked',
    });

    await expect(
      client.request('stop.submitCode', { code: '4821' }),
    ).resolves.toMatchObject({ ended: true });
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'idle',
    });
    expect(enforcer.applied).toBe(false);
  });

  it('keeps the stop code across a service restart', async () => {
    const endpoint = freshEndpoint();
    const first = await boot(new RecordingEnforcer(), { endpoint });
    await first.client.request('settings.setStopCode', { code: '4821', kind: 'pin' });
    await first.daemon.stop();

    const second = await boot(new RecordingEnforcer(), { endpoint });
    await expect(
      second.client.request('settings.stopCode', undefined),
    ).resolves.toMatchObject({ configured: true, kind: 'pin' });
  });

  it('still serves reads and the whole reset flow while locked', async () => {
    // R1 outranks R5: the way out is never frozen. Four calls, and the third is
    // the one that used to be a five-step staircase.
    const { client } = await boot();
    await startSession(client);

    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'locked',
    });
    await expect(client.request('reset.status', undefined)).resolves.toMatchObject({
      kind: 'not-started',
    });
    await expect(client.request('reset.start', undefined)).resolves.toMatchObject({
      kind: 'running',
    });
    await expect(client.request('reset.cancel', undefined)).resolves.toMatchObject({
      kind: 'not-started',
    });
  });

  it('refuses to finish a countdown that has not finished, and says how long is left', async () => {
    /*
     * The replacement for "rejects a wrong confirmation phrase without ending
     * anything", and a fair swap: both are the failure path of the exit, and
     * both must leave the session exactly as it was.
     *
     * The difference is what failed. A wrong phrase was the user getting
     * something wrong; this is the user being early, which is not a mistake and
     * is not something they can fix by trying harder. So the error carries the
     * remaining time rather than a correction.
     */
    const { client } = await boot();
    await startSession(client);
    await client.request('reset.start', undefined);

    await expect(client.request('reset.complete', undefined)).rejects.toMatchObject({
      code: 'E_RESET_NOT_READY',
    });
    await expect(client.request('reset.complete', undefined)).rejects.toThrow(/\d+ h/);

    const state = await client.request('state.get', undefined);
    expect(state.sessionState).toBe('locked');
    expect(state.reset.kind).toBe('running');
  });

  it('refuses to finish a countdown nobody started', async () => {
    const { client } = await boot();
    await startSession(client);
    await expect(client.request('reset.complete', undefined)).rejects.toMatchObject({
      code: 'E_RESET_NOT_READY',
    });
    await expect(client.request('reset.complete', undefined)).rejects.toThrow(
      /start one first/i,
    );
  });
});

describe('R8 — the session outlives the process', () => {
  it('keeps the restrictions on when the service is stopped', async () => {
    // Stopping the service is not ending the session. The state is persisted and
    // whatever starts next picks it up.
    const { client, enforcer, daemon: d } = await boot();
    await startSession(client, 30 * MIN);
    await d.stop();
    daemon = null;

    // The enforcer was never asked to restore — the machine is still locked down.
    expect(enforcer.calls).not.toContain('restore');
  });

  it('comes back locked after a restart, with enforcement re-applied', async () => {
    const first = new RecordingEnforcer();
    const { client, daemon: d } = await boot(first);
    await startSession(client, 30 * MIN);
    // Let a tick or two land so elapsed time is persisted.
    await new Promise((r) => setTimeout(r, 150));
    await d.stop();
    daemon = null;

    const second = new RecordingEnforcer();
    const revived = new Daemon({
      dataDir: dir,
      endpoint: freshEndpoint(),
      keyStore: testKeyStore(),
      enforcer: second,
      tickMs: 50,
    });
    await revived.start();
    daemon = revived;

    expect(revived.engine.locked).toBe(true);
    // Re-applied, not merely assumed to still be in place.
    expect(second.applied).toBe(true);
    expect(second.calls[0]).toMatch(/^apply:/);
  });

  it('a session that ended while the service was down is cleaned up on restart', async () => {
    const { client, daemon: d } = await boot();
    // Two ticks at 50ms cover a 100ms session.
    await startSession(client, 120);
    await d.stop();
    daemon = null;

    await new Promise((r) => setTimeout(r, 250));

    const second = new RecordingEnforcer();
    const revived = new Daemon({
      dataDir: dir,
      endpoint: freshEndpoint(),
      keyStore: testKeyStore(),
      enforcer: second,
      tickMs: 50,
    });
    await revived.start();
    daemon = revived;

    expect(revived.engine.locked).toBe(false);
    expect(second.calls).toContain('restore');
  });
});

describe('ending a session', () => {
  it('runs out and restores on its own', async () => {
    const { client, enforcer } = await boot();
    await startSession(client, 120);
    await new Promise((r) => setTimeout(r, 400));

    const state = await client.request('state.get', undefined);
    expect(state.sessionState).toBe('idle');
    expect(enforcer.calls).toContain('restore');
    expect(enforcer.applied).toBe(false);
  });

  it('records the finished session in the journal', async () => {
    const { client } = await boot();
    await startSession(client, 120);
    await new Promise((r) => setTimeout(r, 400));

    const journal = readFileSync(join(dir, 'state', 'journal.log'), 'utf8');
    expect(journal).toContain('session-start');
    expect(journal).toContain('session-completed');
  });
});

describe('a session cannot start without a way out of it', () => {
  it('refuses over the wire, with the code the interface keys on', async () => {
    const { client } = await boot(new RecordingEnforcer(), { stopCode: null });
    await expect(
      client.request('session.start', {
        profileId: 'builtin-study',
        policy: STUDY_POLICY,
        origin: { kind: 'instant', durationMs: 60_000 },
      }),
    ).rejects.toMatchObject({ code: 'E_STOP_CODE_REQUIRED' });
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
  });

  it('lets the interface see that no code is set, before it tries', async () => {
    const { client } = await boot(new RecordingEnforcer(), { stopCode: null });
    // The screen has to be able to say "set one first" rather than let the user
    // press Start and read an error.
    const state = await client.request('state.get', undefined);
    expect(state.stopCode.configured).toBe(false);
  });

  it('starts once one is set, and remembers it for the next session', async () => {
    const { client } = await boot(new RecordingEnforcer(), { stopCode: null });
    await client.request('settings.setStopCode', { code: '5150', kind: 'pin' });

    const first = await client.request('session.start', {
      profileId: 'builtin-study',
      policy: STUDY_POLICY,
      origin: { kind: 'instant', durationMs: 120 },
    });
    expect(first.sessionId).toBeTruthy();
    await new Promise((r) => setTimeout(r, 400));

    // Second session: nothing set it again, and it still starts. Setting a code
    // is a once-per-install thing, not a once-per-session thing.
    expect((await client.request('settings.stopCode', undefined)).configured).toBe(true);
    await expect(
      client.request('session.start', {
        profileId: 'builtin-study',
        policy: STUDY_POLICY,
        origin: { kind: 'instant', durationMs: 120 },
      }),
    ).resolves.toBeDefined();
  });

  it('survives a restart — the code is not asked for again', async () => {
    const endpoint = freshEndpoint();
    const first = await boot(new RecordingEnforcer(), { stopCode: null, endpoint });
    await first.client.request('settings.setStopCode', { code: '9002', kind: 'pin' });
    await first.daemon.stop();
    daemon = null;

    const again = await boot(new RecordingEnforcer(), { stopCode: null, endpoint });
    expect((await again.client.request('settings.stopCode', undefined)).configured).toBe(
      true,
    );
    await expect(
      again.client.request('session.start', {
        profileId: 'builtin-study',
        policy: STUDY_POLICY,
        origin: { kind: 'instant', durationMs: 120 },
      }),
    ).resolves.toBeDefined();
  });
});

describe('reading back what happened', () => {
  /** Runs a 120ms session to completion, so there is one real record to read. */
  const oneFinishedSession = async (): Promise<RpcClient> => {
    const { client } = await boot();
    await startSession(client, 120);
    await new Promise((r) => setTimeout(r, 400));
    return client;
  };

  it('lists a finished session with the fields the interface shows', async () => {
    const client = await oneFinishedSession();
    const history = await client.request('history.list', {});
    expect(history).toHaveLength(1);
    const [entry] = history;
    expect(entry).toMatchObject({ profileName: 'Study', outcome: 'completed' });
    expect(entry!.sessionId).toMatch(/[0-9a-f-]{36}/);
    expect(entry!.plannedMs).toBe(120);
    // The start time is what statistics bucket by, so it has to survive the
    // round trip through the journal rather than being inferred from the end.
    expect(entry!.startedAtWallClock).toBeGreaterThan(0);
    expect(entry!.endedAtWallClock).toBeGreaterThanOrEqual(entry!.startedAtWallClock);
  });

  it('names a session after its profile, not after what the client claimed', async () => {
    const { client } = await boot();
    // A client that lies about the name, or omits it: neither can change what
    // the history records, because the service resolves the name from the id.
    await client.request('session.start', {
      profileId: 'builtin-study',
      profileName: 'Definitely Not Study',
      policy: STUDY_POLICY,
      origin: { kind: 'instant', durationMs: 120 },
    } as never);
    await new Promise((r) => setTimeout(r, 400));
    const [entry] = await client.request('history.list', {});
    expect(entry!.profileName).toBe('Study');
  });

  it('calls a session started from no profile a custom one', async () => {
    const { client } = await boot();
    await client.request('session.start', {
      profileId: null,
      policy: STUDY_POLICY,
      origin: { kind: 'instant', durationMs: 120 },
    });
    await new Promise((r) => setTimeout(r, 400));
    const [entry] = await client.request('history.list', {});
    expect(entry!.profileName).toBe('Custom');
  });

  it('returns an empty history rather than failing on a fresh install', async () => {
    const { client } = await boot();
    expect(await client.request('history.list', {})).toEqual([]);
    const week = await client.request('stats.weekly', { weekStartWallClock: 0 });
    expect(week.sessions).toBe(0);
    expect(week.byDay).toHaveLength(7);
  });

  it('counts that session in this week', async () => {
    const client = await oneFinishedSession();
    const week = await client.request('stats.weekly', { weekStartWallClock: 0 });
    expect(week.sessions).toBe(1);
    expect(week.completed).toBe(1);
    expect(week.endedEarly).toBe(0);
    expect(week.byDay.reduce((a, b) => a + b, 0)).toBe(week.focusedMs);
  });

  it('previews a policy without starting anything', async () => {
    const { client } = await boot();
    const results = await client.request('policy.preview', {
      policy: STUDY_POLICY,
      samples: ['https://en.wikipedia.org/wiki/Focus', 'reddit.com', 'steam.exe'],
    });
    expect(results.map((r) => r.kind)).toEqual(['website', 'website', 'application']);
    expect(results[0]!.decision.verdict).toBe('allow');
    expect(results[1]!.decision.verdict).toBe('block');
    // And nothing was started or enforced by asking.
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
  });

  it('previews YouTube through the Fortress when the profile enables it', async () => {
    const { client } = await boot();
    const [shorts] = await client.request('policy.preview', {
      policy: STUDY_POLICY,
      samples: ['https://www.youtube.com/shorts/abc123'],
    });
    expect(shorts).toMatchObject({ kind: 'youtube' });
    expect(shorts!.decision.verdict).toBe('block');
  });

  it('refuses a preview request that is missing its policy or samples', async () => {
    const { client } = await boot();
    await expect(
      client.request('policy.preview', { samples: ['a.com'] } as never),
    ).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
    await expect(
      client.request('policy.preview', { policy: STUDY_POLICY } as never),
    ).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
  });
});

describe('the 48-hour reset over the wire', () => {
  /*
   * What stood here was nine tests and a `quickExit` policy that set the
   * emergency hold to its shortest legal length, because the exit's own duration
   * was a policy field. It is not one any more, and that is most of what these
   * tests are now about.
   *
   * `RESET_MS` is small so a test can sit through a countdown, and it arrives
   * through `DaemonOptions.reset` — a constructor seam, not a policy, not a
   * setting, not an RPC. Nothing a user or a hand-edited file can reach makes
   * the wait shorter, which is the half of design rule R9 a test can actually
   * assert. `master-reset.test.ts` covers the arithmetic; these cover the wiring
   * between the countdown, the session and the socket.
   */
  const RESET_MS = 4_000;

  /** Advances both clocks together and lets the service's own tick observe it. */
  async function passTime(
    d: Daemon,
    clocks: { monotonic: FakeMonotonicClock; wall: FakeWallClock },
    ms: number,
  ): Promise<void> {
    // Together, because moving one and not the other is a clock anomaly — the
    // reset records exactly that disagreement, and it is a different test.
    clocks.monotonic.advance(ms);
    clocks.wall.advance(ms);
    await d.tickNow();
  }

  const fakeClocks = () => ({
    monotonic: new FakeMonotonicClock(0),
    wall: new FakeWallClock(1_700_000_000_000),
  });

  it('gives the machine back when the countdown runs out, with nobody watching', async () => {
    /*
     * The whole exit, end to end, through the same socket the interface uses —
     * and the most important thing about it is that the last step is not an RPC.
     *
     * A user who starts the countdown and then cannot reach the interface, or is
     * asleep, or has forgotten the machine exists, still gets it back. R9 promises
     * the wait is the only thing between them and their computer, so the service
     * cashes a finished countdown in itself while anything is still enforced.
     */
    const clocks = fakeClocks();
    const {
      client,
      enforcer,
      daemon: d,
    } = await boot(new RecordingEnforcer(), {
      monotonic: clocks.monotonic,
      wallClock: clocks.wall,
      resetDurationMs: RESET_MS,
    });
    await startSession(client);
    expect(enforcer.applied).toBe(true);

    await expect(client.request('reset.start', undefined)).resolves.toMatchObject({
      kind: 'running',
    });
    await passTime(d, clocks, RESET_MS);

    const state = await client.request('state.get', undefined);
    expect(state.sessionState).toBe('idle');
    expect(enforcer.applied).toBe(false);
    expect(enforcer.calls).toContain('restore');
    // And the stop code is gone, which is what makes this a reset rather than a
    // stop: the code was the thing that was forgotten.
    expect(state.stopCode.configured).toBe(false);
    // The countdown is spent, not still sitting there complete. Otherwise the
    // next session could be ended instantly by a two-day wait already served.
    expect(state.reset.kind).toBe('not-started');
  });

  it('waits to be asked when there is nothing being enforced', async () => {
    /*
     * The other side of the rule above. With no session running, a finished
     * countdown has nothing urgent to undo, and completing it anyway would throw
     * away the user's stop code while they were not looking — which is not a
     * favour. So it sits at `complete` until `reset.complete` asks for it.
     */
    const clocks = fakeClocks();
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      monotonic: clocks.monotonic,
      wallClock: clocks.wall,
      resetDurationMs: RESET_MS,
    });
    await client.request('reset.start', undefined);
    await passTime(d, clocks, RESET_MS);

    await expect(client.request('reset.status', undefined)).resolves.toMatchObject({
      kind: 'complete',
    });
    await expect(client.request('settings.stopCode', undefined)).resolves.toMatchObject({
      configured: true,
    });

    // `false` because there was no session to end — not a failure, and the rest
    // of the work still happened.
    await expect(client.request('reset.complete', undefined)).resolves.toEqual({
      ended: false,
    });
    await expect(client.request('settings.stopCode', undefined)).resolves.toMatchObject({
      configured: false,
    });
  });

  it('completes a countdown that finished between ticks rather than telling the user to wait', async () => {
    // `reset.complete` ticks before it judges. Asking `status()` would answer as
    // of the last timer fire, so a countdown that ran out thirty seconds ago
    // would be refused, with a message telling the user to wait for time that
    // has already passed.
    const clocks = fakeClocks();
    const { client } = await boot(new RecordingEnforcer(), {
      monotonic: clocks.monotonic,
      wallClock: clocks.wall,
      resetDurationMs: RESET_MS,
    });
    await client.request('reset.start', undefined);

    // No `tickNow` — the service has not looked at the clock since the start.
    clocks.monotonic.advance(RESET_MS);
    clocks.wall.advance(RESET_MS);
    await expect(client.request('reset.complete', undefined)).resolves.toEqual({
      ended: false,
    });
  });

  it('is idempotent — starting twice does not put the user back to the beginning', async () => {
    // R9 forbids anything that delays the exit, and a double-clicked button that
    // silently discarded a day of credited time would be exactly that.
    const clocks = fakeClocks();
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      monotonic: clocks.monotonic,
      wallClock: clocks.wall,
      resetDurationMs: RESET_MS,
    });
    await client.request('reset.start', undefined);
    await passTime(d, clocks, RESET_MS / 2);

    const again = await client.request('reset.start', undefined);
    expect(again.kind).toBe('running');
    if (again.kind !== 'running') return;
    expect(again.progress.creditedMs).toBeGreaterThanOrEqual(RESET_MS / 2);
  });

  it('cancelling really does go back to zero', async () => {
    /*
     * The replacement for "letting go over the wire resets the hold to its full
     * length", and the same claim in a slower shape: partial credit carried
     * across a cancel would turn one 48-hour wait into a series of short ones.
     *
     * The difference from the hold is who it protects. Releasing a button was an
     * accident worth being gentle about; cancelling a two-day countdown is a
     * decision, taken deliberately, by someone who then went back to work.
     */
    const clocks = fakeClocks();
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      monotonic: clocks.monotonic,
      wallClock: clocks.wall,
      resetDurationMs: RESET_MS,
    });
    await client.request('reset.start', undefined);
    await passTime(d, clocks, RESET_MS * 0.75);
    await expect(client.request('reset.cancel', undefined)).resolves.toMatchObject({
      kind: 'not-started',
    });

    const restarted = await client.request('reset.start', undefined);
    expect(restarted.kind).toBe('running');
    if (restarted.kind !== 'running') return;
    expect(restarted.progress.creditedMs).toBe(0);
    // Three quarters of the way through before, and nowhere now.
    expect(restarted.progress.remainingMs).toBe(RESET_MS);
  });

  it('survives the service being stopped and started again', async () => {
    // The countdown lives in its own file outside `state/`, so a session store
    // too damaged to read cannot take it down with it. Here it just has to come
    // back, and the service has to say so.
    const endpoint = freshEndpoint();
    const logs: string[] = [];
    const first = await boot(new RecordingEnforcer(), { endpoint });
    await first.client.request('reset.start', undefined);
    await first.daemon.stop();
    daemon = null;

    const second = await boot(new RecordingEnforcer(), {
      endpoint,
      onLog: (_level, message) => logs.push(message),
    });
    await expect(second.client.request('reset.status', undefined)).resolves.toMatchObject(
      { kind: 'running' },
    );
    expect(logs.some((m) => m.includes('reset countdown in progress'))).toBe(true);
  });

  it('works from the failed state, which is the one that needs it most', async () => {
    /*
     * `failed` is where a session lands when undoing its restrictions broke, and
     * under R4 it keeps every one of them applied. The stop code's path runs
     * through the same restore that just failed, so if the reset did not reach
     * into this state there would be nothing left but reinstalling Windows.
     */
    const enforcer = new RecordingEnforcer();
    const clocks = fakeClocks();
    const { client, daemon: d } = await boot(enforcer, {
      monotonic: clocks.monotonic,
      wallClock: clocks.wall,
      resetDurationMs: RESET_MS,
    });
    await startSession(client);

    enforcer.failRestore = true;
    await client.request('stop.submitCode', { code: BOOT_STOP_CODE }).catch(() => null);
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'failed',
    });

    // The transient problem passes, and the countdown lets go of the machine.
    enforcer.failRestore = false;
    await client.request('reset.start', undefined);
    await passTime(d, clocks, RESET_MS);
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'idle',
    });
  });

  it('pushes the countdown to connected clients once a second, without being polled', async () => {
    // The interface renders a live countdown and must never have to ask for it.
    // Two frames rather than one, because a single push could be the state
    // change from `reset.start` itself.
    const clocks = fakeClocks();
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      monotonic: clocks.monotonic,
      wallClock: clocks.wall,
      resetDurationMs: RESET_MS,
    });
    const frames: unknown[] = [];
    client.subscribe((e) => {
      if (e.type === 'state') frames.push(e.state.reset);
    });
    await client.request('reset.start', undefined);
    await passTime(d, clocks, 1_000);
    await passTime(d, clocks, 1_000);
    await new Promise((r) => setTimeout(r, 150));

    const running = frames.filter(
      (r): r is { kind: string } =>
        typeof r === 'object' && r !== null && (r as { kind: string }).kind === 'running',
    );
    expect(running.length).toBeGreaterThanOrEqual(2);
  });

  it('refuses every step when the countdown has not been started', async () => {
    // `reset.status` and `reset.cancel` are deliberately absent from this list:
    // asking where a countdown is, or cancelling one that does not exist, are
    // both questions with an answer rather than errors.
    const { client } = await boot();
    await expect(client.request('reset.status', undefined)).resolves.toMatchObject({
      kind: 'not-started',
    });
    await expect(client.request('reset.cancel', undefined)).resolves.toMatchObject({
      kind: 'not-started',
    });
    await expect(client.request('reset.complete', undefined)).rejects.toMatchObject({
      code: 'E_RESET_NOT_READY',
    });
  });

  it('never reports the countdown as absent, in any state', async () => {
    /*
     * `state.reset` replaced `state.unlock`, which was null unless a hold was
     * running. The difference is not cosmetic: a nullable field makes every
     * screen carry a branch for "the question does not apply", and the answer is
     * never actually that. A countdown outlives any one session and can be
     * running before one starts.
     */
    const { client } = await boot();
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'idle',
      reset: { kind: 'not-started' },
    });
    await startSession(client);
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'locked',
      reset: { kind: 'not-started' },
    });
  });
});

describe('the retired emergency exit', () => {
  it('leaves nothing behind that a client could still call', async () => {
    /*
     * Exit test 12, from the service's side: every `unlock.*` method is gone from
     * the contract, so `CORE_METHODS` cannot contain one, and a client that
     * remembers the old name gets `E_UNKNOWN_METHOD` rather than a half-working
     * staircase. Asserted by scanning rather than by a call that happens to fail
     * — a typo in the method name would make the call fail either way.
     */
    expect(CORE_METHODS.filter((m) => m.startsWith('unlock.'))).toEqual([]);

    const { client } = await boot();
    await expect(
      client.request('unlock.begin' as never, undefined as never),
    ).rejects.toMatchObject({ code: 'E_UNKNOWN_METHOD' });
  });
});

describe('reads the interface depends on', () => {
  it('answers the list endpoints that still have no data', async () => {
    // History lands in phase 7. Until then it must answer, not fail — an
    // interface that throws on an empty list is worse than one showing nothing.
    const { client } = await boot();
    await expect(client.request('history.list', {})).resolves.toEqual([]);
    await expect(client.request('schedules.list', undefined)).resolves.toEqual([]);
  });

  it('seeds the four built-in profiles on a first run', async () => {
    // An install with no profiles cannot start a session at all, so the seeds go
    // in before the socket opens rather than being a thing the interface asks for.
    const { client } = await boot();
    const profiles = await client.request('profiles.list', undefined);
    expect(profiles.map((p) => p.name)).toEqual([
      'Study',
      'Deep Work',
      'Coding',
      'Light Focus',
    ]);
    expect(profiles.every((p) => p.builtIn)).toBe(true);
  });

  it('returns blocked attempts newest first', async () => {
    const { client, daemon: d } = await boot();
    await startSession(client);
    for (const host of ['a.example', 'b.example', 'c.example']) {
      d.engine.recordBlocked({
        atWallClock: 1_700_000_000_000,
        kind: 'website',
        target: host,
        decision: { verdict: 'block', reason: 'default-block', rule: null },
      });
    }

    const recent = await client.request('blocked.recent', {});
    expect(recent.map((b) => b.target)).toEqual(['c.example', 'b.example', 'a.example']);
  });

  it.each([
    ['no limit given', {}, 3],
    ['a limit of one', { limit: 1 }, 1],
    ['a nonsense limit', { limit: 'lots' }, 3],
    ['a zero limit', { limit: 0 }, 1],
    ['a fractional limit', { limit: 2.9 }, 2],
    ['an absurd limit', { limit: 10_000 }, 3],
  ])('clamps %s to something sensible', async (_label, params, expected) => {
    const { client, daemon: d } = await boot();
    for (const host of ['a.example', 'b.example', 'c.example']) {
      d.engine.recordBlocked({
        atWallClock: 1_700_000_000_000,
        kind: 'website',
        target: host,
        decision: { verdict: 'block', reason: 'default-block', rule: null },
      });
    }
    const recent = await client.request('blocked.recent', params as never);
    expect(recent).toHaveLength(expected);
  });
});

describe('the service when things go wrong', () => {
  it('will not hand out an engine before it has started', async () => {
    const d = new Daemon({ dataDir: dir, endpoint: freshEndpoint() });
    expect(() => d.engine).toThrow(/not running/i);
    await d.stop(); // stopping something that never started is harmless
  });

  it('logs a failing health check and keeps the session locked', async () => {
    const logs: string[] = [];
    const enforcer = new RecordingEnforcer();
    const { client } = await boot(enforcer, {
      healthMs: 40,
      onLog: (_level, message) => logs.push(message),
    });
    await startSession(client);

    // The machine drifts, and re-applying it fails too — the worst case.
    enforcer.unhealthy = 'the hosts file was edited';
    await new Promise((r) => setTimeout(r, 200));

    expect(logs.some((l) => l.includes('protection degraded'))).toBe(true);
    // Degraded is not released. R4: fail closed for distraction.
    await expect(client.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'locked',
    });
  });

  it('stops cleanly twice', async () => {
    const { daemon: d } = await boot();
    await d.stop();
    await expect(d.stop()).resolves.toBeUndefined();
    daemon = null;
  });
});

describe('activity (parity plan phase 13)', () => {
  const bridgePort = 47_312;

  /** A real POST to the real bridge, exactly as the extension sends one. */
  const postVisit = async (body: Record<string, unknown>) => {
    const secret = rawSecretHex();
    return fetch(`http://127.0.0.1:${String(bridgePort)}/visit`, {
      method: 'POST',
      headers: {
        origin: `chrome-extension://${CLOAK_EXTENSION_IDS[0]}`,
        'x-cloak-token': secret,
      },
      body: JSON.stringify(body),
    });
  };

  it('a real visit reported over the bridge is queryable through the RPC surface', async () => {
    const { client } = await boot(new RecordingEnforcer(), { bridgePort });
    await startSession(client);

    const res = await postVisit({
      target: 'reddit.com',
      startedAtWallClock: Date.now() - 5 * MIN,
      endedAtWallClock: Date.now(),
      incognito: false,
    });
    expect(res.status).toBe(204);

    const top = await client.request('activity.topTargets', { kind: 'site' });
    expect(top).toEqual([{ target: 'reddit.com', totalMs: 5 * MIN, visits: 1 }]);

    const found = await client.request('activity.search', { keyword: 'reddit' });
    expect(found).toHaveLength(1);
    expect(found[0]?.target).toBe('reddit.com');
  });

  it('separates site totals from app totals', async () => {
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      bridgePort: 47_313,
    });
    await startSession(client);
    d.engine.recordActivity({
      kind: 'app',
      target: 'discord.exe',
      startedAtWallClock: 0,
      endedAtWallClock: 9 * MIN,
      incognito: false,
    });

    expect(await client.request('activity.topTargets', { kind: 'app' })).toEqual([
      { target: 'discord.exe', totalMs: 9 * MIN, visits: 1 },
    ]);
    expect(await client.request('activity.topTargets', { kind: 'site' })).toEqual([]);
  });

  it('exports the whole log as a JSON file, and clearing removes it', async () => {
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      bridgePort: 47_314,
    });
    await startSession(client);
    d.engine.recordActivity({
      kind: 'site',
      target: 'example.com',
      startedAtWallClock: 0,
      endedAtWallClock: MIN,
      incognito: false,
    });

    const exported = await client.request('activity.export', undefined);
    expect(exported.filename).toMatch(/^cloak-activity-\d{4}-\d{2}-\d{2}\.json$/);
    const parsed = JSON.parse(exported.contents) as { entries: unknown[] };
    expect(parsed.entries).toHaveLength(1);

    const cleared = await client.request('activity.clear', {});
    expect(cleared).toEqual({ deleted: 1 });
    expect(await client.request('activity.topTargets', { kind: 'site' })).toEqual([]);
  });

  it('a visit reported with no session running is dropped, not queued', async () => {
    const { client } = await boot(new RecordingEnforcer(), { bridgePort });
    const res = await postVisit({
      target: 'reddit.com',
      startedAtWallClock: 0,
      endedAtWallClock: MIN,
      incognito: false,
    });
    // The bridge itself always accepts a well-formed report — it has no idea
    // whether a session is running, only `recordActivity` does.
    expect(res.status).toBe(204);
    expect(await client.request('activity.topTargets', { kind: 'site' })).toEqual([]);
  });
});

describe('application time (parity plan phase 13b)', () => {
  it('a foreground change picked up by the poller lands in activity.topTargets', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 0, stdout: 'discord.exe\n' });
    const foreground = new ForegroundTracker({ runner });

    const { client } = await boot(new RecordingEnforcer(), {
      foreground,
      foregroundMs: 30,
    });
    await startSession(client);

    // First tick opens the dwell; switching the scripted app and waiting for a
    // second tick is what closes it and hands a completed report to
    // `recordActivity` — the same two-tick shape `foreground.test.ts` proves
    // in isolation, exercised here through the real timer in `daemon.ts`.
    await new Promise((r) => setTimeout(r, 60));
    runner.setDefault({ code: 0, stdout: 'code.exe\n' });
    await new Promise((r) => setTimeout(r, 60));

    const top = await client.request('activity.topTargets', { kind: 'app' });
    expect(top.map((t) => t.target)).toEqual(['discord.exe']);
    expect(top[0]?.visits).toBe(1);
  });

  it('never runs the foreground reader while no session is locked', async () => {
    const runner = new FakeCommandRunner();
    runner.setDefault({ code: 0, stdout: 'discord.exe\n' });
    const foreground = new ForegroundTracker({ runner });

    await boot(new RecordingEnforcer(), { foreground, foregroundMs: 30 });
    await new Promise((r) => setTimeout(r, 90));

    expect(runner.calls).toHaveLength(0);
  });
});

describe('the escalation ladder (parity plan phase 11b)', () => {
  it('closes an unsupported browser that stays open under an allowlist session', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', {
      stdout: '"firefox.exe","4210","Console","1","300 K"',
    });
    const browserGuard = new BrowserGuard({ runner, graceMs: 20 });
    const logs: string[] = [];

    const { client } = await boot(new RecordingEnforcer(), {
      healthMs: 40,
      browserGuard,
      onLog: (_level, message) => logs.push(message),
    });
    // STUDY_POLICY is Strict: websiteAllowlist is on, so an unsupported
    // browser being open is enough on its own — no heartbeat needed at all.
    await startSession(client);

    // One tick asks nicely, a later one (past graceMs) forces it.
    await new Promise((r) => setTimeout(r, 300));

    expect(runner.matching('taskkill /PID 4210')).not.toHaveLength(0);
    expect(runner.matching('taskkill /PID 4210 /F')).not.toHaveLength(0);
    expect(logs.some((l) => l.includes('closed firefox.exe'))).toBe(true);
  });

  it('never closes a supported browser while its heartbeat is genuinely healthy', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', {
      stdout: '"chrome.exe","4210","Console","1","300 K"',
    });
    const browserGuard = new BrowserGuard({ runner, graceMs: 20 });
    const bridgePort = 47_311;
    const { client } = await boot(new RecordingEnforcer(), {
      healthMs: 40,
      browserGuard,
      bridgePort,
    });
    await startSession(client);

    // A real heartbeat, exactly as the real extension sends one — proves the
    // negative properly rather than by coincidence of nothing else firing.
    const heartbeat = async () => {
      const secret = rawSecretHex();
      await fetch(`http://127.0.0.1:${String(bridgePort)}/policy`, {
        headers: {
          origin: `chrome-extension://${CLOAK_EXTENSION_IDS[0]}`,
          'x-cloak-token': secret,
          'x-cloak-incognito': 'true',
        },
      });
    };
    await heartbeat();
    await new Promise((r) => setTimeout(r, 150));
    await heartbeat();
    await new Promise((r) => setTimeout(r, 150));

    expect(runner.matching('taskkill')).toHaveLength(0);
  });

  it('stops closing anything once the session ends', async () => {
    const runner = new FakeCommandRunner();
    runner.reply('tasklist', {
      stdout: '"firefox.exe","4210","Console","1","300 K"',
    });
    const browserGuard = new BrowserGuard({ runner, graceMs: 20 });
    const { client } = await boot(new RecordingEnforcer(), {
      healthMs: 40,
      browserGuard,
      stopCode: null,
    });
    await client.request('settings.setStopCode', { code: '2468', kind: 'pin' });
    await startSession(client, 120);
    await new Promise((r) => setTimeout(r, 200));

    runner.clear();
    await new Promise((r) => setTimeout(r, 300));
    expect(runner.matching('taskkill')).toHaveLength(0);
  });
});

describe('recovering from a state the service cannot read', () => {
  it('reports a failed session and offers a way out over the wire', async () => {
    // The worst realistic case: a power cut mid-write, or a half-copied state
    // file. Restrictions from the last run are still on the machine and nothing
    // describes them.
    const { client, daemon: d } = await boot();
    await startSession(client, 30 * MIN);
    await d.stop();
    daemon = null;

    // Corrupt the sealed state the way an interrupted write would.
    const statePath = join(dir, 'state', 'state.json');
    writeFileSync(statePath, '{"schemaVersion":1,"seal":"nonsense"', 'utf8');

    const enforcer = new RecordingEnforcer();
    const revived = new Daemon({
      dataDir: dir,
      endpoint: freshEndpoint(),
      keyStore: testKeyStore(),
      enforcer,
      tickMs: 1_000,
    });
    await revived.start();
    daemon = revived;

    const secret = Buffer.from(rawSecretHex(), 'hex');
    const c = new RpcClient({
      endpoint: revived.endpoint,
      secret,
      connectTimeoutMs: 3_000,
    });
    clients.push(c);
    await c.connect();

    const state = await c.request('state.get', undefined);
    expect(state.sessionState).toBe('failed');
    expect(state.protection).toBe('unknown');

    // R1: the way out is reachable, and it actually undoes what was applied.
    await expect(c.request('session.recover', undefined)).resolves.toBeNull();
    expect(enforcer.calls).toContain('restore');
    await expect(c.request('state.get', undefined)).resolves.toMatchObject({
      sessionState: 'idle',
    });
  });
});

// ── profiles, schedules and the scheduler ───────────────────────────────────

const HOUR = 60;
/** Local wall-clock instant. Schedules are written in local time. */
const localAt = (y: number, m: number, d: number, h: number, min = 0): number =>
  new Date(y, m - 1, d, h, min).getTime();

const scheduleRule = (over: Partial<ScheduleRule> = {}): ScheduleRule => ({
  id: 'sch-1',
  enabled: true,
  profileId: 'builtin-study',
  daysOfWeek: [1, 2, 3, 4, 5],
  startMinuteOfDay: 9 * HOUR,
  endMinuteOfDay: 12 * HOUR,
  date: null,
  label: 'Morning study',
  ...over,
});

describe('profiles', () => {
  it('saves and lists a new one', async () => {
    const { client } = await boot();
    const [study] = await client.request('profiles.list', undefined);
    const mine: Profile = {
      ...(study as Profile),
      id: 'mine',
      name: 'My rules',
      builtIn: false,
    };
    await client.request('profiles.save', { profile: mine });

    const after = await client.request('profiles.list', undefined);
    expect(after.map((p) => p.id)).toContain('mine');
  });

  it('refuses to save a profile whose policy would not be valid to run', async () => {
    // Otherwise the failure moves from "you cannot save this" to "you cannot
    // focus", which is a much worse moment to discover it.
    const { client } = await boot();
    const [study] = await client.request('profiles.list', undefined);
    const broken: Profile = {
      ...(study as Profile),
      id: 'broken',
      policy: {
        ...(study as Profile).policy,
        // An allow-by-default website list under a strict lockdown: coherent as
        // data, incoherent as a thing to enforce. It replaces a 99,999-second
        // emergency hold, which used to be this file's example of a policy that
        // parses and cannot be run.
        lockdown: 'strict',
        websites: {
          ...(study as Profile).policy.websites,
          deny: ['not a domain'],
        },
      },
    };
    await expect(
      client.request('profiles.save', { profile: broken }),
    ).rejects.toMatchObject({ code: 'E_INVALID_POLICY' });
  });

  it('will not let a saved profile claim to be built in', async () => {
    const { client } = await boot();
    const [study] = await client.request('profiles.list', undefined);
    await client.request('profiles.save', {
      profile: { ...(study as Profile), id: 'pretender', builtIn: true },
    });
    const saved = (await client.request('profiles.list', undefined)).find(
      (p) => p.id === 'pretender',
    );
    expect(saved?.builtIn).toBe(false);
    // And therefore deletable, which is the property `builtIn` actually controls.
    await expect(
      client.request('profiles.delete', { id: 'pretender' }),
    ).resolves.not.toThrow();
    expect(
      (await client.request('profiles.list', undefined)).find(
        (p) => p.id === 'pretender',
      ),
    ).toBeUndefined();
  });

  it('refuses to delete a built-in, so the list is never empty', async () => {
    const { client } = await boot();
    await expect(
      client.request('profiles.delete', { id: 'builtin-study' }),
    ).rejects.toMatchObject({ code: 'E_BUILTIN_PROFILE' });
  });

  it('disables the schedules of a profile it deletes', async () => {
    // A schedule pointing at nothing would open its window, find no profile, and
    // log a warning every fifteen seconds. Disabled rather than deleted, so the
    // user can repoint it.
    const { client } = await boot();
    const [study] = await client.request('profiles.list', undefined);
    await client.request('profiles.save', {
      profile: { ...(study as Profile), id: 'temp', name: 'Temp' },
    });
    await client.request('schedules.save', {
      rule: scheduleRule({ profileId: 'temp' }),
    });

    await client.request('profiles.delete', { id: 'temp' });
    const rules = await client.request('schedules.list', undefined);
    expect(rules[0]?.enabled).toBe(false);
  });

  it('keeps everything across a restart', async () => {
    const endpoint = freshEndpoint();
    const first = await boot(new RecordingEnforcer(), { endpoint });
    const [study] = await first.client.request('profiles.list', undefined);
    await first.client.request('profiles.save', {
      profile: { ...(study as Profile), id: 'mine', name: 'My rules' },
    });
    await first.client.request('schedules.save', { rule: scheduleRule() });
    await first.daemon.stop();

    const second = await boot(new RecordingEnforcer(), { endpoint });
    const profiles = await second.client.request('profiles.list', undefined);
    expect(profiles.find((p) => p.id === 'mine')?.name).toBe('My rules');
    expect(await second.client.request('schedules.list', undefined)).toHaveLength(1);
  });
});

describe('schedules', () => {
  it('refuses a rule that could never fire', async () => {
    const { client } = await boot();
    await expect(
      client.request('schedules.save', {
        rule: scheduleRule({ endMinuteOfDay: 9 * HOUR }),
      }),
    ).rejects.toMatchObject({ code: 'E_INVALID_SCHEDULE' });
  });

  it('starts a session when its window opens, with nothing else running', async () => {
    // The whole point of the scheduler living in the core: this happens with no
    // interface open, no user present, and no client connected. Design rule R8.
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 8, 59));
    const {
      client,
      daemon: d,
      enforcer,
    } = await boot(new RecordingEnforcer(), {
      wallClock,
    });
    await client.request('schedules.save', { rule: scheduleRule() });

    await d.runScheduleNow();
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');

    wallClock.jumpTo(localAt(2026, 9, 7, 9, 0));
    await d.runScheduleNow();

    const state = await client.request('state.get', undefined);
    expect(state.sessionState).toBe('locked');
    expect(state.snapshot?.profileName).toBe('Study');
    expect(state.snapshot?.durationMs).toBe(3 * HOUR * MIN);
    expect(enforcer.applied).toBe(true);
  });

  it('starts late with what is left of a block it slept through', async () => {
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 11, 30));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), { wallClock });
    await client.request('schedules.save', { rule: scheduleRule() });
    await d.runScheduleNow();

    expect((await client.request('state.get', undefined)).snapshot?.durationMs).toBe(
      30 * MIN,
    );
  });

  it('says it started the session itself — the event behind the notification', async () => {
    // A scheduled session's snapshot carries an `instant` origin like any
    // other, so without this event nothing could tell it was not started by hand.
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 9, 0));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), { wallClock });
    const events: CoreEvent[] = [];
    client.subscribe((e) => events.push(e));
    await client.request('schedules.save', { rule: scheduleRule() });
    await d.runScheduleNow();
    await new Promise((r) => setTimeout(r, 100));

    const started = events.find((e) => e.type === 'autostarted');
    expect(started).toMatchObject({
      type: 'autostarted',
      trigger: 'schedule',
      profileName: 'Study',
      label: 'Morning study',
      endsAtWallClock: localAt(2026, 9, 7, 12, 0),
    });
  });

  it('skips a block with almost nothing left, and says so', async () => {
    const logs: string[] = [];
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 11, 58));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      wallClock,
      onLog: (_level, message) => logs.push(message),
    });
    await client.request('schedules.save', { rule: scheduleRule() });
    await d.runScheduleNow();

    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
    expect(logs.join('\n')).toMatch(/skipped/);
  });

  it('does not start a block when no stop code is set, and names the reason', async () => {
    /*
     * Nobody is at the keyboard when a scheduled block fires, which is exactly
     * why this must not start: a session whose only exit is the 48-hour reset,
     * begun while the user was elsewhere, is the worst version of the thing
     * design rule R1 is about — two days of somebody's machine, spent on a
     * session they never agreed to.
     */
    const logs: string[] = [];
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 9, 0));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      wallClock,
      stopCode: null,
      onLog: (_level, message) => logs.push(message),
    });
    await client.request('schedules.save', { rule: scheduleRule() });
    await d.runScheduleNow();

    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
    const said = logs.join('\n');
    expect(said).toMatch(/no stop code is set/);
    // Not a generic failure: the user has to know what to go and do.
    expect(said).toMatch(/Settings/);
    expect(said).toMatch(/skipped for its window/);
  });

  it('fires normally once a stop code exists', async () => {
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 9, 0));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), { wallClock });
    await client.request('schedules.save', { rule: scheduleRule() });
    await d.runScheduleNow();
    expect((await client.request('state.get', undefined)).sessionState).toBe('locked');
  });

  it('does not restart the session for the rest of the window', async () => {
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 9, 0));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), { wallClock });
    await client.request('schedules.save', { rule: scheduleRule() });
    await d.runScheduleNow();
    const started = (await client.request('state.get', undefined)).snapshot?.id;

    for (const hour of [9, 10, 11]) {
      wallClock.jumpTo(localAt(2026, 9, 7, hour, 30));
      await d.runScheduleNow();
    }
    expect((await client.request('state.get', undefined)).snapshot?.id).toBe(started);
  });

  it('leaves a session the user chose alone', async () => {
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 9, 0));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), { wallClock });
    await client.request('schedules.save', {
      rule: scheduleRule({ profileId: 'builtin-deep-work' }),
    });
    await startSession(client, 30 * MIN);

    await d.runScheduleNow();
    const state = await client.request('state.get', undefined);
    expect(state.snapshot?.durationMs).toBe(30 * MIN);
  });

  it('warns rather than throwing when a schedule points at nothing', async () => {
    const logs: string[] = [];
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 9, 0));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      wallClock,
      onLog: (_level, message) => logs.push(message),
    });
    await client.request('schedules.save', {
      rule: scheduleRule({ profileId: 'gone' }),
    });
    await d.runScheduleNow();

    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
    expect(logs.join('\n')).toMatch(/no profile/);
  });

  it('remembers a fired block across a restart', async () => {
    // Otherwise restarting the service inside a window would start the block
    // again, which for a crash-looping service is a session that never ends.
    const endpoint = freshEndpoint();
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 9, 0));
    const first = await boot(new RecordingEnforcer(), { endpoint, wallClock });
    await first.client.request('schedules.save', { rule: scheduleRule() });
    await first.daemon.runScheduleNow();
    await first.client.request('stop.submitCode', { code: 'x' }).catch(() => undefined);
    await first.daemon.stop();

    const later = new FakeWallClock(localAt(2026, 9, 7, 10, 0));
    const second = await boot(new RecordingEnforcer(), { endpoint, wallClock: later });
    await second.daemon.runScheduleNow();
    // The session resumed from disk rather than being started a second time: its
    // planned length is still the original three hours.
    expect(
      (await second.client.request('state.get', undefined)).snapshot?.durationMs,
    ).toBe(3 * HOUR * MIN);
  });
});

describe('starting a session at sign-in or on waking (Cold Turkey parity, batch 4)', () => {
  const everyDay: SignInAutostart = {
    enabled: true,
    profileId: 'builtin-study',
    durationMs: 45 * MIN,
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    onWake: false,
  };

  /** A desktop list the test controls, standing in for the Windows process list. */
  const desktops = (initial: readonly number[] = []) => {
    let current: readonly number[] | null = initial;
    return {
      probe: () => Promise.resolve(current),
      set(next: readonly number[] | null) {
        current = next;
      },
    };
  };

  it('keeps the setting, across a restart', async () => {
    const endpoint = freshEndpoint();
    const first = await boot(new RecordingEnforcer(), { endpoint });
    expect(await first.client.request('autostart.get', undefined)).toMatchObject({
      enabled: false,
    });
    await first.client.request('autostart.save', { autostart: everyDay });
    await first.daemon.stop();
    daemon = null;

    const second = await boot(new RecordingEnforcer(), { endpoint });
    expect(await second.client.request('autostart.get', undefined)).toEqual(everyDay);
  });

  it('refuses a setting that could not work, saying why', async () => {
    const { client } = await boot();
    await expect(
      client.request('autostart.save', { autostart: { ...everyDay, daysOfWeek: [] } }),
    ).rejects.toMatchObject({ code: 'E_INVALID_AUTOSTART' });
    await expect(
      client.request('autostart.save', { autostart: { ...everyDay, profileId: 'gone' } }),
    ).rejects.toMatchObject({ code: 'E_INVALID_AUTOSTART' });
    await expect(
      client.request('autostart.save', { autostart: { enabled: true } as never }),
    ).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
  });

  it('starts the chosen session when someone signs in, and says it did', async () => {
    const screen = desktops([]);
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      interactiveSessions: screen.probe,
    });
    const events: CoreEvent[] = [];
    client.subscribe((e) => events.push(e));
    await client.request('autostart.save', { autostart: everyDay });

    await d.runSignInAutostartNow(); // the first look: nobody yet
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');

    screen.set([1]);
    await d.runSignInAutostartNow();
    const state = await client.request('state.get', undefined);
    expect(state.sessionState).toBe('locked');
    expect(state.snapshot?.profileName).toBe('Study');
    expect(state.snapshot?.durationMs).toBe(45 * MIN);

    await new Promise((r) => setTimeout(r, 100));
    expect(events.find((e) => e.type === 'autostarted')).toMatchObject({
      trigger: 'sign-in',
      profileName: 'Study',
      label: '',
    });
  });

  it('does nothing while switched off — not even asking Windows', async () => {
    let asked = 0;
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      interactiveSessions: () => {
        asked++;
        return Promise.resolve([1]);
      },
    });
    await d.runSignInAutostartNow();
    expect(asked).toBe(0);
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
  });

  it('does not read someone already signed in as a sign-in when it is switched on', async () => {
    const screen = desktops([1]);
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      interactiveSessions: screen.probe,
      monotonic: new FakeMonotonicClock(0), // brings a fake uptime of an hour
    });
    await client.request('autostart.save', { autostart: everyDay });
    await d.runSignInAutostartNow();
    await d.runSignInAutostartNow();
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
  });

  it('leaves a running session alone', async () => {
    const screen = desktops([]);
    const logs: string[] = [];
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      interactiveSessions: screen.probe,
      onLog: (_l, m) => logs.push(m),
    });
    await client.request('autostart.save', { autostart: everyDay });
    await d.runSignInAutostartNow();
    const { sessionId } = await startSession(client, 20 * MIN);

    screen.set([1]);
    await d.runSignInAutostartNow();
    const state = await client.request('state.get', undefined);
    expect(state.snapshot?.id).toBe(sessionId);
    expect(state.snapshot?.durationMs).toBe(20 * MIN);
    expect(logs.join('\n')).toMatch(/skipped — a session is already running/);
  });

  it('skips a day that is not one of its days', async () => {
    const screen = desktops([]);
    const wallClock = new FakeWallClock(localAt(2026, 9, 6, 10)); // a Sunday
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      interactiveSessions: screen.probe,
      wallClock,
    });
    await client.request('autostart.save', {
      autostart: { ...everyDay, daysOfWeek: [1, 2, 3, 4, 5] },
    });
    await d.runSignInAutostartNow();
    screen.set([1]);
    await d.runSignInAutostartNow();
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');
  });

  it('starts one on waking only when asked to', async () => {
    const screen = desktops([1]);
    const wallClock = new FakeWallClock(localAt(2026, 9, 7, 10));
    const { client, daemon: d } = await boot(new RecordingEnforcer(), {
      interactiveSessions: screen.probe,
      wallClock,
      monotonic: new FakeMonotonicClock(0),
    });
    await client.request('autostart.save', { autostart: everyDay });
    await d.runSignInAutostartNow();
    wallClock.jumpTo(localAt(2026, 9, 7, 11)); // an hour asleep
    await d.runSignInAutostartNow();
    expect((await client.request('state.get', undefined)).sessionState).toBe('idle');

    await client.request('autostart.save', { autostart: { ...everyDay, onWake: true } });
    await d.runSignInAutostartNow(); // the fresh look after saving
    wallClock.jumpTo(localAt(2026, 9, 7, 13));
    await d.runSignInAutostartNow();
    expect((await client.request('state.get', undefined)).sessionState).toBe('locked');
  });

  it('turns itself off when its profile is deleted', async () => {
    const { client } = await boot();
    const [study] = await client.request('profiles.list', undefined);
    const mine: Profile = {
      ...(study as Profile),
      id: 'mine',
      name: 'Mine',
      builtIn: false,
    };
    await client.request('profiles.save', { profile: mine });
    await client.request('autostart.save', {
      autostart: { ...everyDay, profileId: 'mine' },
    });
    await client.request('profiles.delete', { id: 'mine' });
    expect((await client.request('autostart.get', undefined)).enabled).toBe(false);
  });
});

describe('ranges for the statistics screen (batch 4)', () => {
  it('narrows the history to a range before applying the limit', async () => {
    const { client } = await boot();
    await startSession(client, 30 * MIN);
    await client.request('stop.submitCode', { code: BOOT_STOP_CODE });
    const all = await client.request('history.list', {});
    expect(all).toHaveLength(1);
    const started = all[0]?.startedAtWallClock ?? 0;

    expect(
      await client.request('history.list', {
        sinceWallClock: started,
        untilWallClock: started + 1,
      }),
    ).toHaveLength(1);
    expect(
      await client.request('history.list', { untilWallClock: started }),
    ).toHaveLength(0);
  });

  it('totals any range, and refuses one that ends before it starts', async () => {
    const { client } = await boot();
    await startSession(client, 30 * MIN);
    await client.request('stop.submitCode', { code: BOOT_STOP_CODE });
    const [entry] = await client.request('history.list', {});
    const day = new Date(entry?.startedAtWallClock ?? 0);
    day.setHours(0, 0, 0, 0);
    const from = day.getTime();
    const next = new Date(from);
    next.setDate(next.getDate() + 1);
    const until = next.getTime();

    const range = await client.request('stats.range', {
      fromWallClock: from,
      untilWallClock: until,
    });
    expect(range.sessions).toBe(1);
    expect(range.endedEarly).toBe(1);
    expect(range.byDay).toHaveLength(1);
    expect(range.byProfile[0]?.profileName).toBe('Study');

    await expect(
      client.request('stats.range', { fromWallClock: until, untilWallClock: from }),
    ).rejects.toMatchObject({ code: 'E_BAD_REQUEST' });
  });

  it('starts the week on the day it is asked to', async () => {
    // Sunday 6 Sep 2026: Monday-first it ends the week, Sunday-first it opens one.
    const wallClock = new FakeWallClock(localAt(2026, 9, 6, 10));
    const { client } = await boot(new RecordingEnforcer(), { wallClock });
    await startSession(client, 30 * MIN);
    await client.request('stop.submitCode', { code: BOOT_STOP_CODE });

    // Asked about the week containing Monday the 7th. Monday-first that is the
    // 7th–13th, which leaves Sunday's session out; Sunday-first it is the
    // 6th–12th, which takes it in. Counted by sessions, because a session
    // stopped at once has no focused time to put in a day's bar.
    const monday7 = localAt(2026, 9, 7, 10);
    const mondayFirst = await client.request('stats.weekly', {
      weekStartWallClock: monday7,
    });
    const sundayFirst = await client.request('stats.weekly', {
      weekStartWallClock: monday7,
      firstDayOfWeek: 0,
    });
    expect(mondayFirst.sessions).toBe(0);
    expect(sundayFirst.sessions).toBe(1);
  });
});
