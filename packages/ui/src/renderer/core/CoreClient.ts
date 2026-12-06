import type {
  BlockedAttempt,
  CoreEvent,
  CoreState,
  Policy,
  Profile,
  RequestName,
  RequestPayload,
  ResponsePayload,
  ScheduleRule,
  SessionRecord,
} from '@cloak/shared';

/**
 * The renderer's view of the core service.
 *
 * Deliberately narrow. The UI can call `request` and subscribe to events, and
 * that is the whole surface — there is no back door for a component that decides
 * it needs to end a session directly. Design rule R8 in the type system.
 */
export interface CoreClient {
  request<K extends RequestName>(
    method: K,
    params: RequestPayload<K>,
  ): Promise<ResponsePayload<K>>;
  subscribe(listener: (event: CoreEvent) => void): () => void;
  readonly connected: boolean;
}

export interface CoreSnapshotBundle {
  readonly state: CoreState;
  readonly profiles: readonly Profile[];
  readonly history: readonly SessionRecord[];
  readonly blocked: readonly BlockedAttempt[];
  readonly schedules: readonly ScheduleRule[];
}

export type { Policy };
