/**
 * A monotonic millisecond reading.
 *
 * The IPC layer times nonces and handshakes, which are elapsed-time
 * measurements: they must not expire early or late because someone changed the
 * system clock. Kept separate from the session clock so the transport carries no
 * dependency on the session machinery.
 */
export function monotonicNowMs(): number {
  return Number(process.hrtime.bigint() / 1_000_000n);
}
