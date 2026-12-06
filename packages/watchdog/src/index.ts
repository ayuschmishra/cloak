/**
 * @cloak/watchdog — keeps @cloak/core alive.
 *
 * Deliberately tiny: the less code in here, the less there is to crash. It holds
 * no session state and makes no decisions about enforcement — it only notices
 * that the core has stopped answering and starts it again.
 */
export { CLOAK_VERSION } from '@cloak/shared';
export {
  Supervisor,
  type SupervisorOptions,
  type SupervisorState,
} from './supervisor.js';
export { HeartbeatMonitor, type HeartbeatOptions } from './heartbeat.js';
