import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEEP_WORK_POLICY,
  Daemon,
  FakeCommandRunner,
  FakeFileStore,
  FakeMonotonicClock,
  FakeUptimeSource,
  FakeWallClock,
  KeyStore,
  RESET_DURATION_MS,
  RpcClient,
  createWindowsEnforcement,
  endpointFor,
  type WindowsEnforcement,
} from '@cloak/core';

/**
 * PHASE 8 — exit test **10**.
 *
 *   Complete a reset during a locked **maximum** session → the session ends,
 *   `restoreAll()` runs, the stop code is cleared, and the machine is
 *   byte-identical to before the session. This is the R2 check, run through the
 *   new exit.
 *
 * ## Why this is not the same test `daemon.test.ts` already has
 *
 * The service's own suite proves the *bookkeeping* of completion: the session
 * state goes to `idle`, `restore` appears in the enforcer's call log, the stop
 * code reports itself as not configured. It proves that with a
 * `RecordingEnforcer`, which is a list of strings. A list of strings cannot be
 * byte-identical to anything.
 *
 * R2 is a claim about the machine, so this drives the **real Windows
 * enforcement stack** — hosts, firewall, DNS, processes, assembled by the same
 * `createWindowsEnforcement` the service uses in production — over a fake
 * command runner and a fake file store, through a real daemon, over a real
 * socket. Everything is real except the two ports that would touch the
 * operating system, and the clock.
 *
 * ## The one thing that is faked and should worry you
 *
 * `reset.durationMs`. Sitting through 48 hours is not a thing a test can do, so
 * the countdown here is four seconds of injected monotonic time. That seam
 * exists on `DaemonOptions` and nowhere else — not on a policy, not in a
 * settings file, not behind an RPC — because a wait a user could shorten is a
 * wait a user could be *tricked into lengthening*, which design rule R9 forbids.
 * The first test below asserts the shipped default is still 48 hours, so a build
 * that quietly shortened the real thing fails here rather than passing on the
 * strength of its own substitution.
 *
 * ## Why the profile is Deep Work
 *
 * The plan says "maximum", and `DEEP_WORK_POLICY` is the built-in that is
 * `lockdown: 'maximum'`. It matters because the levels do not mutate the same
 * things: maximum is an allowlist, so the hosts file is rewritten wholesale and
 * the firewall's default outbound action is flipped. Running the R2 check at
 * `strict` would leave the biggest mutation Cloak makes untested through this
 * exit.
 */

const HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';

/** A hosts file with a comment, a loopback line and something the user needs. */
const ORIGINAL_HOSTS = [
  '# Copyright (c) 1993-2009 Microsoft Corp.',
  '127.0.0.1       localhost',
  '10.0.0.5        build-server.internal',
].join('\r\n');

const INTERFACES = `
Idx     Met         MTU          State                Name
 12          25        1500  connected     Wi-Fi
`;

/** Four seconds, standing in for two days. See the header. */
const RESET_MS = 4_000;
const STOP_CODE = '8261';

