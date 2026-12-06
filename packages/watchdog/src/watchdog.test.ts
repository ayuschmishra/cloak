import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { Supervisor, type SupervisorState } from './supervisor.js';
import { HeartbeatMonitor } from './heartbeat.js';

/** A child process that never really existed, so the tests stay instant. */
class FakeChild extends EventEmitter {
  readonly pid = Math.floor(Math.random() * 10_000);
  killed = false;
  kill(): boolean {
    this.killed = true;
    return true;
  }
  die(reason: { code?: number; signal?: string } = { code: 1 }): void {
    this.emit('exit', reason.code ?? null, reason.signal ?? null);
  }
}

function harness() {
  let now = 0;
  const children: FakeChild[] = [];
  const timers: { fn: () => void; at: number }[] = [];
  const states: SupervisorState[] = [];

  const sup = new Supervisor({
    name: 'core',
    command: 'cloak-core',
    args: [],
    baseBackoffMs: 100,
    maxBackoffMs: 2_000,
    maxRestarts: 3,
    crashWindowMs: 10_000,
    healthyAfterMs: 5_000,
    now: () => now,
    setTimer: (fn, ms) => {
      timers.push({ fn, at: now + ms });
      return timers.length - 1;
    },
    clearTimer: () => undefined,
    onStateChange: (s) => states.push(s),
    spawnFn: () => {
      const c = new FakeChild();
      children.push(c);
      return c as unknown as ChildProcess;
    },
  });

  /**
   * Runs any timer that is due, and LEAVES the rest pending.
   *
   * The first version spliced every timer out and then filtered — silently
   * discarding anything not yet due, so a backoff longer than the step being
   * advanced simply vanished and the restart never happened.
   */
  const advance = (ms: number): void => {
    now += ms;
    const due: { fn: () => void; at: number }[] = [];
    for (let i = timers.length - 1; i >= 0; i--) {
      const timer = timers[i];
      if (timer !== undefined && timer.at <= now) {
        timers.splice(i, 1);
        due.unshift(timer);
      }
    }
    for (const t of due) t.fn();
  };

  return { sup, children, states, advance, setNow: (v: number) => (now = v) };
}

describe('supervisor', () => {
  it('starts the process and reports it running', () => {
    const { sup, children } = harness();
    sup.start();
    expect(sup.running).toBe(true);
    expect(children).toHaveLength(1);
  });

  it('restarts the process when it dies unexpectedly', () => {
    const { sup, children, advance } = harness();
    sup.start();
    children[0]!.die({ signal: 'SIGKILL' });
    expect(sup.state).toBe('restarting');

    advance(100);
    expect(children).toHaveLength(2);
    expect(sup.running).toBe(true);
    expect(sup.restarts[0]?.reason).toContain('SIGKILL');
  });

  it('backs off further on each consecutive failure', () => {
    const { sup, children, advance } = harness();
    sup.start();

    children[0]!.die();
    advance(100); // first backoff
    expect(children).toHaveLength(2);

    children[1]!.die();
    advance(100); // not yet — this one waits 200ms
    expect(children).toHaveLength(2);
    advance(100);
    expect(children).toHaveLength(3);
  });

  it('trips the breaker rather than spinning forever', () => {
    // A crash-on-startup bug must not become a process that pegs a core and
    // fills the disk. Giving up is loud, not silent.
    const { sup, children, advance } = harness();
    sup.start();
    for (let i = 0; i < 6; i++) {
      children.at(-1)?.die();
      advance(2_000);
    }
    expect(sup.state).toBe('crash-looping');
    const countAtTrip = children.length;
    advance(60_000);
    expect(children).toHaveLength(countAtTrip);
  });

  it('a long healthy run resets the backoff', () => {
    const { sup, children, advance } = harness();
    sup.start();
    children[0]!.die();
    advance(100);

    // Second instance runs well past the healthy threshold before dying.
    advance(10_000);
    children[1]!.die();
    // Backoff is back to the base delay, not doubled.
    advance(100);
    expect(children).toHaveLength(3);
  });

  it('a deliberate stop is not a failure and does not restart', () => {
    const { sup, children, advance } = harness();
    sup.start();
    sup.stop();
    children[0]!.die();
    advance(10_000);
    expect(children).toHaveLength(1);
    expect(sup.state).toBe('stopped');
  });

  it('can be reset after a human deals with the problem', () => {
    const { sup, children, advance } = harness();
    sup.start();
    for (let i = 0; i < 6; i++) {
      children.at(-1)?.die();
      advance(2_000);
    }
    expect(sup.state).toBe('crash-looping');
    sup.reset();
    sup.start();
    expect(sup.running).toBe(true);
  });
});

