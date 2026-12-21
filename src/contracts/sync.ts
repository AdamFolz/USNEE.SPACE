import type { EntityId, IsoDateTime, OperationId } from './batch';

export type SyncState =
  | 'local-only'
  | 'pending'
  | 'syncing'
  | 'synced'
  | 'failed'
  | 'conflicted'
  | 'blocked';

export type SyncOperationKind = 'create' | 'update' | 'delete' | 'reverse';
export type SyncEntityType = 'entry' | 'batch' | 'batch-movement' | 'profile';

export interface SyncMetadata {
  state: SyncState;
  revision: number;
  lastSyncedAt?: IsoDateTime;
  errorCode?: string;
}

export interface OutboxOperation<TPayload = unknown> {
  operationId: OperationId;
  entityId: EntityId;
  entityType: SyncEntityType;
  kind: SyncOperationKind;
  baseRevision: number;
  payload: TPayload;
  createdAt: IsoDateTime;
  attempts: number;
  nextAttemptAt?: IsoDateTime;
  lastErrorCode?: string;
  blocked?: BlockedMark;
}

export interface SyncAcknowledgement {
  operationId: OperationId;
  entityId: EntityId;
  status: 'accepted' | 'duplicate' | 'rejected' | 'conflict';
  revision?: number;
  serverTime: IsoDateTime;
  errorCode?: string;
}

// Серверная запись для восстановления (ADR 0004): payload — последняя подтверждённая
// версия, deleted — tombstone delete/reverse. Локальных несинхронизированных правок здесь нет.
export interface ServerEntryRecord {
  entryId: EntityId;
  revision: number;
  deleted: boolean;
  updatedAt: IsoDateTime;
  payload: Partial<CreateEntryPayload>;
}

export interface EntryAmount {
  value: number;
  unit: 'ml' | 'mg' | 'g' | string;
  calculatedMassMg?: number;
}

export interface CreateEntryPayload {
  entryId: EntityId;
  substanceId: EntityId;
  substanceName?: string;
  methodId: EntityId;
  amount: EntryAmount;
  occurredAt: IsoDateTime;
  alone: boolean;
  batchId?: EntityId;
  batchMovementOperationId?: OperationId;
  notes?: string;
  /** Точка из справочника мест; на другом устройстве может отсутствовать. */
  siteId?: EntityId;
  /** Текстовая подпись места инъекции для показа без справочника. */
  injectionSite?: string;
  injectionRoute?: string;
}

export type CreateEntryOperation = OutboxOperation<CreateEntryPayload> & {
  entityType: 'entry';
  kind: 'create';
};

export function isRetryableSyncState(state: SyncState): boolean {
  return state === 'pending' || state === 'failed';
}

// Операция заблокирована сервером (rejected/conflict): retry по расписанию не поможет —
// требуется явное действие (Повторить или Оставить локально). Помечено на outbox-операции:
// nextAttemptAt не задаётся (очередь её не берёт), признак держит blocked-флаг.
export interface BlockedMark {
  blockedAt: IsoDateTime;
  errorCode: string;
  /**
   * auth_date из initData сессии, на которой сервер отклонил операцию.
   * Авторазблокировка возможна только при более новом auth_date — сам факт
   * наличия SyncTransportConfig свежесть не доказывает.
   */
  authDate?: number;
}
