/**
 * @cloak/core — the enforcement service.
 *
 * This package owns all authority: session state, the frozen policy snapshot,
 * and every OS mutation. It has no Electron dependency and must be runnable as a
 * bare Node process under a Windows Service host, because design rule R8 says
 * enforcement cannot depend on the UI being alive.
 */

export { CLOAK_VERSION, IPC_PROTOCOL_VERSION } from '@cloak/shared';

// session
export {
  SessionMachine,
  WEAKENING_OPERATIONS,
  type SessionMachineListener,
  type WeakeningOperation,
} from './session/session-machine.js';
export {
  MINIMUM_WINDOW_MS,
  Scheduler,
  type ScheduleAction,
  type SchedulerOptions,
} from './session/scheduler.js';
export {
  BreakTimer,
  EMPTY_BREAK_STATE,
  parseBreakState,
  type ActiveBreak,
  type BreakState,
  type BreakTimerOptions,
  type PendingBreak,
} from './session/break-timer.js';

// policy
export { canonicalize, canonicalizePolicy } from './policy/canonical.js';
export {
  assertPolicyUnmodified,
  deepFreeze,
  freezePolicy,
  hashPolicy,
  isPolicyUnmodified,
  type FrozenPolicy,
} from './policy/freeze.js';
export {
  assertPolicyValid,
  validatePolicy,
  type ValidationIssue,
} from './policy/validate.js';
export {
  PROFILE_FILE_KIND,
  PROFILE_FILE_VERSION,
  asCopyOf,
  exportProfile,
  importProfile,
  uniqueName,
  type ProfileFile,
} from './policy/profile-io.js';
export {
  BUILT_IN_PROFILES,
  CODING_POLICY,
  CUSTOM_POLICY,
  DEEP_WORK_POLICY,
  DEFAULT_LOCKDOWN,
  DURATION_PRESETS_MINUTES,
  STUDY_POLICY,
  breakPolicyOf,
  seedProfiles,
  type ProfileSeed,
} from './policy/defaults.js';

// clock
export { FakeWallClock, systemWallClock, type WallClock } from './clock/wall-clock.js';
export {
  ElapsedTracker,
  FakeMonotonicClock,
  FakeUptimeSource,
  progressFor,
  systemMonotonicClock,
  systemUptimeSource,
  type ClockAnomaly,
  type ClockAnomalyKind,
  type ElapsedAnchor,
  type MonotonicClock,
  type SessionProgress,
  type UptimeSource,
} from './clock/monotonic-clock.js';
export {
  BOOT_BUCKET_MS,
  FakeBootIdSource,
  bootIdFor,
  classifyBoot,
  systemBootIdSource,
  type BootIdSource,
  type BootTransition,
  type BootWitness,
} from './clock/boot-id.js';

// reset — the guaranteed way out (design rules R1 and R9)
export {
  MasterReset,
  OFFLINE_CAP_MS,
  REANCHOR_INTERVAL_MS,
  RESET_DURATION_MS,
  RESET_SCHEMA_VERSION,
  defaultResetPath,
  type CreditGrant,
  type CreditKind,
  type MasterResetOptions,
  type ResetAnchor,
  type ResetProgress,
  type ResetStatus,
} from './reset/master-reset.js';

// store
export {
  SEAL_VERSION,
  computeSeal,
  generateSealKey,
  isKnownSealVersion,
  isSealedShape,
  seal,
  unseal,
  verifySeal,
  type Sealed,
  type SealVersion,
} from './store/seal.js';
export {
  migrateV1ToV2,
  readSealed,
  retiredSessionState,
  stripEmergencyFromPolicies,
  type SealedRead,
} from './store/migrate.js';
export {
  readFileIfExists,
  writeFileAtomic,
  type FileWriteHooks,
} from './store/atomic-file.js';
export {
  CONFIG_SCHEMA_VERSION,
  ConfigStore,
  EMPTY_CONFIG,
  type ConfigLoad,
  type PersistedConfig,
} from './store/config-store.js';
export {
  EMPTY_SETTINGS,
  SETTINGS_SCHEMA_VERSION,
  SettingsStore,
  type PersistedSettings,
  type SettingsLoad,
} from './store/settings-store.js';
export {
  SCHEMA_VERSION,
  SessionStore,
  creditedBreakMs,
  decideRecovery,
  type JournalEntry,
  type LoadOutcome,
  type PersistedState,
  type RecoveryDecision,
} from './store/session-store.js';
export { ActivityStore } from './store/activity-store.js';

