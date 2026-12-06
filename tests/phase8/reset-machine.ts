import {
  FakeFileStore,
  FakeMonotonicClock,
  FakeUptimeSource,
  FakeWallClock,
  MasterReset,
  defaultResetPath,
  systemBootIdSource,
  type CreditGrant,
  type ResetProgress,
} from '@cloak/core';

/**
 * A Windows machine the phase 8 acceptance tests drive by hand.
 *
 * Shared by `reset-countdown`, `offline-cap` and `reset-durability` because all
 * three describe the same machine being attacked in different ways, and three
 * copies of this would drift apart.
 *
 * Two things here are deliberate and load-bearing:
 *
 *  1. **The boot identity is derived, not dictated.** `systemBootIdSource(wall,
 *     uptime)` is exactly what production uses, so moving the wall clock moves
 *     the derived identity as a side effect. That side effect *is* the attack the
 *     crediting rules have to survive; a fake that let a test set the identity
 *     directly would quietly test nothing.
 *
 *  2. **Whether the service was running is expressed by what the test calls
 *     next** — `tick()` if it was, `restart()` if it was not. There is no flag
 *     for it, because the production code has no flag for it either: it infers
 *     the answer from the witnesses, which is the thing under test.
 */

export const DATA_DIR = 'C:\\ProgramData\\Cloak';
export const RESET_PATH = defaultResetPath(DATA_DIR);
export const STATE_DIR = `${DATA_DIR}\\state`;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** A fixed wall clock, on a minute boundary so bucket arithmetic is readable. */
export const WALL = Date.UTC(2026, 8, 17, 9, 0, 0);

export interface Machine {
  readonly files: FakeFileStore;
  readonly key: Buffer;
  readonly grants: CreditGrant[];
  readonly reset: MasterReset;
  /** Time passes with the machine switched on. */
  upFor(ms: number): void;
  /** The machine is off for `offMs`, boots, and is up `bootedForMs` before the service starts. */
  rebootAfter(offMs: number, bootedForMs?: number): void;
  /** Someone sets the system clock. The machine never goes down. */
  moveClockBy(ms: number): void;
  /** A fresh service process: reads the file and credits the gap. */
  restart(): MasterReset;
  /** The service is killed without warning. Nothing is flushed. */
  kill(): void;
  /** What the machine's derived boot identity is right now. */
  bootId(): string;
  /** Runs the countdown to completion with the service up, in `stepMs` steps. */
  runToCompletion(stepMs?: number): ResetProgress;
}

export function machine(startUptimeSeconds = 3600): Machine {
  const wall = new FakeWallClock(WALL);
  const mono = new FakeMonotonicClock(0);
  const uptime = new FakeUptimeSource(startUptimeSeconds);
  const boot = systemBootIdSource(wall, uptime);
  const files = new FakeFileStore();
  const key = Buffer.alloc(32, 9);
  const grants: CreditGrant[] = [];

  const build = (): MasterReset =>
    new MasterReset({
      files,
      path: RESET_PATH,
      key,
      monotonic: mono,
      wall,
      uptime,
      boot,
      onGrant: (g) => grants.push(g),
    });

  let current = build();

  const upFor = (ms: number): void => {
    wall.advance(ms);
    mono.advance(ms);
    uptime.advance(ms / 1000);
  };

  return {
    files,
    key,
    grants,
    get reset(): MasterReset {
      return current;
    },
    bootId: () => boot.bootId(),
    upFor,
    rebootAfter(offMs: number, bootedForMs = 0): void {
      wall.advance(offMs + bootedForMs);
      mono.advance(offMs + bootedForMs);
      uptime.reboot();
      uptime.advance(bootedForMs / 1000);
    },
    moveClockBy(ms: number): void {
      wall.advance(ms);
    },
    restart(): MasterReset {
      current = build();
      current.load();
      return current;
    },
    kill(): void {
      // A `SIGKILL` loses whatever had not reached the disk. The next process
      // gets only what is in the file, which is the situation being tested.
      current = build();
    },
    runToCompletion(stepMs = HOUR): ResetProgress {
      for (let i = 0; i < 1000; i++) {
        upFor(stepMs);
        const status = current.tick();
        if (status.kind === 'complete') return status.progress;
      }
      throw new Error('the countdown did not complete within 1000 steps');
    },
  };
}

/** The progress of a status that is not allowed to be `not-started`. */
export function progressOf(reset: MasterReset): ResetProgress {
  const status = reset.status();
  if (status.kind === 'not-started') {
    throw new Error(`expected a countdown to exist, got not-started: ${status.reason}`);
  }
  return status.progress;
}
