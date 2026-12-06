#!/usr/bin/env node
/**
 * What is Cloak actually doing to this machine, right now.
 *
 * Written because the honest answer to "why is that site not blocked?" turned
 * out to be unavailable: the interface said a session was running, the data
 * directory held no session file, and everything after that was inference. A
 * product that changes the machine has to be able to state what it changed and
 * what it did not, from the machine, without anybody reasoning about it.
 *
 * So this reports facts and nothing else. Where it cannot tell, it says it
 * cannot tell rather than filling the gap in.
 *
 *   npm run doctor
 *   npm run doctor -- --data-dir "C:\\ProgramData\\Cloak"
 *
 * It changes nothing, needs no administrator rights for most of what it reads,
 * and says which parts it could not read without them.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? undefined : args[i + 1];
};

const client = await import(
  pathToFileURL(join(ROOT, 'packages', 'core', 'dist', 'client.js')).href
).catch(() => null);
if (client === null) {
  console.error('\nThe core is not built. Run `npx tsc --build` first.\n');
  process.exit(2);
}

const say = (label, value) => console.log(`  ${label.padEnd(26)} ${value}`);
const head = (t) => console.log(`\n${t}\n${'─'.repeat(Math.max(t.length, 40))}`);

// ── which install are we even looking at ─────────────────────────────────────

head('Where Cloak keeps its data');

const devDir = join(ROOT, '.cloak-dev');
const candidates = [
  ['--data-dir', flag('data-dir')],
  ['CLOAK_DATA_DIR', process.env['CLOAK_DATA_DIR']],
  ['development run', existsSync(devDir) ? devDir : undefined],
  ['installed default', client.defaultDataDir()],
].filter(([, v]) => v !== undefined);

for (const [why, dir] of candidates) {
  const marks = [];
  for (const f of [
    'keys/ipc.key',
    'state/config.json',
    'state/state.json',
    'state/journal.log',
    'enforcement.journal',
  ]) {
    if (existsSync(join(dir, ...f.split('/')))) marks.push(f);
  }
  say(
    why,
    `${dir}\n${' '.repeat(29)}${marks.length === 0 ? '(nothing there)' : marks.join(', ')}`,
  );
}

const dataDir = flag('data-dir') ?? process.env['CLOAK_DATA_DIR'] ?? devDir;
console.log(`\n  Reading: ${dataDir}`);

// ── has a session ever run here ──────────────────────────────────────────────

head('Has a session ever run here');

const statePath = join(dataDir, 'state', 'state.json');
const journalPath = join(dataDir, 'state', 'journal.log');
const enforcePath = join(dataDir, 'enforcement.journal');

const fileNote = (p) => {
  if (!existsSync(p)) return 'absent';
  const s = statSync(p);
  return `${String(s.size)} bytes, last written ${s.mtime.toISOString()}`;
};

say('session state', fileNote(statePath));
say('session history', fileNote(journalPath));
say('enforcement journal', fileNote(enforcePath));

if (!existsSync(statePath) && !existsSync(journalPath)) {
  console.log(
    '\n  No session has ever been committed in this directory. A session writes\n' +
      '  state.json the moment it starts, so if the interface showed one running,\n' +
      '  either it was a different data directory or the start was refused.',
  );
}
if (existsSync(journalPath)) {
  const lines = readFileSync(journalPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '');
  say('history lines', String(lines.length));
}
if (!existsSync(enforcePath)) {
  console.log(
    '\n  No enforcement journal: Cloak has never changed the hosts file, the\n' +
      '  firewall or DNS from this directory. It writes that record BEFORE it\n' +
      '  changes anything, so its absence is evidence rather than an assumption.',
  );
} else {
  const entries = readFileSync(enforcePath, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((e) => e !== null);
  const open = new Map();
  for (const e of entries) {
    if (e.op === 'complete') open.delete(e.adapter);
    else open.set(e.adapter, e);
  }
  say('journal entries', String(entries.length));
  say('still outstanding', open.size === 0 ? 'none' : [...open.keys()].join(', '));
}

// ── what the running service says ────────────────────────────────────────────

head('What the running service says');

const endpoint =
  flag('endpoint') ??
  process.env['CLOAK_ENDPOINT'] ??
  (dataDir === devDir
    ? client.endpointFor('cloak-core-dev', dataDir)
    : client.defaultEndpoint());
say('endpoint', endpoint);

const secret = await client.readIpcSecret(dataDir);
if (secret === null) {
  say('service', `no key at ${client.ipcSecretPath(dataDir)} — never started here`);
} else {
  const rpc = new client.RpcClient({
    endpoint,
    secret,
    connectTimeoutMs: 3_000,
    requestTimeoutMs: 5_000,
  });
  try {
    await rpc.connect();
    const state = await rpc.request('state.get', undefined);
    say('service', 'running and answering');
    say('session state', state.sessionState);
    say(
      'protection',
      `${state.protection}${state.protectionDetail === null ? '' : ` — ${state.protectionDetail}`}`,
    );
    say(
      'stop code set',
      state.stopCode.configured ? 'yes' : 'NO — sessions cannot start',
    );
    if (state.snapshot !== null) {
      say('profile', state.snapshot.profileName);
      say('lockdown level', state.snapshot.policy.lockdown);
      say(
        'website allow list',
        String(state.snapshot.policy.websites.allow.length) + ' entries',
      );
      say(
        'website deny list',
        String(state.snapshot.policy.websites.deny.length) + ' entries',
      );
      say('YouTube fortress', state.snapshot.policy.youtube.enabled ? 'on' : 'off');
    }
    const history = await rpc.request('history.list', { limit: 5 });
    say('finished sessions', String(history.length));
    rpc.close();
  } catch (err) {
    say('service', `not answering: ${err instanceof Error ? err.message : String(err)}`);
    rpc.close();
  }
}

// ── what is actually on the machine ──────────────────────────────────────────

head('What is actually on this machine');

// `defaultHostsPath()` answers for Windows, which is the only platform Cloak
// enforces on. Off Windows this is a developer running the diagnostic, and
// pointing at a path that cannot exist would read as a fault rather than as
// "not applicable".
const hostsPath =
  flag('hosts') ??
  (process.platform === 'win32' ? client.defaultHostsPath() : '/etc/hosts');

try {
  const contents = readFileSync(hostsPath, 'utf8');
  const start = contents
    .split('\n')
    .findIndex((l) => l.startsWith('# >>> CLOAK SESSION'));
  if (start === -1) {
    say('hosts file', 'no Cloak block — no websites are blocked by Cloak');
  } else {
    const lines = contents.split('\n').slice(start);
    const end = lines.findIndex((l) => l.startsWith('# <<< CLOAK SESSION'));
    const block = lines.slice(0, end === -1 ? undefined : end + 1);
    const sunk = block.filter((l) => /^\s*0\.0\.0\.0\s/.test(l));
    say('hosts file', `${String(sunk.length)} domains sunk`);
    for (const l of sunk.slice(0, 12)) console.log(`      ${l.trim()}`);
    if (sunk.length > 12) console.log(`      … and ${String(sunk.length - 12)} more`);
  }
} catch (err) {
  say(
    'hosts file',
    `could not read ${hostsPath}: ${err instanceof Error ? err.message : ''}`,
  );
}

if (process.platform === 'win32') {
  const ps = (script) =>
    spawnSync(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { encoding: 'utf8' },
    );

  const rules = ps(
    `@(Get-NetFirewallRule -Group 'Cloak' -ErrorAction SilentlyContinue).Count`,
  );
  say(
    'firewall rules',
    rules.status === 0 ? `${rules.stdout.trim()} in the Cloak group` : 'could not query',
  );

  const profiles = ps(
    `Get-NetFirewallProfile -Profile Domain,Private,Public | ForEach-Object { "$($_.Name)=$($_.DefaultOutboundAction)" }`,
  );
  say(
    'outbound default',
    profiles.status === 0
      ? profiles.stdout.trim().split(/\r?\n/).join('  ')
      : 'could not query',
  );
} else {
  say('firewall', 'not a Windows machine — Cloak writes no rules here');
}

// ── what the layers can and cannot do ────────────────────────────────────────

head('What each layer can actually do');

console.log(`
  hosts file    Blocks whole domains, by name, for every application. It cannot
                see URLs, so it cannot allow one page of a site and block
                another. It cannot express "block everything except these" —
                there is no wildcard to sink.

  firewall      Blocks and allows by PROGRAM, not by destination. It stops other
                applications reaching the network around the hosts file. It does
                NOT give you a website allow list: a browser that is allowed
                through can reach every site on the internet.

  extension     Sees full URLs, so it is the only layer that can do real
                allow-listing and per-page rules. Covers the browsers it is
                installed in and nothing else.

  DNS pin       Stops a browser resolving names over HTTPS to route around the
                hosts file. It does not block anything by itself.

  None of these is bypass-proof. An administrator can edit the hosts file, stop
  the service, or use a browser without the extension. Cloak raises the cost of
  a detour; it does not make one impossible, and it is not trying to.
`);

if (process.platform === 'win32') {
  console.log('  Run this from an administrator terminal to read the firewall.\n');
}
