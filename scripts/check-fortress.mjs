#!/usr/bin/env node
/**
 * Proves the fail-closed half of the YouTube Fortress with a real service.
 *
 * The unit tests show that `blockedHostsFor` adds YouTube when the filter is
 * absent. What they cannot show is that a *running service* notices the filter
 * going quiet and re-applies enforcement on its own — which is the property the
 * whole design rests on, because the browser extension is the one layer Cloak
 * does not control and a user can switch off mid-session.
 *
 *   1. start the service, with a session whose profile insists on filtering
 *   2. nothing has ever spoken to the bridge, so the filter reads as absent and
 *      the plan blocks YouTube outright
 *   3. something authenticates as the extension and asks for the policy
 *   4. the service now reports the filter as running, and YouTube goes back to
 *      being filtered rather than blocked
 *   5. the filter stops asking; once past the timeout the service blocks it again
 *
 * The enforcer is the recording one rather than the Windows stack: the question
 * here is *when the plan changes and whether it is re-applied*, not what the
 * hosts file ends up containing — `check-enforcement.mjs` owns that, and doing it
 * twice would mean rewriting a real hosts file to time a timer.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import process from 'node:process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const asUrl = (p) => pathToFileURL(p).href;
const CORE = join(ROOT, 'packages/core/dist/index.js');

if (!existsSync(CORE)) {
  console.error(`\nBuild first — ${CORE} is missing (npx tsc --build)\n`);
  process.exit(1);
}

const {
  SessionEngine,
  SessionStore,
  RecordingEnforcer,
  ExtensionBridge,
  STUDY_POLICY,
  generateSealKey,
  FakeMonotonicClock,
} = await import(asUrl(CORE));

const dataDir = mkdtempSync(join(tmpdir(), 'cloak-fortress-check-'));
const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) console.log(`  ✔ ${name}`);
  else {
    console.log(`  ✘ ${name}${detail ? ` — ${detail}` : ''}`);
    failures.push(name);
  }
};

const EXTENSION_ID = 'c'.repeat(32);
const TOKEN = 'fortress-check-token';

async function main() {
  console.log('\nR4 — an unfiltered YouTube is worse than no YouTube\n');

  const clock = new FakeMonotonicClock(0);
  const enforcer = new RecordingEnforcer();
  const store = new SessionStore(dataDir, generateSealKey());

  let policyForBridge = null;
  const bridge = new ExtensionBridge({
    token: TOKEN,
    clock,
    allowedExtensionIds: [EXTENSION_ID],
    port: 0,
    policy: () => policyForBridge,
  });
  await bridge.start();
  check('the bridge is listening on loopback', bridge.boundPort !== null);

  const engine = new SessionEngine({
    store,
    enforcer,
    monotonic: clock,
    filterLastSeen: () => bridge.lastSeenMonotonic,
  });

  await engine.start({
    profileId: 'builtin-study',
    profileName: 'Study',
    policy: STUDY_POLICY,
    origin: { kind: 'instant', durationMs: 60 * 60_000 },
  });
  policyForBridge = STUDY_POLICY.youtube;

  const started = engine.state();
  check(
    'the session started with YouTube blocked, because no filter has checked in',
    started.youtubeFilter.required && started.youtubeFilter.blockOutright,
    JSON.stringify(started.youtubeFilter),
  );

  // ── something authenticates as the extension ─────────────────────────────
  clock.advance(1000);
  const url = `http://127.0.0.1:${String(bridge.boundPort)}/policy`;
  const refused = await fetch(url, { headers: { origin: 'https://example.com' } });
  check('a web page is refused by the bridge', refused.status === 403);
  check(
    'and a refused request does not count as the filter being alive',
    bridge.lastSeenMonotonic === null,
  );

  const accepted = await fetch(url, {
    headers: { origin: `chrome-extension://${EXTENSION_ID}`, 'x-cloak-token': TOKEN },
  });
  const body = await accepted.json();
  check('the extension gets the session policy', accepted.status === 200);
  check(
    'and it is the running session s YouTube policy',
    JSON.stringify(body.policy) === JSON.stringify(STUDY_POLICY.youtube),
  );

  await engine.checkHealth();
  const filtering = engine.state();
  check(
    'the service now reports the filter as running',
    filtering.youtubeFilter.running && !filtering.youtubeFilter.blockOutright,
    JSON.stringify(filtering.youtubeFilter),
  );

  // ── the filter goes quiet ────────────────────────────────────────────────
  const appliesBefore = enforcer.calls.filter((c) => c.startsWith('apply:')).length;
  clock.advance(31_000);
  await engine.checkHealth();
  const gone = engine.state();
  check(
    'silence past the timeout blocks YouTube outright again',
    gone.youtubeFilter.blockOutright,
    JSON.stringify(gone.youtubeFilter),
  );
  check(
    'and enforcement was re-applied rather than only re-reported',
    enforcer.calls.filter((c) => c.startsWith('apply:')).length > appliesBefore,
  );
  check(
    'the interface is told what happened, in words',
    typeof gone.youtubeFilter.detail === 'string' &&
      gone.youtubeFilter.detail.includes('blocked entirely'),
    String(gone.youtubeFilter.detail),
  );

  // ── and comes back ───────────────────────────────────────────────────────
  await fetch(url, {
    headers: { origin: `chrome-extension://${EXTENSION_ID}`, 'x-cloak-token': TOKEN },
  });
  await engine.checkHealth();
  check(
    'the filter returning puts YouTube back to filtered',
    !engine.state().youtubeFilter.blockOutright,
  );

  await bridge.stop();
}

try {
  await main();
} catch (err) {
  check('the check ran', false, String(err));
} finally {
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

console.log('');
if (failures.length > 0) {
  console.error(`FORTRESS CHECK FAILED — ${failures.join(', ')}\n`);
  process.exit(1);
}
console.log('fortress check OK — the filter going missing blocks YouTube\n');
