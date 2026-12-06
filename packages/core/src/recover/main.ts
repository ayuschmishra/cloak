#!/usr/bin/env node
/**
 * `cloak-recover` — put the machine back without the app.
 *
 * Ships as its own executable alongside Cloak and is documented in RECOVERY.md.
 * It is deliberately a separate process from the service: the case it exists for
 * includes "the service will not start".
 *
 * Exit codes: 0 when nothing is known to be left on the machine, 1 when
 * something could not be put back and the output says what.
 */

import { RealCommandRunner, RealFileStore, defaultHostsPath } from '../enforce/ports.js';
import { defaultDataDir } from '../keys/key-store.js';
import { formatReport, recover } from './recover.js';

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(HELP);
    return 0;
  }

  const dryRun = args.includes('--dry-run');
  const dataDir = valueOf(args, '--data-dir') ?? defaultDataDir();
  const hostsPath = valueOf(args, '--hosts') ?? defaultHostsPath();

  const report = await recover({
    files: new RealFileStore(),
    runner: new RealCommandRunner(),
    dataDir,
    hostsPath,
    dryRun,
    windows: process.platform === 'win32',
  });

  process.stdout.write(formatReport(report));
  return report.clean ? 0 : 1;
}

function valueOf(args: readonly string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i === -1 ? undefined : args[i + 1];
}

const HELP = `
cloak-recover — undo what Cloak left on this machine

  cloak-recover              put the machine back
  cloak-recover --dry-run    report what would change, change nothing
  cloak-recover --help       this text

  --data-dir <path>          where Cloak keeps its data
  --hosts <path>             the hosts file to repair

Run it from a terminal opened with "Run as administrator": editing the hosts
file and the firewall needs it, and without it every step will report a
permission failure.

Exits 0 when nothing is known to be left behind, 1 otherwise.
`;

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    process.stderr.write(
      `\ncloak-recover could not run: ${err instanceof Error ? err.message : String(err)}\n` +
        `Put the machine back by hand — the steps are in RECOVERY.md.\n\n`,
    );
    process.exitCode = 1;
  });