let dir: string;
let daemon: Daemon | null = null;
const clients: RpcClient[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-reset-completes-'));
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await daemon?.stop();
  daemon = null;
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface Bench {
  readonly client: RpcClient;
  readonly daemon: Daemon;
  readonly runner: FakeCommandRunner;
  readonly files: FakeFileStore;
  readonly enforcement: WindowsEnforcement;
  readonly monotonic: FakeMonotonicClock;
  readonly wall: FakeWallClock;
  /** Time passes with the service up, and the service notices. */
  passTime(ms: number): Promise<void>;
}

/** A Windows machine as it stands before Cloak has ever run on it. */
function freshMachine(): { runner: FakeCommandRunner; files: FakeFileStore } {
  const runner = new FakeCommandRunner();
  const files = new FakeFileStore({ [HOSTS]: ORIGINAL_HOSTS });
  runner.reply('show interfaces', { stdout: INTERFACES });
  runner.reply('show dnsservers', {
    stdout: 'Statically Configured DNS Servers: 10.0.0.1\n',
  });
  runner.reply('Get-NetFirewallProfile', {
    stdout: 'Domain=Block,Allow\r\nPrivate=Block,Allow\r\nPublic=Block,Allow\r\n',
  });
  runner.reply('Get-NetFirewallRule', { stdout: 'CLOAK_RULE_COUNT=17\r\n' });
  runner.reply('reg query', {
    stdout: '    DnsOverHttpsMode    REG_SZ    automatic\r\n',
  });
  runner.reply('where.exe', { stdout: 'C:\\Program Files\\App\\app.exe\n' });
  runner.reply('tasklist', { stdout: '"explorer.exe","1200","Console","1","50 K"' });
  return { runner, files };
}

async function bench(): Promise<Bench> {
  const { runner, files } = freshMachine();
  const enforcement = createWindowsEnforcement({
    dataDir: dir,
    runner,
    files,
    hostsPath: HOSTS,
    endsAtLabel: () => '14:00',
  });
  const monotonic = new FakeMonotonicClock(0);
  const wall = new FakeWallClock(1_700_000_000_000);

  const d = new Daemon({
    dataDir: dir,
    endpoint: endpointFor(`cloak-reset-completes-${randomBytes(6).toString('hex')}`, dir),
    // No real DPAPI round trip here — that is `key-store.test.ts`'s job, not
    // this R2 check's.
    keyStore: new KeyStore(join(dir, 'keys'), { platform: 'linux' }),
    enforcer: enforcement.enforcer,
    tickMs: 50,
    // Effectively off. A health tick verifies the machine against the fake
    // runner, and an unhealthy verdict sends a locked session to `failed` — a
    // different exit test's subject, and here it would decide the result of this
    // one for reasons that have nothing to do with the reset.
    healthMs: 3_600_000,
    bridge: false,
    monotonic,
    wallClock: wall,
    uptime: new FakeUptimeSource(3600),
    reset: { durationMs: RESET_MS },
  });
  await d.start();
  daemon = d;

  const secret = Buffer.from(
    readFileSync(join(dir, 'keys', 'ipc.key'), 'utf8')
      .trim()
      .replace(/^CLOAKKEY1:plain:/, ''),
    'hex',
  );
  const client = new RpcClient({
    endpoint: d.endpoint,
    secret,
    connectTimeoutMs: 3_000,
    requestTimeoutMs: 3_000,
  });
  clients.push(client);
  await client.connect();
  await client.request('settings.setStopCode', { code: STOP_CODE, kind: 'pin' });

  return {
    client,
    daemon: d,
    runner,
    files,
    enforcement,
    monotonic,
    wall,
    async passTime(ms: number): Promise<void> {
      // Both clocks together. Moving one and not the other is a clock anomaly,
      // which is a different test's subject; here it would be noise.
      monotonic.advance(ms);
      wall.advance(ms);
      await d.tickNow();
    },
  };
}

const DEEP_WORK_PROFILE_ID = 'builtin-deep-work';

const startMaximumSession = (client: RpcClient) =>
  client.request('session.start', {
    profileId: DEEP_WORK_PROFILE_ID,
    policy: DEEP_WORK_POLICY,
    origin: { kind: 'instant', durationMs: 4 * 60 * 60 * 1000 },
  });

/**
 * The last thing written to any setting matching `needle`.
 *
 * R2 is a claim about the state the machine is *left* in, and everything except
 * the hosts file is changed by running a command rather than by writing a value
 * somewhere readable. So the value a setting now holds is the value of the last
 * command that touched it — which is why this reads the log backwards rather
 * than comparing the whole log against an empty one. A machine that was found
 * with DNS on 10.0.0.1 and put back to 10.0.0.1 has a *longer* command history
 * than one nothing ever touched, and identical settings; only the second is the
 * claim R2 makes.
 */
function lastTouching(b: Bench, needle: string): string {
  const log = b.runner.commandLines();
  for (let i = log.length - 1; i >= 0; i--) {
    const line = log[i];
    if (line !== undefined && line.includes(needle)) return line;
  }
  return '(never touched)';
}

describe('the substitution this file depends on', () => {
  it('has not shortened the real countdown', () => {
    // Read from the package, not from the plan. Everything below runs against a
    // four-second reset, so this is the only assertion in the file that can
    // catch a 48 that became a 4 — or a 4 that was left in a release build.
    expect(RESET_DURATION_MS).toBe(48 * 60 * 60 * 1000);
    expect(RESET_MS).toBeLessThan(RESET_DURATION_MS);
  });
});

describe('exit test 10 — the reset gives a maximum session back intact', () => {
  it('leaves the hosts file byte-identical', async () => {
    const b = await bench();
    await startMaximumSession(b.client);

    // Proof the test is testing something. A maximum policy is an allowlist, so
    // the file should be unrecognisable at this point; an assertion that it was
    // restored means nothing if it was never changed.
    expect(b.files.read(HOSTS)).not.toBe(ORIGINAL_HOSTS);

    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    expect(b.files.read(HOSTS)).toBe(ORIGINAL_HOSTS);
  });

  it('leaves every setting it touched at the value it found there', async () => {
    const b = await bench();
    await startMaximumSession(b.client);
    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    // Each line is one thing a maximum policy changes, against the value the
    // fake machine was found with in `freshMachine()`. The hosts file is
    // checked byte for byte in its own test above; these are the four that are
    // changed by a command rather than by a file.
    expect(lastTouching(b, 'set dnsservers name=Wi-Fi')).toContain('address=10.0.0.1');
    expect(lastTouching(b, 'Set-NetFirewallProfile')).toContain(
      '-DefaultOutboundAction Allow',
    );
    expect(lastTouching(b, 'Policies\\Google\\Chrome')).toContain('/d automatic');
    expect(lastTouching(b, 'Policies\\Microsoft\\Edge')).toContain('/d automatic');
    expect(lastTouching(b, 'Policies\\BraveSoftware\\Brave')).toContain('/d automatic');
    // Firefox had no value at all on this machine, so putting it back means
    // *deleting* it rather than writing a default. "Did not exist" being a
    // distinct state from "existed and was off" is the distinction the DNS
    // adapter learned the hard way, and restoring a value the user never had is
    // still a machine that was changed.
    expect(lastTouching(b, 'Mozilla\\Firefox')).toContain('reg delete');
  });

  it('puts DNS back to the exact servers the adapter had', async () => {
    const b = await bench();
    await startMaximumSession(b.client);
    b.runner.clear();

    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    // The recorded value, not a default and not "clear it". Restoring DNS by
    // setting it to DHCP is the mistake this adapter already made once, and it
    // silently breaks a machine on a static corporate network.
    expect(b.runner.matching('name=Wi-Fi source=static address=10.0.0.1')).toHaveLength(
      1,
    );
  });

  it('puts the firewall default outbound action back', async () => {
    const b = await bench();
    await startMaximumSession(b.client);
    b.runner.clear();

    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    const restored = b.runner.matching('Set-NetFirewallProfile')[0] ?? '';
    expect(restored).toContain('-DefaultOutboundAction Allow');
  });

  it('empties the journal, so nothing is left outstanding to undo', async () => {
    // The journal is the record of "this mutation has not been reversed yet". A
    // completed reset that left entries in it would mean the next service start
    // tried to restore a machine that was already restored — and worse, that
    // the reset had reported success while owing the user work.
    const b = await bench();
    await startMaximumSession(b.client);
    expect(b.enforcement.journal.outstanding().length).toBeGreaterThan(0);

    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    expect(b.enforcement.journal.outstanding()).toEqual([]);
  });

  it('ends the session, spends the countdown and clears the stop code', async () => {
    const b = await bench();
    await startMaximumSession(b.client);
    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    const state = await b.client.request('state.get', undefined);
    expect(state.sessionState).toBe('idle');
    // Cleared, because the code is the thing that was forgotten. Handing the
    // machine back locked behind it would be handing back nothing.
    expect(state.stopCode.configured).toBe(false);
    // Spent, not sitting at `complete`. A countdown left finished would let the
    // *next* session be ended instantly by a wait already served.
    expect(state.reset.kind).toBe('not-started');
  });

  it('journals the ended session as an early exit rather than losing it', async () => {
    // A reset is not an uninstall. The user's record of the session they ended
    // this way survives, which is also what makes the history screen's "ended
    // early" row true.
    const b = await bench();
    const profiles = await b.client.request('profiles.list', undefined);
    const deepWork = profiles.find((p) => p.id === DEEP_WORK_PROFILE_ID);

    await startMaximumSession(b.client);
    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    const history = await b.client.request('history.list', {});
    expect(history).toHaveLength(1);
    // `cancelled`, which is what the history screen renders as "ended early".
    // Not a new outcome of its own: a user who waited two days to get out does
    // not need their own journal to point at it.
    expect(history[0]?.outcome).toBe('cancelled');
    expect(history[0]?.profileName).toBe(deepWork?.name);
  });

  it('keeps the profiles and schedules it was never asked to remove', async () => {
    // "Reset" names the session and the stop code, and nothing else. Somebody
    // reading the word without the plan beside them would reasonably wire this
    // up to wipe the data directory, and the user would lose every profile they
    // had built in order to get out of one session.
    const b = await bench();
    const before = await b.client.request('profiles.list', undefined);
    expect(before.length).toBeGreaterThan(0);

    await startMaximumSession(b.client);
    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    await expect(b.client.request('profiles.list', undefined)).resolves.toEqual(before);
  });

  it('can start a new session afterwards, once a new code is set', async () => {
    /*
     * The end of the story, and the reason "clear the stop code" is not the same
     * thing as "break the product".
     *
     * A session cannot start without a code (`SessionEngine.start` refuses), so
     * immediately after a reset the machine is deliberately in a state where the
     * everyday door has to be rebuilt before it can be used. That is the honest
     * consequence of the exit rather than a bug, and it is why the interface says
     * so in the toast it raises — but it is only tolerable if setting a new code
     * actually works.
     */
    const b = await bench();
    await startMaximumSession(b.client);
    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS);

    await expect(startMaximumSession(b.client)).rejects.toMatchObject({
      code: 'E_STOP_CODE_REQUIRED',
    });

    await b.client.request('settings.setStopCode', { code: '4417', kind: 'pin' });
    const restarted = await startMaximumSession(b.client);
    expect(restarted.sessionId.length).toBeGreaterThan(0);
  });
});

describe('the reset is not a way to weaken a session early', () => {
  it('holds every restriction in place for the whole countdown', async () => {
    /*
     * The complement of everything above, and the half a reader should be most
     * suspicious of. All the tests in this file assert that the machine comes
     * back — none of them, on their own, would notice if it came back *at the
     * moment the countdown started*.
     *
     * That would be the worst possible bug in this feature: an exit that
     * announces a two-day wait and quietly lifts enforcement immediately.
     */
    const b = await bench();
    await startMaximumSession(b.client);
    const locked = b.files.read(HOSTS);

    await b.client.request('reset.start', undefined);
    await b.passTime(RESET_MS / 2);

    expect(b.files.read(HOSTS)).toBe(locked);
    expect(b.enforcement.journal.outstanding().length).toBeGreaterThan(0);
    const state = await b.client.request('state.get', undefined);
    expect(state.sessionState).toBe('locked');
    expect(state.stopCode.configured).toBe(true);
  });
});
