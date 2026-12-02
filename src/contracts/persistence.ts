import type { IsoDateTime } from './batch';
import type { SyncMetadata } from './sync';

export interface EntrySyncRecord extends SyncMetadata {
  entityId: string;
  operationId: string;
  createOperationId?: string;
  reversedAt?: string;
  reverseOperationId?: string;
  // «Оставить локально» при наличии серверной копии: момент осознанного расхождения.
  // Чистится при следующем успешном ack по этой сущности.
  divergedAt?: IsoDateTime;
  // Восстановленная с сервера запись ссылалась на партию, которой локально нет
  // (партии не синхронизируются). batchId при этом обнулён; пометка — след потери связи.
  batchLostAt?: IsoDateTime;
}

export interface ReverseEntryPayload {
  entryId: string;
  createOperationId: string;
  reason: 'user-undo';
}
