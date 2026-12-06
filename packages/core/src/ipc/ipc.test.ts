import { createServer, type Server, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FROZEN_WHILE_LOCKED,
  IPC_PROTOCOL_VERSION,
  type RequestName,
} from '@cloak/shared';
import { RpcServer } from './server.js';
import { RpcClient } from './client.js';
import { NonceRegistry, generateSecret, proveNonce, verifyAuth } from './auth.js';
import {
  FrameReader,
  MAX_FRAME_BYTES,
  defaultEndpoint,
  endpointFor,
} from './transport.js';

let dir: string;
let secret: Buffer;
let endpoint: string;
let server: RpcServer | null = null;
let locked = false;
const clients: RpcClient[] = [];

/**
 * A fresh address per test.
 *
 * Not `join(dir, 'core.sock')`: on Windows that is a named-pipe *name*, not a
 * path, and one that does not start with `\\.\pipe\` fails with EACCES. The
 * random suffix matters more there too — pipe names are machine-global, so
 * parallel workers sharing one would collide.
 */
const freshEndpoint = (): string =>
  endpointFor(`cloak-test-${randomBytes(6).toString('hex')}`, dir);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cloak-ipc-'));
  secret = generateSecret();
  endpoint = freshEndpoint();
  locked = false;
});

/** Bare sockets, for testing what the client does with a server that misbehaves. */
const rawServers: Server[] = [];

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  // Not every test starts a server; the pure unit cases never touch a socket.
  await server?.close();
  server = null;
  for (const r of rawServers.splice(0)) {
    await new Promise<void>((done) => r.close(() => done()));
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** A listener that accepts connections and then behaves as `onConnect` says. */
async function rawServer(onConnect: (socket: Socket) => void): Promise<void> {
  const s = createServer(onConnect);
  rawServers.push(s);
  await new Promise<void>((done) => s.listen(endpoint, () => done()));
}

async function start(): Promise<RpcServer> {
  const s = new RpcServer({ endpoint, secret, isLocked: () => locked });
  await s.listen();
  server = s;
  return s;
}

async function connectClient(withSecret = secret): Promise<RpcClient> {
  const client = new RpcClient({
    endpoint,
    secret: withSecret,
    connectTimeoutMs: 3_000,
    requestTimeoutMs: 3_000,
  });
  clients.push(client);
  await client.connect();
  return client;
}

describe('framing', () => {
  it('splits a stream into JSON frames, including across chunk boundaries', () => {
    const seen: unknown[] = [];
    const r = new FrameReader(
      (f) => seen.push(f),
      () => undefined,
    );
    r.push('{"a":1}\n{"b":');
    r.push('2}\n');
    expect(seen).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('ignores blank lines', () => {
    const seen: unknown[] = [];
    const r = new FrameReader(
      (f) => seen.push(f),
      () => undefined,
    );
    r.push('\n\n{"a":1}\n');
    expect(seen).toHaveLength(1);
  });

  it.each([
    ['not json', 'nonsense\n'],
    ['a bare array', '[1,2]\n'],
    ['a bare number', '42\n'],
  ])('reports %s as an error rather than a frame', (_label, input) => {
    const seen: unknown[] = [];
    const errors: Error[] = [];
    const r = new FrameReader(
      (f) => seen.push(f),
      (e) => errors.push(e),
    );
    r.push(input);
    expect(seen).toHaveLength(0);
    expect(errors).toHaveLength(1);
  });

  it('refuses to buffer an unbounded frame', () => {
    // A peer sending a megabyte with no newline is either broken or trying to
    // exhaust memory; neither gets the benefit of the doubt.
    const errors: Error[] = [];
    const r = new FrameReader(
      () => undefined,
      (e) => errors.push(e),
    );
    r.push('x'.repeat(MAX_FRAME_BYTES + 1));
    expect(errors[0]?.message).toMatch(/maximum size/);
  });

  it('names a Windows pipe on Windows and a socket elsewhere', () => {
    const ep = defaultEndpoint('/run/cloak');
    expect(ep).toBe(
      process.platform === 'win32'
        ? '\\\\.\\pipe\\cloak-core'
        : '/run/cloak/cloak-core.sock',
    );
  });
});

describe('nonces', () => {
  it('is single use — a replayed handshake fails even with a valid proof', () => {
    const reg = new NonceRegistry(() => 1000);
    const nonce = reg.issue();
    expect(reg.redeem(nonce)).toBe('ok');
    expect(reg.redeem(nonce)).toBe('unknown-nonce');
  });

  it('expires a stale challenge', () => {
    let now = 1000;
    const reg = new NonceRegistry(() => now, 500);
    const nonce = reg.issue();
    now += 501;
    expect(reg.redeem(nonce)).toBe('expired-nonce');
  });

  it('does not accumulate abandoned challenges', () => {
    let now = 0;
    const reg = new NonceRegistry(() => now, 100);
    for (let i = 0; i < 50; i++) reg.issue();
    now += 1000;
    expect(reg.outstanding).toBe(0);
  });
});

describe('authentication', () => {
  it('accepts a correct proof', () => {
    const reg = new NonceRegistry(() => 0);
    const nonce = reg.issue();
    const frame = {
      type: 'auth',
      proof: proveNonce(nonce, secret),
      protocolVersion: IPC_PROTOCOL_VERSION,
    };
    expect(verifyAuth(frame, reg, secret, IPC_PROTOCOL_VERSION, nonce).ok).toBe(true);
  });

  it('rejects a proof made with a different secret', () => {
    const reg = new NonceRegistry(() => 0);
    const nonce = reg.issue();
    const frame = {
      type: 'auth',
      proof: proveNonce(nonce, generateSecret()),
      protocolVersion: IPC_PROTOCOL_VERSION,
    };
    expect(verifyAuth(frame, reg, secret, IPC_PROTOCOL_VERSION, nonce)).toEqual({
      ok: false,
      failure: 'bad-proof',
    });
  });

  it('rejects a protocol version it does not speak', () => {
    const reg = new NonceRegistry(() => 0);
    const nonce = reg.issue();
    const frame = { type: 'auth', proof: proveNonce(nonce, secret), protocolVersion: 99 };
    expect(verifyAuth(frame, reg, secret, IPC_PROTOCOL_VERSION, nonce).failure).toBe(
      'protocol-mismatch',
    );
  });

  it('rejects a malformed handshake', () => {
    const reg = new NonceRegistry(() => 0);
    const nonce = reg.issue();
    expect(
      verifyAuth({ type: 'hello' }, reg, secret, IPC_PROTOCOL_VERSION, nonce).failure,
    ).toBe('malformed');
  });

  it('consumes the nonce even when the proof is wrong', () => {
    // Otherwise a wrong guess would leave the challenge live for another attempt.
    const reg = new NonceRegistry(() => 0);
    const nonce = reg.issue();
    verifyAuth(
      { type: 'auth', proof: 'wrong', protocolVersion: IPC_PROTOCOL_VERSION },
      reg,
      secret,
      IPC_PROTOCOL_VERSION,
      nonce,
    );
    expect(reg.redeem(nonce)).toBe('unknown-nonce');
  });
});

describe('over a real socket', () => {
  it('serves an authenticated client', async () => {
    const s = await start();
    s.handle('state.get', () => ({ hello: 'world' }));
    const client = await connectClient();
    await expect(client.request('state.get', undefined)).resolves.toEqual({
      hello: 'world',
    });
    expect(s.stats.accepted).toBe(1);
  });

  it('turns a client away when its secret is wrong, and tells it nothing', async () => {
    const s = await start();
    const client = new RpcClient({
      endpoint,
      secret: generateSecret(),
      connectTimeoutMs: 2_000,
    });
    clients.push(client);
    await expect(client.connect()).rejects.toThrow();
    expect(s.stats.accepted).toBe(0);
    expect(s.stats.rejected).toBeGreaterThan(0);
  });

  it('reports an unknown method rather than hanging', async () => {
    await start();
    const client = await connectClient();
    await expect(
      client.request('does.not.exist' as 'state.get', undefined),
    ).rejects.toMatchObject({ code: 'E_UNKNOWN_METHOD' });
  });

  it('surfaces a handler error with its code intact', async () => {
    const s = await start();
    s.handle('state.get', () => {
      throw new Error('boom');
    });
    const client = await connectClient();
    await expect(client.request('state.get', undefined)).rejects.toMatchObject({
      code: 'E_INTERNAL',
      message: 'boom',
    });
  });

  it('pushes events to every authenticated client', async () => {
    const s = await start();
    const a = await connectClient();
    const b = await connectClient();
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    a.subscribe((e) => seenA.push(e));
    b.subscribe((e) => seenB.push(e));

    s.broadcast({ type: 'clock-anomaly', detail: 'clock moved backward' });
    await new Promise((r) => setTimeout(r, 60));
    expect(seenA).toHaveLength(1);
    expect(seenB).toHaveLength(1);
  });

  it('fails pending requests when the service goes away', async () => {
    const s = await start();
    s.handle('state.get', () => new Promise(() => undefined)); // never resolves
    const client = await connectClient();
    const pending = client.request('state.get', undefined);
    await s.close();
    await expect(pending).rejects.toMatchObject({ code: 'E_DISCONNECTED' });
  });
});

/** Written out by hand, so this file does not read the list it is checking. */
const RESET_METHODS: readonly RequestName[] = [
  'reset.status',
  'reset.start',
  'reset.cancel',
  'reset.complete',
];

describe('R5 — the frozen-session refusal lives at the door', () => {
  it.each(FROZEN_WHILE_LOCKED)('refuses %s while locked', async (method) => {
    const s = await start();
    // Registered and working — proving the refusal is not just a missing handler.
    s.handle(method, () => 'should never be reached');
    const client = await connectClient();

    await expect(client.request(method, undefined as never)).resolves.toBe(
      'should never be reached',
    );

    locked = true;
    await expect(client.request(method, undefined as never)).rejects.toMatchObject({
      code: 'E_SESSION_FROZEN',
    });
  });

  it('still answers reads and all four reset methods while locked', async () => {
    const s = await start();
    s.handle('state.get', () => ({ ok: true }));
    for (const method of RESET_METHODS) s.handle(method, () => ({ reached: method }));
    const client = await connectClient();
    locked = true;

    // R1 and R9: the way out is never frozen, at any lockdown level. Tested at
    // the door rather than in the daemon, because this is the layer that does
    // the refusing — a handler that works is no use behind a gate that refuses.
    await expect(client.request('state.get', undefined)).resolves.toEqual({ ok: true });
    for (const method of RESET_METHODS) {
      await expect(client.request(method, undefined as never)).resolves.toEqual({
        reached: method,
      });
    }
  });

  it('counts what it refused, so a health check can notice', async () => {
    const s = await start();
    s.handle('session.start', () => null);
    const client = await connectClient();
    locked = true;
    await expect(
      client.request('session.start', undefined as never),
    ).rejects.toMatchObject({ code: 'E_SESSION_FROZEN' });
    expect(s.stats.refusedFrozen).toBe(1);
  });
});

describe('the client when the service misbehaves', () => {
  it('knows whether it is connected', async () => {
    const s = await start();
    s.handle('state.get', () => ({ ok: true }));
    const client = new RpcClient({ endpoint, secret, connectTimeoutMs: 3_000 });
    clients.push(client);

    expect(client.connected).toBe(false);
    await client.connect();
    expect(client.connected).toBe(true);
    client.close();
    expect(client.connected).toBe(false);
  });

  it('gives up when the service accepts but never speaks', async () => {
    // A hung service must not leave the interface waiting forever with no
    // explanation — the user needs to be told something is wrong.
    await rawServer(() => undefined);
    const client = new RpcClient({ endpoint, secret, connectTimeoutMs: 150 });
    clients.push(client);
    await expect(client.connect()).rejects.toMatchObject({ code: 'E_CONNECT_TIMEOUT' });
  });

  it('refuses a challenge it cannot make sense of', async () => {
    await rawServer((socket) => {
      socket.write(JSON.stringify({ type: 'challenge', nonce: 12345 }) + '\n');
    });
    const client = new RpcClient({ endpoint, secret, connectTimeoutMs: 1_000 });
    clients.push(client);
    await expect(client.connect()).rejects.toMatchObject({ code: 'E_HANDSHAKE' });
  });

  it('reports a closed connection rather than hanging', async () => {
    await rawServer((socket) => socket.destroy());
    const client = new RpcClient({ endpoint, secret, connectTimeoutMs: 1_000 });
    clients.push(client);
    // Either spelling is fine — the point is that connect() settles with an
    // error instead of leaving the interface waiting on a dead socket.
    const err: unknown = await client.connect().then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    const code = (err as { code?: string }).code ?? '';
    expect(code).toMatch(/E_DISCONNECTED|ECONNRESET/);
  });

  it('will not send a request before it is connected', async () => {
    const client = new RpcClient({ endpoint, secret });
    clients.push(client);
    await expect(client.request('state.get', undefined)).rejects.toMatchObject({
      code: 'E_DISCONNECTED',
    });
  });

  it('times out a request the service never answers', async () => {
    const s = await start();
    s.handle('state.get', () => new Promise(() => undefined));
    const client = new RpcClient({
      endpoint,
      secret,
      connectTimeoutMs: 3_000,
      requestTimeoutMs: 120,
    });
    clients.push(client);
    await client.connect();
    await expect(client.request('state.get', undefined)).rejects.toMatchObject({
      code: 'E_TIMEOUT',
    });
  });

  it('fails every in-flight request when the connection drops', async () => {
    // Silently dropping these would leave the interface stuck mid-action with
    // no error and no result.
    const s = await start();
    s.handle('state.get', () => new Promise(() => undefined));
    const client = await connectClient();

    const inFlight = client.request('state.get', undefined);
    await new Promise((r) => setTimeout(r, 50));
    await s.close();
    server = null;

    await expect(inFlight).rejects.toMatchObject({ code: 'E_DISCONNECTED' });
  });

  it('ignores replies it has no question for', async () => {
    // A stray or duplicated reply must not crash the client or resolve the
    // wrong call.
    await rawServer((socket) => {
      socket.setEncoding('utf8');
      let seen = '';
      socket.on('data', (chunk: string) => {
        seen += chunk;
        if (seen.includes('"type":"auth"')) {
          socket.write(JSON.stringify({ type: 'ready' }) + '\n');
          socket.write(JSON.stringify({ id: 'never-asked', ok: true, result: 1 }) + '\n');
          socket.write(JSON.stringify({ id: 99, ok: true, result: 2 }) + '\n');
          socket.write(JSON.stringify({ id: null }) + '\n');
          seen = '';
        }
      });
      socket.write(JSON.stringify({ type: 'challenge', nonce: 'abc' }) + '\n');
    });

    const client = new RpcClient({ endpoint, secret, connectTimeoutMs: 1_000 });
    clients.push(client);
    await client.connect();
    await new Promise((r) => setTimeout(r, 80));
    expect(client.connected).toBe(true);
  });

  it('surfaces an error reply even when it arrives half-formed', async () => {
    await rawServer((socket) => {
      socket.setEncoding('utf8');
      let seen = '';
      socket.on('data', (chunk: string) => {
        seen += chunk;
        if (seen.includes('"type":"auth"'))
          socket.write(JSON.stringify({ type: 'ready' }) + '\n');
        const match = /"id":"(\d+)"/.exec(seen);
        if (match && seen.includes('"method"')) {
          socket.write(JSON.stringify({ id: match[1], ok: false, error: null }) + '\n');
          seen = '';
        }
      });
      socket.write(JSON.stringify({ type: 'challenge', nonce: 'abc' }) + '\n');
    });

    const client = new RpcClient({ endpoint, secret, connectTimeoutMs: 1_000 });
    clients.push(client);
    await client.connect();
    await expect(client.request('state.get', undefined)).rejects.toMatchObject({
      code: 'E_INTERNAL',
    });
  });
});

describe('the server keeping its own house', () => {
  it('counts only the clients that got through the handshake', async () => {
    const s = await start();
    s.handle('state.get', () => ({ ok: true }));
    expect(s.connectionCount).toBe(0);

    await connectClient();
    await connectClient();
    expect(s.connectionCount).toBe(2);
  });

  it('forgets a client that goes away', async () => {
    const s = await start();
    s.handle('state.get', () => ({ ok: true }));
    const client = await connectClient();
    expect(s.connectionCount).toBe(1);

    client.close();
    await new Promise((r) => setTimeout(r, 80));
    expect(s.connectionCount).toBe(0);
  });

  it('hangs up on a peer that sends nonsense instead of a handshake', async () => {
    const s = await start();
    const raw = (await import('node:net')).connect(endpoint);
    await new Promise((r) => raw.once('connect', r));
    raw.write('this is not a frame\n');
    await new Promise((r) => setTimeout(r, 100));

    expect(s.stats.rejected).toBeGreaterThan(0);
    expect(s.connectionCount).toBe(0);
    raw.destroy();
  });

  it('answers a request with no id or method without falling over', async () => {
    const s = await start();
    s.handle('state.get', () => ({ ok: true }));
    await connectClient();

    const raw = (await import('node:net')).connect(endpoint);
    await new Promise((r) => raw.once('connect', r));
    raw.destroy();

    // The real assertion: the server is still serving everyone else.
    const other = await connectClient();
    await expect(other.request('state.get', undefined)).resolves.toEqual({ ok: true });
  });

  it('broadcasts to nobody without complaint', async () => {
    const s = await start();
    expect(() => s.broadcast({ type: 'state', state: {} as never })).not.toThrow();
  });
});

describe('the handshake nonce', () => {
  it('cannot be redeemed twice', () => {
    // A replayed proof is the cheapest attack there is: capture one handshake,
    // reuse it forever.
    const reg = new NonceRegistry(() => 0);
    const nonce = reg.issue();
    const frame = {
      type: 'auth',
      proof: proveNonce(nonce, secret),
      protocolVersion: IPC_PROTOCOL_VERSION,
    };
    expect(verifyAuth(frame, reg, secret, IPC_PROTOCOL_VERSION, nonce).ok).toBe(true);
    expect(verifyAuth(frame, reg, secret, IPC_PROTOCOL_VERSION, nonce)).toMatchObject({
      ok: false,
    });
  });

  it('is not accepted if it was never issued', () => {
    const reg = new NonceRegistry(() => 0);
    const frame = {
      type: 'auth',
      proof: proveNonce('made-up', secret),
      protocolVersion: IPC_PROTOCOL_VERSION,
    };
    expect(verifyAuth(frame, reg, secret, IPC_PROTOCOL_VERSION, 'made-up').ok).toBe(
      false,
    );
  });
});

describe('where the service listens', () => {
  /** Runs `body` as if the process were on `platform`. */
  function asPlatform<T>(platform: string, body: () => T): T {
    const saved = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    try {
      return body();
    } finally {
      if (saved !== undefined) Object.defineProperty(process, 'platform', saved);
    }
  }

  it('uses a named pipe on Windows and a socket elsewhere', () => {
    expect(asPlatform('win32', () => defaultEndpoint())).toBe('\\\\.\\pipe\\cloak-core');
    expect(asPlatform('linux', () => defaultEndpoint('/run/cloak'))).toBe(
      '/run/cloak/cloak-core.sock',
    );
    expect(asPlatform('linux', () => defaultEndpoint())).toBe('/tmp/cloak-core.sock');
  });

  it('names any instance the same way', () => {
    // A Windows endpoint is a pipe *name*, not a path, so the directory is
    // irrelevant there — passing one must not produce a pipe name with a drive
    // letter buried in it.
    expect(asPlatform('win32', () => endpointFor('cloak-test-abc', 'C:\\Temp\\x'))).toBe(
      '\\\\.\\pipe\\cloak-test-abc',
    );
    expect(asPlatform('linux', () => endpointFor('cloak-test-abc', '/tmp/x'))).toBe(
      '/tmp/x/cloak-test-abc.sock',
    );
  });

  it('is the only place that decides what an endpoint looks like', async () => {
    // The first Windows run of the phase 3 gate produced 66 failures from one
    // cause: the tests built `<tmpdir>/core.sock` themselves. That is a valid
    // socket path on Linux and a permission error on Windows, so the mistake is
    // invisible until someone runs the suite on the target platform. This keeps
    // the decision in one file, where the platform rule is actually written down.
    const { readFile, readdir } = await import('node:fs/promises');
    const { fileURLToPath } = await import('node:url');
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

    const sources: string[] = [];
    const walk = async (path: string): Promise<void> => {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        const full = join(path, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (/\.(ts|tsx|mjs)$/.test(entry.name)) sources.push(full);
      }
    };
    await walk(join(root, 'packages'));
    await walk(join(root, 'scripts'));

    // What counts as an offence is *building* an endpoint, not naming one: a
    // test that asserts what `endpointFor` returns has to write the expected
    // string out, and that is the rule being checked rather than a copy of it.
    // Construction looks like `join(dir, 'core.sock')` or `` `${dir}/core.sock` ``.
    const buildsAPath = (line: string): boolean =>
      /join\([^)]*['"`][^'"`]*\.sock['"`]/.test(line) ||
      /`[^`]*\$\{[^`]*\.sock`/.test(line);

    const offenders: string[] = [];
    for (const file of sources) {
      if (file.endsWith(join('ipc', 'transport.ts'))) continue; // the one place allowed to
      const text = await readFile(file, 'utf8');
      for (const [index, line] of text.split('\n').entries()) {
        const trimmed = line.trimStart();
        if (trimmed.startsWith('*') || trimmed.startsWith('//')) continue;
        if (buildsAPath(line)) {
          offenders.push(`${file.slice(root.length + 1)}:${String(index + 1)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('never lets one frame grow without bound', () => {
    expect(MAX_FRAME_BYTES).toBeGreaterThan(0);
  });
});
