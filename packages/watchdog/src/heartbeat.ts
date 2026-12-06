/**
 * Mutual heartbeat.
 *
 * The core and the watchdog each expect the other to check in. Whichever notices
 * silence first restarts the other, so there is no single process whose death
 * ends a session — design rule R8.
 *
 * The tolerance matters: a missed beat is not a dead process. A machine under
 * load, or coming back from sleep, will skip beats. Restarting on the first miss
 * would mean killing a perfectly healthy service every time the laptop wakes up,
 * so a peer is only declared dead after several consecutive misses.
 */

export interface HeartbeatOptions {
  readonly intervalMs: number;
  /** Consecutive missed beats before the peer is considered gone. */
  readonly missesAllowed?: number | undefined;
  readonly now: () => number;
  readonly onPeerLost: () => void;
  readonly onPeerReturned?: (() => void) | undefined;
}

export class HeartbeatMonitor {
  #lastBeat: number;
  #peerAlive = true;
  #declaredLost = false;

  constructor(private readonly options: HeartbeatOptions) {
    this.#lastBeat = options.now();
  }

  /** The peer checked in. */
  beat(): void {
    this.#lastBeat = this.options.now();
    if (this.#declaredLost) {
      this.#declaredLost = false;
      this.#peerAlive = true;
      this.options.onPeerReturned?.();
    }
    this.#peerAlive = true;
  }

  /** Call on the same interval as the beat; decides whether the peer is gone. */
  check(): void {
    const misses = this.options.missesAllowed ?? 3;
    const silentFor = this.options.now() - this.#lastBeat;
    if (silentFor > this.options.intervalMs * misses) {
      this.#peerAlive = false;
      if (!this.#declaredLost) {
        this.#declaredLost = true;
        this.options.onPeerLost();
      }
    }
  }

  get peerAlive(): boolean {
    return this.#peerAlive;
  }

  get silentForMs(): number {
    return this.options.now() - this.#lastBeat;
  }

  /**
   * Forgives the gap after a suspend.
   *
   * A laptop that slept for three hours produces one enormous silence that is
   * not a crash. The service calls this on resume so the watchdog does not kill
   * a healthy core the moment the lid opens.
   */
  forgiveGap(): void {
    this.#lastBeat = this.options.now();
  }
}