// the stop code — the everyday way out (design rule R1)
//
// The directory is still called `emergency/`, and what is no longer in it is the
// emergency unlock: `EmergencyUnlock`, `UNLOCK_STAGES`, `UnlockStageError` and
// the four types around them were exported here until phase 8.4. The 48-hour
// reset above replaced all of it. `password.ts` stayed because the stop code
// hashes with it — the hashing was never the part that was retired.
export { hashPassword, verifyPassword, type PasswordHash } from './emergency/password.js';
export {
  StopCodeGuard,
  type StopCodeGuardOptions,
  type StoredStopCode,
} from './emergency/stop-code.js';

// ipc
// `endpointFor` is exported alongside `defaultEndpoint` because it is the only
// place that knows a Windows endpoint is a named pipe and a Linux one is a
// socket file. Anything that needs an address other than the shipped service's
// — the acceptance tests, `scripts/check-service.mjs` — has to be able to ask
// for one, or it builds the path itself and works on exactly one platform.
export {
  FrameReader,
  MAX_FRAME_BYTES,
  defaultEndpoint,
  endpointFor,
  writeFrame,
  type Frame,
} from './ipc/transport.js';
export {
  NonceRegistry,
  createNonce,
  generateSecret,
  proveNonce,
  verifyAuth,
  type AuthFailure,
  type AuthResult,
} from './ipc/auth.js';
export { RpcServer, type Handler, type RpcServerOptions } from './ipc/server.js';
export { RpcClient, type RpcClientOptions } from './ipc/client.js';

// keys
export { KeyStore, defaultDataDir, type Keys } from './keys/key-store.js';

// service
export {
  CompositeEnforcer,
  HEALTHY,
  NoopEnforcer,
  OPEN_WEBSITE_POLICY,
  RecordingEnforcer,
  planFor,
  reliefPlanFor,
  type EnforcementHealth,
  type EnforcementPlan,
  type Enforcer,
} from './service/enforcer.js';
export {
  SessionEngine,
  type SessionEngineOptions,
  type StopCodeResult,
} from './service/session-engine.js';
export { Daemon, type DaemonOptions } from './service/daemon.js';
export {
  BRIDGE_PORT,
  ExtensionBridge,
  LIVENESS_TIMEOUT_MS,
  authorise,
  type BridgeOptions,
  type BridgeVerdict,
} from './service/extension-bridge.js';
export {
  FILTER_TIMEOUT_MS,
  NO_CONTEXT,
  NO_FILTER_NEEDED,
  NO_WEBSITE_FILTER_NEEDED,
  WEBSITE_FILTER_TIMEOUT_MS,
  YOUTUBE_HOSTS,
  describeFilter,
  describeWebsiteFilter,
  filterStatus,
  fortressWanted,
  insistsOnFiltering,
  websiteFilterStatus,
  type FilterStatus,
  type WebsiteFilterContext,
  type WebsiteFilterStatus,
} from './service/youtube-guard.js';
export {
  BrowserGuard,
  BrowserKillGuard,
  KILL_COOLDOWN_MS,
  MAX_KILLS_PER_SESSION,
  type BrowserGuardOptions,
  type KillDecision,
} from './service/browser-guard.js';

// ── phase 4: Windows enforcement ────────────────────────────────────────────
export * from './enforce/ports.js';
export * from './enforce/journal.js';
export * from './enforce/blocklist.js';
export * from './enforce/hosts.js';
export * from './enforce/firewall.js';
export * from './enforce/dns.js';
export * from './enforce/process.js';
export * from './enforce/foreground.js';
export * from './enforce/windows.js';

// ── phase 9: hard lockdown ───────────────────────────────────────────────────
export * from './enforce/sid.js';
export * from './enforce/hardening.js';

// ── phase 14: packaging, signing, install ───────────────────────────────────
export * from './install/scheduled-task.js';
export * from './install/data-dir-acl.js';
export * from './install/extension-policy.js';
export * from './install/uninstall-check.js';
