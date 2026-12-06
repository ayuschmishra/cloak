/**
 * Everything a client needs to talk to the Cloak service, and nothing else.
 *
 * This exists to keep design rule R8 out of the honour system. The Electron main
 * process has to reach the service, which means it needs the RPC client, the
 * endpoint name and the location of the shared secret. It must not be able to
 * reach a `Daemon`, a `SessionEngine` or an enforcer — a process that can
 * construct those can start a session, apply enforcement or restore the machine
 * without the service knowing, which is precisely the authority R8 says the
 * interface must not have.
 *
 * So the interface imports `@cloak/core/client` and never `@cloak/core`, and
 * `check-workspace-graph.mjs` fails the build if that ever stops being true.
 * A boundary nobody can accidentally cross beats a boundary everyone agrees to
 * respect.
 */

export { RpcClient, type RpcClientOptions } from './ipc/client.js';
export { defaultEndpoint, endpointFor } from './ipc/transport.js';
export { defaultDataDir } from './keys/key-store.js';
export { readIpcSecret, ipcSecretPath } from './keys/read-secret.js';
/**
 * Where the hosts file is, for a diagnostic that wants to read it.
 *
 * Reading is not enforcing: this is the same constant `scripts/doctor.mjs` would
 * otherwise have retyped, and a diagnostic that names a different path from the
 * one Cloak writes to would be a diagnostic that lies.
 */
export { defaultHostsPath } from './enforce/ports.js';
