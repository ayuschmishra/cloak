import { CloakError } from '@cloak/shared';
import type { CommandRunner } from '../enforce/ports.js';
import { mustSucceed } from '../enforce/ports.js';

/**
 * Wraps Cloak's two on-disk secrets with Windows DPAPI at rest.
 *
 * `KeyStore`'s own doc comment used to call this "a Phase 7 hardening item; it
 * needs a native module" — it does not. The Windows Data Protection API is
 * reachable from a PowerShell one-liner, the same "shell out to PowerShell for
 * a Windows-native security operation" pattern `firewall.ts`/`hardening.ts`
 * already use, so this needed no native addon and no new build toolchain.
 *
 * `DataProtectionScope.LocalMachine`, not `CurrentUser`: the service runs as
 * SYSTEM (a Scheduled Task, not an interactive user session — see
 * `install/scheduled-task.ts`), and `CurrentUser` scope ties the wrapped bytes
 * to a login session that a background SYSTEM process does not have one of.
 * `LocalMachine` scope means any administrator process on this machine can
 * unwrap it — which is the same boundary `KeyStore`'s doc comment already
 * describes the *directory* ACL as drawing, not a weaker one.
 *
 * Written for Windows PowerShell 5.1 specifically, not modern PowerShell —
 * `[Convert]::FromHexString`/`ToHexString` are .NET 5+ APIs that do not exist
 * in the .NET Framework runtime every `powershell` invocation in this codebase
 * already targets. Using them here would pass against `FakeCommandRunner` and
 * fail the first time it ran for real — exactly the class of bug
 * `docs/HANDOFF.md` warns about — so the hex/byte conversion is written as an
 * explicit per-byte loop instead.
 */

/** Single-quotes a value for PowerShell — doubling the quote is its own escape. */
function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

const HEX_TO_BYTES_LOOP =
  '$__bytes = New-Object byte[] ($__hex.Length / 2); ' +
  'for ($__i = 0; $__i -lt $__bytes.Length; $__i++) { ' +
  '$__bytes[$__i] = [Convert]::ToByte($__hex.Substring($__i * 2, 2), 16) }';

const BYTES_TO_HEX_LOOP =
  "$__hex = -join ($__bytes | ForEach-Object { $_.ToString('x2') })";

/** The script that wraps a hex-encoded secret, printing the wrapped blob as base64. */
export function dpapiProtectScript(hex: string): string {
  return [
    'Add-Type -AssemblyName System.Security',
    `$__hex = ${quote(hex)}`,
    HEX_TO_BYTES_LOOP,
    '$__protected = [System.Security.Cryptography.ProtectedData]::Protect(' +
      '$__bytes, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
    'Write-Output ([Convert]::ToBase64String($__protected))',
  ].join('\n');
}

/** The script that unwraps a base64 DPAPI blob, printing the secret as hex. */
export function dpapiUnprotectScript(base64: string): string {
  return [
    'Add-Type -AssemblyName System.Security',
    `$__bytes = [Convert]::FromBase64String(${quote(base64)})`,
    '$__plain = [System.Security.Cryptography.ProtectedData]::Unprotect(' +
      '$__bytes, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
    BYTES_TO_HEX_LOOP.replace('$__bytes', '$__plain'),
    'Write-Output $__hex',
  ].join('\n');
}

function powershell(runner: CommandRunner, script: string) {
  return runner.run('powershell', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-Command',
    `$ErrorActionPreference = 'Stop'\n${script}`,
  ]);
}

/** Wraps a secret, returning the base64 DPAPI blob to store on disk. */
export async function protect(secret: Buffer, runner: CommandRunner): Promise<string> {
  const result = await powershell(runner, dpapiProtectScript(secret.toString('hex')));
  mustSucceed(result, 'wrap a secret with DPAPI');
  const blob = result.stdout.trim();
  if (blob === '') {
    throw new CloakError(
      'E_ENFORCE_FAILED',
      'DPAPI produced no output wrapping a secret',
    );
  }
  return blob;
}

/** Unwraps a base64 DPAPI blob back into the original secret bytes. */
export async function unprotect(blob: string, runner: CommandRunner): Promise<Buffer> {
  const result = await powershell(runner, dpapiUnprotectScript(blob));
  mustSucceed(result, 'unwrap a DPAPI-protected secret');
  const hex = result.stdout.trim();
  if (!/^[0-9a-f]+$/i.test(hex)) {
    throw new CloakError(
      'E_ENFORCE_FAILED',
      'DPAPI produced malformed output unwrapping a secret',
    );
  }
  return Buffer.from(hex, 'hex');
}
