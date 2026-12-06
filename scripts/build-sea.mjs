#!/usr/bin/env node
/**
 * Compiles `cloak-core`, `cloak-watchdog` and `cloak-recover` into real,
 * standalone, separately-named `.exe` files using Node's built-in Single
 * Executable Application (SEA) feature — no new dependency beyond `postject`
 * (the one piece Node's own SEA recipe needs and does not ship itself),
 * nothing native, nothing that needed `pkg`/`nexe`/a compiled-binary build
 * toolchain this project has never had before.
 *
 * Separate, correctly-named binaries are not a cosmetic choice: the two
 * long-running processes need names `firewall.ts`'s own-executable rules and
 * `process.ts`'s protected-process checks already key on
 * (`CLOAK_INSTALLER_EXECUTABLES` and friends in `enforce/blocklist.ts` reason
 * about processes by their real on-disk image name, which Windows reports
 * from the file a process was launched from — not from `argv`). The
 * `ELECTRON_RUN_AS_NODE` trick `packages/ui/src/main/service.ts` uses for
 * development would make both processes show up as `Cloak.exe`,
 * indistinguishable from the UI itself; production needs three real files.
 *
 * Bundled with esbuild directly from `.ts` source, the same reasoning
 * `build-extension.mjs` already gives for the browser extension: a bare
 * `node dist/service/main.js` cannot resolve `@cloak/shared`'s compiled
 * output through Node's own module resolution once it is copied out of the
 * workspace and bolted onto a `node.exe` binary, so everything each entry
 * point needs is inlined into one file first. Requires `packages/shared`'s
 * `dist/` to already be built (`npm run build`), the same prerequisite
 * `build-extension.mjs` already has.
 *
 * Output goes to `dist-sea/`, one per package, mirroring `dist-ext/`'s own
 * separation from `tsc --build`'s ordinary `dist/`.
 */
import { build } from 'esbuild';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const POSTJECT_CLI = join(ROOT, 'node_modules/postject/dist/cli.js');
const SENTINEL_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

/** @type {{ name: string; entry: string; outDir: string }[]} */
const BINARIES = [
  {
    name: 'cloak-core',
    entry: join(ROOT, 'packages/core/src/service/main.ts'),
    outDir: join(ROOT, 'packages/core/dist-sea'),
  },
  {
    name: 'cloak-watchdog',
    entry: join(ROOT, 'packages/watchdog/src/main.ts'),
    outDir: join(ROOT, 'packages/watchdog/dist-sea'),
  },
  {
    name: 'cloak-recover',
    entry: join(ROOT, 'packages/core/src/recover/main.ts'),
    outDir: join(ROOT, 'packages/core/dist-sea'),
  },
];

if (!existsSync(POSTJECT_CLI)) {
  console.error(`\nMissing ${POSTJECT_CLI} — run npm install first\n`);
  process.exit(1);
}

for (const bin of BINARIES) {
  await buildOne(bin);
}

async function buildOne({ name, entry, outDir }) {
  console.log(`\n${name}`);
  mkdirSync(outDir, { recursive: true });
  const bundlePath = join(outDir, `${name}.bundle.cjs`);
  const blobPath = join(outDir, `${name}.blob`);
  const configPath = join(outDir, `${name}.sea-config.json`);
  const exePath = join(outDir, process.platform === 'win32' ? `${name}.exe` : name);

  await build({
    entryPoints: { [name]: entry },
    outfile: bundlePath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    logLevel: 'info',
  });
  console.log(`  bundled -> ${bundlePath}`);

  writeFileSync(
    configPath,
    JSON.stringify(
      {
        main: bundlePath,
        output: blobPath,
        disableExperimentalSEAWarning: true,
      },
      null,
      2,
    ),
  );
  execFileSync(process.execPath, ['--experimental-sea-config', configPath], {
    stdio: 'inherit',
  });
  console.log(`  blob generated -> ${blobPath}`);

  rmSync(exePath, { force: true });
  copyFileSync(process.execPath, exePath);
  try {
    chmodSync(exePath, 0o755);
  } catch {
    /* not meaningful on Windows */
  }

  if (process.platform === 'win32') {
    // The Node.js Windows build is Authenticode-signed; SEA's own docs say
    // that signature must come off before injecting a blob, or the modified
    // binary keeps a signature that no longer matches its bytes. Best-effort:
    // signtool needs the Windows SDK, which a bare Node + npm toolchain does
    // not have, and an unsigned Node binary (common on a dev machine, and
    // this build ships unsigned anyway per this phase's own decision) has
    // nothing to remove.
    try {
      execFileSync('signtool', ['remove', '/s', exePath], { stdio: 'ignore' });
    } catch {
      /* no signature to remove, or signtool is not installed — both fine */
    }
  }

  execFileSync(
    process.execPath,
    [POSTJECT_CLI, exePath, 'NODE_SEA_BLOB', blobPath, '--sentinel-fuse', SENTINEL_FUSE],
    { stdio: 'inherit' },
  );
  console.log(`  written -> ${exePath}`);

  // The bundle and the sea-config are intermediate artefacts; only the blob
  // (kept for anyone diffing what got injected) and the exe are the point.
  rmSync(bundlePath, { force: true });
  rmSync(configPath, { force: true });
}

console.log('\nSEA binaries built:');
for (const { name, outDir } of BINARIES) {
  const exePath = join(outDir, process.platform === 'win32' ? `${name}.exe` : name);
  console.log(
    `  ${exePath} (${(readFileSync(exePath).length / 1_000_000).toFixed(1)} MB)`,
  );
}