describe('heartbeat', () => {
  function beatHarness(missesAllowed = 3) {
    let now = 0;
    const lost: number[] = [];
    const returned: number[] = [];
    const monitor = new HeartbeatMonitor({
      intervalMs: 1_000,
      missesAllowed,
      now: () => now,
      onPeerLost: () => lost.push(now),
      onPeerReturned: () => returned.push(now),
    });
    return { monitor, lost, returned, advance: (ms: number) => (now += ms) };
  }

  it('tolerates a missed beat — a busy machine is not a dead one', () => {
    const { monitor, lost, advance } = beatHarness();
    advance(1_500);
    monitor.check();
    expect(lost).toHaveLength(0);
    expect(monitor.peerAlive).toBe(true);
  });

  it('declares the peer lost after several consecutive misses', () => {
    const { monitor, lost, advance } = beatHarness();
    advance(3_100);
    monitor.check();
    expect(lost).toHaveLength(1);
    expect(monitor.peerAlive).toBe(false);
  });

  it('reports the loss once, not on every check', () => {
    const { monitor, lost, advance } = beatHarness();
    advance(5_000);
    monitor.check();
    monitor.check();
    monitor.check();
    expect(lost).toHaveLength(1);
  });

  it('notices when the peer comes back', () => {
    const { monitor, lost, returned, advance } = beatHarness();
    advance(5_000);
    monitor.check();
    monitor.beat();
    expect(returned).toHaveLength(1);
    expect(monitor.peerAlive).toBe(true);
    expect(lost).toHaveLength(1);
  });

  it('forgives the gap left by a suspend', () => {
    // A laptop that slept three hours produces one enormous silence that is not
    // a crash. Killing a healthy core every time the lid opens would be absurd.
    const { monitor, lost, advance } = beatHarness();
    advance(3 * 60 * 60_000);
    monitor.forgiveGap();
    monitor.check();
    expect(lost).toHaveLength(0);
  });

  it('reports how long the peer has been silent', () => {
    const { monitor, advance } = beatHarness();
    advance(2_500);
    expect(monitor.silentForMs).toBe(2_500);
  });
});

describe('the supervisor when spawning itself goes wrong', () => {
  function withLogs() {
    let now = 0;
    const children: FakeChild[] = [];
    const timers: { fn: () => void; at: number }[] = [];
    const logs: string[] = [];
    const sup = new Supervisor({
      name: 'core',
      command: 'cloak-core',
      args: [],
      baseBackoffMs: 100,
      now: () => now,
      setTimer: (fn, ms) => {
        timers.push({ fn, at: now + ms });
        return timers.length - 1;
      },
      clearTimer: () => undefined,
      onLog: (level, message) => logs.push(`${level}: ${message}`),
      spawnFn: () => {
        const c = new FakeChild();
        children.push(c);
        return c as unknown as ChildProcess;
      },
    });
    const advance = (ms: number): void => {
      now += ms;
      for (let i = timers.length - 1; i >= 0; i--) {
        const t = timers[i];
        if (t !== undefined && t.at <= now) {
          timers.splice(i, 1);
          t.fn();
        }
      }
    };
    return { sup, children, logs, advance };
  }

  it('reports which process it is talking about', () => {
    const { sup, logs } = withLogs();
    sup.start();
    expect(logs.some((l) => l.includes('[core]') && l.includes('started'))).toBe(true);
  });

  it('knows the pid of the process it is watching, and forgets it after', () => {
    const { sup, children } = withLogs();
    sup.start();
    expect(sup.pid).toBe(children[0]?.pid);
    sup.stop();
    expect(sup.pid).toBeUndefined();
  });

  it('restarts a process that could not be spawned at all', () => {
    // `spawn` reporting an error rather than an exit is how a missing binary or
    // a denied permission arrives. Treating it as anything other than a failure
    // would leave the service down with the watchdog reporting itself fine.
    const { sup, children, advance } = withLogs();
    sup.start();
    children[0]?.emit('error', new Error('ENOENT'));
    expect(sup.state).toBe('restarting');
    advance(200);
    expect(children).toHaveLength(2);
  });

  it('ignores an error that arrives after a deliberate stop', () => {
    const { sup, children, advance } = withLogs();
    sup.start();
    sup.stop();
    children[0]?.emit('error', new Error('too late'));
    advance(1_000);
    expect(sup.state).toBe('stopped');
    expect(children).toHaveLength(1);
  });

  it('says so when the process was killed rather than exiting', () => {
    // The distinction matters when reading logs after the fact: killed by
    // SIGKILL is somebody's Task Manager, exit code 1 is a crash.
    const { sup, children } = withLogs();
    sup.start();
    children[0]?.die({ signal: 'SIGKILL' });
    expect(sup.restarts.at(-1)?.reason).toContain('SIGKILL');
  });

  it('needs nothing but a command to be usable', () => {
    // Every timing knob has a default. A caller that sets none must still get a
    // supervisor that restarts — this is how the shipped watchdog builds one.
    const spawned: FakeChild[] = [];
    const sup = new Supervisor({
      name: 'core',
      command: 'cloak-core',
      args: [],
      spawnFn: () => {
        const c = new FakeChild();
        spawned.push(c);
        return c as unknown as ChildProcess;
      },
    });
    sup.start();
    expect(sup.running).toBe(true);
    spawned[0]?.die({ code: 1 });
    expect(sup.state).toBe('restarting');
    sup.stop();
  });
});

describe('the heartbeat over a long silence', () => {
  it('keeps reporting the peer lost without repeating itself', () => {
    let now = 0;
    const lost: number[] = [];
    const monitor = new HeartbeatMonitor({
      intervalMs: 1_000,
      missesAllowed: 2,
      now: () => now,
      onPeerLost: () => lost.push(now),
    });

    now = 10_000;
    monitor.check();
    now = 20_000;
    monitor.check();
    expect(lost).toHaveLength(1);

    // And it recovers cleanly rather than staying stuck in the lost state.
    monitor.beat();
    expect(monitor.peerAlive).toBe(true);
    now = 30_000;
    monitor.check();
    expect(lost).toHaveLength(2);
  });
});
