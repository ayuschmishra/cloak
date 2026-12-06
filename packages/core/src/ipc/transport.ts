import type { Socket } from 'node:net';

/**
 * Message transport.
 *
 * Named pipes on Windows, unix sockets everywhere else. Both are `net.Socket`
 * underneath, so the framing and protocol above this line are identical — which
 * is what lets the whole IPC layer be tested on Linux and shipped on Windows.
 */

/** One newline-delimited JSON message. */
export type Frame = Record<string, unknown>;

/** Refuse to buffer more than this from a single peer before hanging up. */
export const MAX_FRAME_BYTES = 1024 * 1024;

export class FrameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrameError';
  }
}

/**
 * Splits a byte stream into JSON frames.
 *
 * NDJSON rather than length prefixes: `JSON.stringify` never emits a raw newline,
 * the wire format stays readable while debugging, and a desynchronised stream
 * resynchronises at the next newline instead of reading a bogus length and
 * waiting forever.
 */
export class FrameReader {
  #buffer = '';
  readonly #onFrame: (frame: Frame) => void;
  readonly #onError: (err: FrameError) => void;

  constructor(onFrame: (frame: Frame) => void, onError: (err: FrameError) => void) {
    this.#onFrame = onFrame;
    this.#onError = onError;
  }

  push(chunk: string): void {
    this.#buffer += chunk;

    if (this.#buffer.length > MAX_FRAME_BYTES) {
      this.#buffer = '';
      // A peer that sends a megabyte without a newline is either broken or
      // trying to exhaust memory. Neither deserves the benefit of the doubt.
      this.#onError(new FrameError('frame exceeded the maximum size'));
      return;
    }

    let index = this.#buffer.indexOf('\n');
    while (index !== -1) {
      const line = this.#buffer.slice(0, index);
      this.#buffer = this.#buffer.slice(index + 1);
      if (line.trim() !== '') this.#handleLine(line);
      index = this.#buffer.indexOf('\n');
    }
  }

  #handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.#onError(new FrameError('frame was not valid JSON'));
      return;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.#onError(new FrameError('frame was not a JSON object'));
      return;
    }
    this.#onFrame(parsed as Frame);
  }
}

export function writeFrame(socket: Socket, frame: Frame): void {
  socket.write(`${JSON.stringify(frame)}\n`);
}

/**
 * An address to listen on, named for one instance of the service.
 *
 * The two platforms are not variations on a theme — they are different kinds of
 * object, and this is the only place that knows it:
 *
 *  - **Windows has no filesystem sockets.** `net.listen(path)` treats its
 *    argument as a *named pipe name*, and anything that is not `\\.\pipe\…`
 *    fails with `EACCES`. The installer restricts that pipe's ACL to
 *    Administrators and LocalSystem.
 *  - **Everywhere else**, a unix socket in a caller-supplied directory.
 *
 * Duplicating that decision is how the first Windows run of the phase 3 gate
 * produced 66 failures: the tests built `<tmpdir>/core.sock` themselves, which is
 * a perfectly good socket path on Linux and a permission error on Windows. Every
 * caller that needs an endpoint — the service, the tests, the real-process check —
 * goes through here.
 */
export function endpointFor(instance: string, runtimeDir?: string): string {
  if (process.platform === 'win32') return `\\\\.\\pipe\\${instance}`;
  return `${runtimeDir ?? '/tmp'}/${instance}.sock`;
}

/** The address the shipped service listens on. */
export function defaultEndpoint(runtimeDir?: string): string {
  return endpointFor('cloak-core', runtimeDir);
}
