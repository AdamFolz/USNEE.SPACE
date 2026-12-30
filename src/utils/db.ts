import { changedFacts, type EditFacts } from '../domain/entryEdit';
import { accountKey, ownsStorageKey } from '../integrations/account';
import { openDB, DBSchema, IDBPDatabase } from 'idb';
import type { BatchMovement } from '../contracts/batch';
import type { EntrySyncRecord } from '../contracts/persistence';
import type { BlockedMark, OutboxOperation, SyncEntityType } from '../contracts/sync';
import type { Batch, ConsumptionEntry, InjectionSite, SiteZoneId, SleepEntry, MoodEntry, FoodEntry, WaterEntry, NorsSession, LocalAccount, AccountSnapshot } from '../types';
import { createUuid } from './ids';

export interface USNEEDB extends DBSchema {
  entries: { key: string; value: ConsumptionEntry; indexes: { 'by-timestamp': number; 'by-substance': string } };
  batches: { key: string; value: Batch };
  sleep: { key: string; value: SleepEntry };
  mood: { key: string; value: MoodEntry };
  food: { key: string; value: FoodEntry };
  water: { key: string; value: WaterEntry };
  nors: { key: string; value: NorsSession };
  outbox: { key: string; value: OutboxOperation; indexes: { 'by-created-at': string; 'by-entity-id': string } };
  batchMovements: { key: string; value: BatchMovement; indexes: { 'by-batch-id': string; 'by-operation-id': string; 'by-entry-id': string } };
  entrySync: { key: string; value: EntrySyncRecord; indexes: { 'by-operation-id': string; 'by-state': string } };
  accounts: { key: string; value: LocalAccount };
  accountSnapshots: { key: string; value: AccountSnapshot; indexes: { 'by-account': string } };
  /** Справочник точек инъекции (карта мест, шаг 1). Состояния точки — производные из entries, здесь не хранятся. */
  injectionSites: { key: string; value: InjectionSite; indexes: { 'by-zone': SiteZoneId } };
  /** Дамп данных перед вайпом: одна последняя копия для восстановления при сбое очистки. */
  wipeBackups: { key: string; value: WipeBackup };
}

type StoreName = 'entries' | 'batches' | 'sleep' | 'mood' | 'food' | 'water' | 'nors' | 'outbox' | 'batchMovements' | 'entrySync' | 'accounts' | 'accountSnapshots' | 'injectionSites' | 'wipeBackups';

export interface WipeBackup {
  id: string;
  /** Версия формата дампа — при несовместимости восстановление отказывается работать. */
  backupVersion: number;
  wipedAt: number;
  payload: {
    stores: Record<Exclude<StoreName, 'wipeBackups'>, unknown[]>;
  };
}

/** Версия формата дампа вайпа. Меняешь структуру payload — подними и научись читать старую. */
export const WIPE_BACKUP_VERSION = 1;

let db: IDBPDatabase<USNEEDB> | null = null;

export async function initDB(): Promise<IDBPDatabase<USNEEDB>> {
  if (db) return db;
  try {
    db = await openDB<USNEEDB>(accountKey('usnee-db'), SCHEMA_VERSION, {
    upgrade(database, oldVersion) {
      if (oldVersion < 1) {
        const entries = database.createObjectStore('entries', { keyPath: 'id' });
        entries.createIndex('by-timestamp', 'timestamp');
        entries.createIndex('by-substance', 'substanceId');
        database.createObjectStore('batches', { keyPath: 'id' });
        database.createObjectStore('sleep', { keyPath: 'id' });
        database.createObjectStore('mood', { keyPath: 'id' });
        database.createObjectStore('food', { keyPath: 'id' });
        database.createObjectStore('water', { keyPath: 'id' });
        database.createObjectStore('nors', { keyPath: 'id' });
      }
      if (oldVersion < 2) {
        const outbox = database.createObjectStore('outbox', { keyPath: 'operationId' });
        outbox.createIndex('by-created-at', 'createdAt');
        outbox.createIndex('by-entity-id', 'entityId');
        const movements = database.createObjectStore('batchMovements', { keyPath: 'id' });
        movements.createIndex('by-batch-id', 'batchId');
        movements.createIndex('by-operation-id', 'operationId', { unique: true });
        movements.createIndex('by-entry-id', 'entryId');
        const sync = database.createObjectStore('entrySync', { keyPath: 'entityId' });
        sync.createIndex('by-operation-id', 'operationId', { unique: true });
        sync.createIndex('by-state', 'state');
      }
      if (oldVersion < 3) {
        database.createObjectStore('accounts', { keyPath: 'id' });
        const snapshots = database.createObjectStore('accountSnapshots', { keyPath: 'id' });
        snapshots.createIndex('by-account', 'accountId');
      }
      if (oldVersion < 4) {
        database.createObjectStore('wipeBackups', { keyPath: 'id' });
      }
      if (oldVersion < 5) {
        // Карта мест, шаг 1: справочник точек. Индекс по зоне — табы экрана выбора.
        // Отсутствующие siteId у старых записей не мигрируются: поле остаётся незаполненным.
        const sites = database.createObjectStore('injectionSites', { keyPath: 'id' });
        sites.createIndex('by-zone', 'zoneId');
      }
    },
    blocking() {
      db?.close();
      db = null;
    }
    });
  } catch (err) {
    if ((err as Error)?.name === 'VersionError') {
      // База открыта более новой версией приложения (откат кода): старый код её не может открыть.
      throw new DatabaseNewerThanAppError();
    }
    throw err;
  }
  return db;
}

/** База создана более новым кодом: показать экран «обнови страницу», а не карточку ошибки. */
export class DatabaseNewerThanAppError extends Error {
  constructor() {
    super('DATABASE_NEWER_THAN_APP');
    this.name = 'DatabaseNewerThanAppError';
  }
}

export const SCHEMA_VERSION = 5;

export function closeDB(): void { db?.close(); db = null; }
export async function getDB() { return initDB(); }

export interface CreateEntryTransactionCommand {
  entry: ConsumptionEntry;
  operation: OutboxOperation;
  sync: EntrySyncRecord;
  movement?: BatchMovement;
  batchId?: string;
  expectedBatchRemaining?: number;
  nextBatchRemaining?: number;
}

export async function createEntryTransaction(command: CreateEntryTransactionCommand): Promise<'created' | 'duplicate'> {
  const database = await getDB();
  const stores: StoreName[] = ['entries', 'outbox', 'entrySync'];
  if (command.movement && command.batchId) stores.push('batchMovements', 'batches');
  const tx = database.transaction(stores, 'readwrite');
  if (await tx.objectStore('outbox').get(command.operation.operationId)) { await tx.done; return 'duplicate'; }
  // TODO: atomic outbox claim needs backend/lease semantics; current client path stays idempotent.
  if (command.movement && command.batchId) {
    const batch = await tx.objectStore('batches').get(command.batchId);
    if (!batch || !batch.active) { await tx.done; throw new Error('BATCH_UNAVAILABLE'); }
    if (batch.substanceId !== command.entry.substanceId) { await tx.done; throw new Error('BATCH_INCOMPATIBLE'); }
    if (command.expectedBatchRemaining !== undefined && batch.remaining !== command.expectedBatchRemaining) { await tx.done; throw new Error('BATCH_CHANGED'); }
    if (command.nextBatchRemaining === undefined || command.nextBatchRemaining < 0) { await tx.done; throw new Error('BATCH_INSUFFICIENT'); }
    await tx.objectStore('batchMovements').add(command.movement);
    await tx.objectStore('batches').put({ ...batch, remaining: command.nextBatchRemaining });
  }
  await tx.objectStore('entries').add(command.entry);
  await tx.objectStore('outbox').add(command.operation);
  await tx.objectStore('entrySync').put(command.sync);
  await tx.done;
  window.dispatchEvent(new Event('usnee:outbox-changed'));
  return 'created';
}

export interface ReverseEntryCommand {
  entryId: string;
  reverseOperation: OutboxOperation;
  reverseMovement?: BatchMovement;
}

export async function reverseEntryTransaction(command: ReverseEntryCommand): Promise<'reversed' | 'duplicate'> {
  const database = await getDB();
  const stores: StoreName[] = ['entries', 'outbox', 'entrySync'];
  if (command.reverseMovement) stores.push('batchMovements', 'batches');
  const tx = database.transaction(stores, 'readwrite');
  const originalSync = await tx.objectStore('entrySync').get(command.entryId);
  if (!originalSync) { await tx.done; throw new Error('ENTRY_SYNC_NOT_FOUND'); }
  if (originalSync.reversedAt) { await tx.done; return 'duplicate'; }
  const entry = await tx.objectStore('entries').get(command.entryId);
  if (!entry) { await tx.done; throw new Error('ENTRY_NOT_FOUND'); }
  if (command.reverseMovement && entry.batchId) {
    const batch = await tx.objectStore('batches').get(entry.batchId);
    if (!batch) { await tx.done; throw new Error('BATCH_UNAVAILABLE'); }
    const restored = batch.remaining + Math.abs(command.reverseMovement.deltaMassMg ?? 0);
    await tx.objectStore('batchMovements').add(command.reverseMovement);
    await tx.objectStore('batches').put({ ...batch, remaining: restored });
  }
  const reversedAt = new Date().toISOString();
  await tx.objectStore('entries').put({ ...entry, reversedAt: Date.parse(reversedAt), updatedAt: Date.now() });
  await tx.objectStore('outbox').add({
    ...command.reverseOperation, baseRevision: originalSync.revision,
    createdAt: await nextEntryOperationTime(tx.objectStore('outbox').index('by-entity-id'), command.entryId)
  });
  await tx.objectStore('entrySync').put({
    ...originalSync,
    operationId: command.reverseOperation.operationId,
    createOperationId: originalSync.createOperationId ?? originalSync.operationId,
    state: 'pending',
    reversedAt,
    reverseOperationId: command.reverseOperation.operationId
  });
  await tx.done;
  window.dispatchEvent(new Event('usnee:outbox-changed'));
  return 'reversed';
}

export async function getOutboxOperations(): Promise<OutboxOperation[]> { return (await getDB()).getAll('outbox'); }

const kindOrder: Record<OutboxOperation['kind'], number> = { create: 0, update: 1, delete: 2, reverse: 3 };
function compareOperations(a: OutboxOperation, b: OutboxOperation): number {
  return a.createdAt.localeCompare(b.createdAt) || kindOrder[a.kind] - kindOrder[b.kind]
    || a.operationId.localeCompare(b.operationId);
}

async function nextEntryOperationTime(outbox: { getAll(query: string): Promise<OutboxOperation[]> }, id: string): Promise<string> {
  const queued = await outbox.getAll(id);
  const latest = queued.reduce((time, op) => Math.max(time, Date.parse(op.createdAt) || 0), 0);
  return new Date(Math.max(Date.now(), latest + 1)).toISOString();
}

export async function getDueOutboxOperations(now: string): Promise<OutboxOperation[]> {
  const ordered = (await getOutboxOperations()).sort(compareOperations);
  const headByEntity = new Map<string, OutboxOperation>();
  for (const operation of ordered) {
    const key = `${operation.entityType}:${operation.entityId}`;
    if (!headByEntity.has(key)) headByEntity.set(key, operation);
  }
  return [...headByEntity.values()]
    // blocked-операция требует явного действия пользователя, flush её сам не берёт.
    .filter((operation) => !operation.blocked && (!operation.nextAttemptAt || operation.nextAttemptAt <= now))
    .sort(compareOperations);
}

export async function claimOutboxOperation(operationId: string): Promise<OutboxOperation | undefined> {
  const database = await getDB();
  const tx = database.transaction(['outbox', 'entrySync'], 'readwrite');
  const operation = await tx.objectStore('outbox').get(operationId);
  if (!operation || operation.blocked || (operation.nextAttemptAt && operation.nextAttemptAt > new Date().toISOString())) {
    await tx.done;
    return undefined;
  }
  const sync = operation.entityType === 'entry' ? await tx.objectStore('entrySync').get(operation.entityId) : undefined;
  await tx.objectStore('outbox').put({ ...operation, lastErrorCode: undefined });
  if (sync && sync.operationId === operationId) {
    await tx.objectStore('entrySync').put({ ...sync, state: 'syncing', errorCode: undefined });
  }
  await tx.done;
  return operation;
}

export async function acknowledgeOutboxOperation(acknowledgement: import('../contracts/sync').SyncAcknowledgement): Promise<void> {
  const database = await getDB();
  const tx = database.transaction(['outbox', 'entrySync'], 'readwrite');
  const outbox = tx.objectStore('outbox');
  const operation = await outbox.get(acknowledgement.operationId);
  if (!operation) { await tx.done; return; }
  if (operation.entityId !== acknowledgement.entityId) { await tx.done; throw new Error('OUTBOX_ACK_MISMATCH'); }
  const sync = operation.entityType === 'entry' ? await tx.objectStore('entrySync').get(operation.entityId) : undefined;
  const accepted = acknowledgement.status === 'accepted' || acknowledgement.status === 'duplicate';
  if (accepted) {
    await outbox.delete(operation.operationId);
    const revision = acknowledgement.revision;
    if (revision !== undefined) {
      const queued = await outbox.index('by-entity-id').getAll(operation.entityId);
      const next = queued.filter(row => row.entityType === operation.entityType).sort(compareOperations)[0];
      // The next operation has not been sent while this head was pending.
      if (next && next.attempts === 0 && next.kind !== 'create' && next.baseRevision < revision
        && (!next.blocked || ['IMPORT_REVIEW', 'SYNC_REVIEW'].includes(next.blocked.errorCode))) {
        await outbox.put({ ...next, baseRevision: revision });
      }
      if (sync && sync.operationId !== operation.operationId && sync.revision < revision) {
        await tx.objectStore('entrySync').put({ ...sync, revision, lastSyncedAt: acknowledgement.serverTime });
      }
    }
  } else {
    const mark: import('../contracts/sync').BlockedMark = {
      blockedAt: new Date().toISOString(),
      errorCode: acknowledgement.errorCode ?? acknowledgement.status.toUpperCase()
    };
    await tx.objectStore('outbox').put({
      ...operation,
      lastErrorCode: mark.errorCode,
      nextAttemptAt: undefined,
      blocked: mark
    });
  }
  if (sync && sync.operationId === operation.operationId) {
    const state = acknowledgement.status === 'conflict'
      ? 'conflicted'
      : acknowledgement.status === 'rejected'
        ? 'blocked'
        : 'synced';
    await tx.objectStore('entrySync').put({
      ...sync,
      state,
      revision: acknowledgement.revision ?? sync.revision,
      lastSyncedAt: state === 'synced' ? acknowledgement.serverTime : sync.lastSyncedAt,
      errorCode: acknowledgement.errorCode ?? (accepted ? undefined : acknowledgement.status.toUpperCase()),
      // Успешная отправка снимает осознанное расхождение: сервер снова владеет актуальной копией.
      ...(state === 'synced' ? { divergedAt: undefined } : {})
    });
  }
  await tx.done;
  window.dispatchEvent(new Event('usnee:sync-changed'));
}

// «Повторить» из blocked: снимаем признак, возвращаем op в очередь немедленно.
export async function resumeBlockedOutboxOperation(operationId: string): Promise<boolean> {
  const database = await getDB();
  const operation = await database.get('outbox', operationId);
  if (!operation?.blocked) return false;
  const sync = operation.entityType === 'entry' ? await database.get('entrySync', operation.entityId) : undefined;
  const nextAttemptAt = new Date().toISOString();
  const tx = database.transaction(['outbox', 'entrySync'], 'readwrite');
  await tx.objectStore('outbox').put({
    ...operation,
    blocked: undefined,
    lastErrorCode: operation.blocked.errorCode,
    nextAttemptAt
  });
  if (sync && sync.operationId === operationId) {
    await tx.objectStore('entrySync').put({ ...sync, state: 'pending', errorCode: operation.blocked.errorCode });
  }
  await tx.done;
  window.dispatchEvent(new Event('usnee:outbox-changed'));
  return true;
}

// «Оставить локально»: отказ продавливать эту операцию на сервер. Ops сущности снимаются,
// state → local-only. Серверная копия (если ранние операции дошли) остаётся как есть —
// расхождение возможно, оно осознанно и показано пользователю текстом кнопки.
// Если серверная копия существует (revision > 0 — был успешный ack), ставим divergedAt:
// после закрытия карточки расхождение должно оставаться видимым (Журнал, Настройки).
export async function discardBlockedOutboxOperations(entityType: SyncEntityType, entityId: string): Promise<void> {
  const database = await getDB();
  const ops = await database.getAll('outbox');
  const doomed = ops.filter((op) => op.entityType === entityType && op.entityId === entityId);
  const sync = entityType === 'entry' ? await database.get('entrySync', entityId) : undefined;
  const diverges = Boolean(sync && (sync.revision ?? 0) > 0);
  const tx = database.transaction(['outbox', 'entrySync'], 'readwrite');
  for (const op of doomed) await tx.objectStore('outbox').delete(op.operationId);
  if (sync) {
    await tx.objectStore('entrySync').put({
      ...sync,
      state: 'local-only',
      errorCode: undefined,
      ...(diverges ? { divergedAt: new Date().toISOString() } : {})
    });
  }
  await tx.done;
  window.dispatchEvent(new Event('usnee:sync-changed'));
}

export async function failOutboxOperation(operationId: string, errorCode: string, nextAttemptAt: string): Promise<void> {
  const database = await getDB();
  const tx = database.transaction(['outbox', 'entrySync'], 'readwrite');
  const operation = await tx.objectStore('outbox').get(operationId);
  if (!operation) { await tx.done; return; }
  const sync = operation.entityType === 'entry' ? await tx.objectStore('entrySync').get(operation.entityId) : undefined;
  await tx.objectStore('outbox').put({ ...operation, attempts: operation.attempts + 1, lastErrorCode: errorCode, nextAttemptAt });
  if (sync && sync.operationId === operationId) {
    await tx.objectStore('entrySync').put({ ...sync, state: 'failed', errorCode });
  }
  await tx.done;
  window.dispatchEvent(new Event('usnee:sync-changed'));
}

/**
 * Сессия с невалидным initData: ставим blocked, чтобы getDueOutboxOperations
 * не вернул операцию в очередь. Код ошибки сохраняем как есть — разные причины
 * требуют разного восстановления. auth_date нужен для доказательства свежести
 * следующей сессии; одного факта наличия конфига недостаточно.
 */
export async function pauseOutboxOperation(operationId: string, errorCode: string, authDate?: number): Promise<void> {
  const database = await getDB();
  const tx = database.transaction(['outbox', 'entrySync'], 'readwrite');
  const operation = await tx.objectStore('outbox').get(operationId);
  if (!operation) { await tx.done; return; }
  const sync = operation.entityType === 'entry' ? await tx.objectStore('entrySync').get(operation.entityId) : undefined;
  const blocked: BlockedMark = {
    blockedAt: new Date().toISOString(),
    errorCode,
    ...(Number.isFinite(authDate) ? { authDate: authDate as number } : {})
  };
  await tx.objectStore('outbox').put({ ...operation, blocked, lastErrorCode: errorCode, nextAttemptAt: undefined });
  if (sync && sync.operationId === operationId) {
    await tx.objectStore('entrySync').put({ ...sync, state: 'failed', errorCode });
  }
  await tx.done;
  window.dispatchEvent(new Event('usnee:sync-changed'));
}

/**
 * Снимаем блокировку только с auth-ошибок и только если полученная сессия
 * действительно новее той, на которой сервер отклонил операцию. Другие
 * blocked-операции (OWNERSHIP, STALE_REVISION и т.д.) не трогаем.
 */
export async function resumeAuthBlockedOperations(
  authCodes: readonly string[],
  nowAuthDate: number
): Promise<number> {
  if (!Number.isFinite(nowAuthDate)) return 0;
  const database = await getDB();
  const operations = await database.getAll('outbox');
  const resumable = operations.filter((operation) => {
    const mark = operation.blocked;
    return Boolean(
      mark
      && authCodes.includes(mark.errorCode)
      && typeof mark.authDate === 'number'
      && Number.isFinite(mark.authDate)
      && nowAuthDate > mark.authDate
    );
  });
  if (resumable.length === 0) return 0;

  const now = new Date().toISOString();
  const tx = database.transaction(['outbox', 'entrySync'], 'readwrite');
  for (const operation of resumable) {
    const originalCode = operation.blocked!.errorCode;
    await tx.objectStore('outbox').put({
      ...operation,
      blocked: undefined,
      lastErrorCode: originalCode,
      nextAttemptAt: now
    });
    const sync = operation.entityType === 'entry'
      ? await tx.objectStore('entrySync').get(operation.entityId)
      : undefined;
    if (sync && sync.operationId === operation.operationId) {
      await tx.objectStore('entrySync').put({ ...sync, state: 'pending', errorCode: originalCode });
    }
  }
  await tx.done;
  window.dispatchEvent(new Event('usnee:outbox-changed'));
  return resumable.length;
}

export async function getEntrySync(id: string): Promise<EntrySyncRecord | undefined> { return (await getDB()).get('entrySync', id); }
export async function getEntrySyncRecords(): Promise<EntrySyncRecord[]> { return (await getDB()).getAll('entrySync'); }
export async function getBatchMovements(batchId: string): Promise<BatchMovement[]> { return (await getDB()).getAllFromIndex('batchMovements', 'by-batch-id', batchId); }
export async function getBatchMovementByEntry(entryId: string): Promise<BatchMovement | undefined> {
  const movements = await (await getDB()).getAllFromIndex('batchMovements', 'by-entry-id', entryId);
  return movements.find((movement) => movement.kind === 'consume');
}

export async function updateEntryDetailsTransaction(entryId: string, timestamp: number, notes?: string, edit?: { facts: EditFacts; expectedUpdatedAt: number }): Promise<ConsumptionEntry> {
  if (!Number.isFinite(timestamp) || timestamp > Date.now() + 5 * 60_000) throw new Error('INVALID_TIMESTAMP');
  const database = await getDB();
  const tx = database.transaction(['entries', 'outbox', 'entrySync'], 'readwrite');
  const entry = await tx.objectStore('entries').get(entryId);
  if (!entry || entry.reversedAt) { await tx.done; throw new Error('ENTRY_NOT_FOUND'); }
  if (edit && entry.updatedAt !== edit.expectedUpdatedAt) { await tx.done; throw new Error('EDIT_STALE'); }
  const changes = edit ? changedFacts(entry, edit.facts) : { local: {}, payload: {} };
  const existingSync = await tx.objectStore('entrySync').get(entryId);
  if (existingSync?.batchLostAt && Object.keys(changes.local).length) { await tx.done; throw new Error('EDIT_BATCH'); }
  const operationId = createUuid();
  const createdAt = await nextEntryOperationTime(tx.objectStore('outbox').index('by-entity-id'), entryId);
  const updated: ConsumptionEntry = { ...entry, ...changes.local, timestamp,
    notes: notes === undefined || notes === (entry.notes ?? '') ? entry.notes : notes.trim() || undefined,
    updatedAt: Math.max(Date.now(), entry.updatedAt + 1) };
  const operation: OutboxOperation = {
    operationId, entityId: entryId, entityType: 'entry', kind: 'update',
    baseRevision: existingSync?.revision ?? 0,
    // Both server merge implementations must receive an explicit note value.
    payload: { ...changes.payload, timestamp: new Date(timestamp).toISOString(), notes: updated.notes ?? '' },
    createdAt, attempts: 0
  };
  await tx.objectStore('entries').put(updated);
  await tx.objectStore('outbox').add(operation);
  await tx.objectStore('entrySync').put({
    ...existingSync,
    entityId: entryId,
    operationId,
    createOperationId: existingSync?.createOperationId ?? existingSync?.operationId,
    state: 'pending',
    errorCode: undefined,
    revision: existingSync?.revision ?? 0
  });
  await tx.done;
  window.dispatchEvent(new Event('usnee:outbox-changed'));
  return updated;
}
export async function addEntry(entry: ConsumptionEntry): Promise<void> { await (await getDB()).put('entries', entry); }
export async function getEntries(): Promise<ConsumptionEntry[]> { return (await getDB()).getAllFromIndex('entries', 'by-timestamp').then((entries) => entries.filter((entry) => !entry.reversedAt)); }
export async function getEntriesBySubstance(substanceId: string): Promise<ConsumptionEntry[]> { return (await getDB()).getAllFromIndex('entries', 'by-substance', substanceId).then((entries) => entries.filter((entry) => !entry.reversedAt)); }
// Удаление записи уезжает на сервер тем же outbox-журналом: одна транзакция снимает запись
// локально и ставит kind:'delete'. Payload намеренно пустой — сервер для delete использует
// только entityId/baseRevision (см. supabase/functions/sync-operations, softDelete).
export async function deleteEntry(id: string): Promise<void> {
  const database = await getDB();
  const tx = database.transaction(['entries', 'outbox', 'entrySync'], 'readwrite');
  const entry = await tx.objectStore('entries').get(id);
  if (!entry) { await tx.done; return; }
  const existingSync = await tx.objectStore('entrySync').get(id);
  const operation: OutboxOperation = {
    operationId: createUuid(),
    entityId: id,
    entityType: 'entry',
    kind: 'delete',
    baseRevision: existingSync?.revision ?? 0,
    payload: {},
    createdAt: await nextEntryOperationTime(tx.objectStore('outbox').index('by-entity-id'), id),
    attempts: 0
  };
  await tx.objectStore('entries').delete(id);
  await tx.objectStore('outbox').add(operation);
  await tx.objectStore('entrySync').put({
    ...(existingSync ?? { entityId: id }),
    operationId: operation.operationId,
    createOperationId: existingSync?.createOperationId ?? existingSync?.operationId,
    state: 'pending',
    revision: existingSync?.revision ?? 0
  });
  await tx.done;
  window.dispatchEvent(new Event('usnee:outbox-changed'));
}
export async function updateEntry(entry: ConsumptionEntry): Promise<void> { await (await getDB()).put('entries', entry); }
export async function getEntryById(id: string): Promise<ConsumptionEntry | undefined> { return (await getDB()).get('entries', id); }
export async function getLastEntry(): Promise<ConsumptionEntry | undefined> { const all = await getEntries(); return all.length ? all[all.length - 1] : undefined; }
export async function getEntriesBetween(start: number, end: number): Promise<ConsumptionEntry[]> { return (await getEntries()).filter((entry) => entry.timestamp >= start && entry.timestamp <= end); }
export async function addBatch(batch: Batch): Promise<void> { await (await getDB()).put('batches', batch); }
export async function getBatches(): Promise<Batch[]> { return (await getDB()).getAll('batches'); }
export async function getActiveBatch(substanceId?: string): Promise<Batch | undefined> { return (await getBatches()).find((batch) => batch.active && (!substanceId || batch.substanceId === substanceId)); }
export async function updateBatch(batch: Batch): Promise<void> { await (await getDB()).put('batches', batch); }
export async function addMood(entry: MoodEntry): Promise<void> { await (await getDB()).put('mood', entry); }
export async function getMoods(): Promise<MoodEntry[]> { return (await getDB()).getAll('mood'); }
export async function addSleep(entry: SleepEntry): Promise<void> {
  const database = await getDB();
  const active = (await database.getAll('sleep')).find((item) => !item.endTime);
  if (active && !entry.endTime) throw new Error('SLEEP_ALREADY_ACTIVE');
  await database.put('sleep', entry);
}
export async function getSleep(): Promise<SleepEntry[]> { return (await getDB()).getAll('sleep'); }
export async function addFood(entry: FoodEntry): Promise<void> { await (await getDB()).put('food', entry); }
export async function getFood(): Promise<FoodEntry[]> { return (await getDB()).getAll('food'); }
export async function addWater(entry: WaterEntry): Promise<void> { await (await getDB()).put('water', entry); }
export async function getWater(): Promise<WaterEntry[]> { return (await getDB()).getAll('water'); }
export async function addNors(session: NorsSession): Promise<void> { await (await getDB()).put('nors', session); }
export async function getNorsSessions(): Promise<NorsSession[]> { return (await getDB()).getAll('nors'); }
/** Полная очистка данных и мета-сторов. Дамп прошлого состояния кладётся в 'wipeBackups' ДО первой очистки. */
export async function clearAllData(options?: { forceWithoutBackup?: boolean }): Promise<void> {
  const database = await getDB();
  const tx = database.transaction(ALL_STORES, 'readwrite');
  try {
    if (!options?.forceWithoutBackup) {
      const stores = {} as WipeBackup['payload']['stores'];
      for (const name of USER_DATA_STORES) stores[name] = await tx.objectStore(name).getAll();
      if (USER_DATA_STORES.some(name => stores[name].length)) {
        await tx.objectStore('wipeBackups').put({
          id: 'latest', backupVersion: WIPE_BACKUP_VERSION,
          wipedAt: Date.now(), payload: { stores }
        });
      }
    }
    for (const name of USER_DATA_STORES) await tx.objectStore(name).clear();
    await tx.done;
  } catch (error) {
    try { tx.abort(); } catch { /* transaction already ended */ }
    await tx.done.catch(() => undefined);
    if (!options?.forceWithoutBackup) throw new Error('WIPE_BACKUP_WRITE_FAILED: ' + String(error));
    throw error;
  }
}

/** Двухшаговый вайп, шаг 2: пользователь осознанно стирает копию для отката. */
export async function purgeWipeBackup(): Promise<void> {
  const database = await getDB();
  await database.delete('wipeBackups', 'latest');
}

export async function getWipeBackupInfo(): Promise<{ wipedAt: number } | null> {
  const database = await getDB();
  const backup = (await database.get('wipeBackups', 'latest')) as WipeBackup | undefined;
  return backup ? { wipedAt: backup.wipedAt } : null;
}

/** Восстановление после неудачного вайпа: кладёт содержимое дампа обратно. Дамп не удаляет. */
export async function restoreWipeBackup(): Promise<number> {
  const database = await getDB();
  const tx = database.transaction(ALL_STORES, 'readwrite');
  try {
    const backup = await tx.objectStore('wipeBackups').get('latest');
    if (!backup) { await tx.done; return 0; }
    if (backup.backupVersion !== WIPE_BACKUP_VERSION) throw new Error('WIPE_BACKUP_VERSION_MISMATCH');
    const protectedIds = new Set([
      ...await tx.objectStore('entries').getAllKeys(),
      ...await tx.objectStore('entrySync').getAllKeys(),
      ...(await tx.objectStore('outbox').getAll()).map(op => op.entityId)
    ]);
    let restored = 0;
    for (const name of USER_DATA_STORES) {
      const store = tx.objectStore(name);
      for (const row of backup.payload.stores[name] ?? []) {
        const data = row as Record<string, string>;
        if (name === 'entries' && protectedIds.has(data.id)) continue;
        if ((name === 'entrySync' || name === 'outbox') && protectedIds.has(data.entityId)) continue;
        const key = data[String(store.keyPath)];
        if (await store.getKey(key) !== undefined) continue;
        await store.add(row as never);
        restored++;
      }
    }
    await tx.done;
    return restored;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
}

export async function resetUserData(options?: { forceWithoutBackup?: boolean }): Promise<void> {
  await clearAllData(options);
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(accountKey("usnee-draft:"))) sessionStorage.removeItem(key);
    }
  } catch { /* sessionStorage can be disabled */ }
  // Все наши localStorage-ключи по префиксу, а не по списку: zustand-стор, дни без записей,
  // баннеры, метаданные бэкапа, состояние PostHog (ph_, GDPR Art. 17). Новый ключ
  // не должен пережить вайп из-за забытой строки.
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (key && ownsStorageKey(key)) localStorage.removeItem(key);
  }
}

// ---- Import (BUG-001 / BUG-003) ----

export function isConsumptionEntry(value: unknown): value is ConsumptionEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<ConsumptionEntry>;
  return (
    typeof entry.id === 'string' &&
    typeof entry.substanceId === 'string' &&
    typeof entry.methodId === 'string' &&
    typeof entry.timestamp === 'number' &&
    Number.isFinite(entry.timestamp) &&
    typeof entry.dose === 'number' &&
    Number.isFinite(entry.dose) &&
    entry.dose > 0 &&
    typeof entry.doseUnit === 'string' &&
    typeof entry.alone === 'boolean' &&
    typeof entry.createdAt === 'number' &&
    typeof entry.updatedAt === 'number'
  );
}

/**
 * Import entries explicitly as local-only: written to `entries` and marked
 * in `entrySync` as `local-only`, with NO outbox operation — so the sync
 * runner never picks them up (BUG-003: import must not bypass sync silently;
 * these are local records and stay local until user re-records them).
 */
export async function importEntriesLocalOnly(entries: unknown[]): Promise<number> {
  const database = await getDB();
  const valid = entries.filter(isConsumptionEntry);
  if (valid.length === 0) return 0;
  const tx = database.transaction(['entries', 'entrySync'], 'readwrite');
  for (const entry of valid) {
    await tx.objectStore('entries').put(entry);
    await tx.objectStore('entrySync').put({
      entityId: entry.id,
      operationId: entry.id,
      createOperationId: entry.id,
      state: 'local-only',
      revision: 0
    });
  }
  await tx.done;
  return valid.length;
}


export const SNAPSHOT_STORES = ['entries', 'batches', 'sleep', 'mood', 'food', 'water'] as const;

/** Лимит снапшотов на аккаунт (FIFO: старшие удаляются). */
export const SNAPSHOTS_PER_ACCOUNT_LIMIT = 5;
/**
 * Единая классификация сторов. Каждый стор из USNEEDB обязан попасть ровно в один список —
 * тест STORE_CLASSIFICATION_TEST гоняет круговую сверку со схемой: новый стор, не внесённый никуда, валит тест.
 */
/** Данные пользователя: чистятся при вайпе. */
export const USER_DATA_STORES = [
  'entries', 'batches', 'sleep', 'mood', 'food', 'water', 'nors', 'outbox', 'batchMovements', 'entrySync', 'accounts', 'accountSnapshots', 'injectionSites'
] as const satisfies readonly Exclude<StoreName, 'wipeBackups'>[];
/** Служебные: переживают вайп (сам дамп вайпа обязан выжить — иначе восстанавливать нечем). */
export const SERVICE_STORES = ['wipeBackups'] as const satisfies readonly StoreName[];
/** Ссылка на полный список для теста классификации. */
export const ALL_STORES = [...USER_DATA_STORES, ...SERVICE_STORES] as StoreName[];
const LEGACY_DATA_STORES_NAME = 'DATA_STORES';
void LEGACY_DATA_STORES_NAME;

// ---- Карта мест (injectionSites): справочник точек ----
// Состояния точки (lastUsed/uses/siteState) в стор НЕ кладём: единственный источник
// истины — записи entries. Денормализация развелась бы с записями после удаления,
// отмены записи (reversedAt), импорта и восстановления дампа вайпа.

/** put в keyPath-стор: только value, второй аргумент игнорируется (инвариант). */
export async function putInjectionSite(site: InjectionSite): Promise<void> {
  await (await getDB()).put('injectionSites', site);
}
export async function getInjectionSites(): Promise<InjectionSite[]> {
  const rows = await (await getDB()).getAll('injectionSites');
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}
export async function getInjectionSitesByZone(zoneId: SiteZoneId): Promise<InjectionSite[]> {
  const rows = await (await getDB()).getAllFromIndex('injectionSites', 'by-zone', zoneId);
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}
export async function getInjectionSite(id: string): Promise<InjectionSite | undefined> {
  return (await getDB()).get('injectionSites', id);
}
/**
 * Удаляет только строку справочника. Записи entries остаются со своим siteId —
 * это исторический факт, ссылка становится висячей и обязана читаться без ошибок.
 */
export async function deleteInjectionSite(id: string): Promise<{ removed: boolean; entriesStillReferencing: number }> {
  const database = await getDB();
  const site = await database.get('injectionSites', id);
  if (!site) return { removed: false, entriesStillReferencing: 0 };
  const entries = await database.getAllFromIndex('entries', 'by-timestamp');
  const referencing = entries.filter((entry) => entry.siteId === id).length;
  await database.delete('injectionSites', id);
  return { removed: true, entriesStillReferencing: referencing };
}

export async function listAccounts(): Promise<LocalAccount[]> {
  const database = await initDB();
  return (await database.getAll('accounts')).sort((a, b) => a.createdAt - b.createdAt);
}

export async function putAccount(account: LocalAccount): Promise<void> {
  const database = await initDB();
  await database.put('accounts', account);
}

export async function deleteAccount(accountId: string): Promise<void> {
  const database = await initDB();
  const snapshots = await database.getAllFromIndex('accountSnapshots', 'by-account', accountId);
  const tx = database.transaction(['accounts', 'accountSnapshots'], 'readwrite');
  await Promise.all(snapshots.map((snapshot) => tx.objectStore('accountSnapshots').delete(snapshot.id)));
  await tx.objectStore('accounts').delete(accountId);
  await tx.done;
}

export async function listSnapshots(accountId: string): Promise<AccountSnapshot[]> {
  const database = await initDB();
  const rows = await database.getAllFromIndex('accountSnapshots', 'by-account', accountId);
  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveAccountSnapshot(accountId: string, label?: string): Promise<AccountSnapshot> {
  const database = await initDB();
  const [entries, batches, sleep, mood, food, water] = await Promise.all([
    database.getAll('entries'),
    database.getAll('batches'),
    database.getAll('sleep'),
    database.getAll('mood'),
    database.getAll('food'),
    database.getAll('water')
  ]);
  const snapshot: AccountSnapshot = {
    id: createUuid(),
    accountId,
    label: label?.trim() || 'Копия',
    createdAt: Date.now(),
    counts: { entries: entries.length, batches: batches.length, sleep: sleep.length, mood: mood.length, food: food.length, water: water.length },
    payload: { entries, batches, sleep, mood, food, water }
  };
  await database.put('accountSnapshots', snapshot);
  // FIFO: не более SNAPSHOTS_PER_ACCOUNT_LIMIT копий на аккаунт, старшие удаляются первыми.
  const siblings = await database.getAllFromIndex('accountSnapshots', 'by-account', accountId);
  if (siblings.length > SNAPSHOTS_PER_ACCOUNT_LIMIT) {
    const overflow = siblings.sort((a, b) => a.createdAt - b.createdAt).slice(0, siblings.length - SNAPSHOTS_PER_ACCOUNT_LIMIT);
    const tx = database.transaction('accountSnapshots', 'readwrite');
    await Promise.all(overflow.map((snapshot_) => tx.objectStore('accountSnapshots').delete(snapshot_.id)));
    await tx.done;
  }
  return snapshot;
}

export async function deleteAccountSnapshot(snapshotId: string): Promise<void> {
  const database = await initDB();
  await database.delete('accountSnapshots', snapshotId);
}

/** Legacy snapshots contain only six collections. Never replace local changes. */
export async function restoreAccountSnapshot(snapshotId: string): Promise<number> {
  const database = await initDB();
  const tx = database.transaction([...SNAPSHOT_STORES, 'accountSnapshots', 'outbox', 'entrySync'], 'readwrite');
  try {
    const snapshot = await tx.objectStore('accountSnapshots').get(snapshotId);
    if (!snapshot) throw new Error('Копия не найдена');
    const pending = new Set((await tx.objectStore('outbox').getAll()).map(op => op.entityId));
    let added = 0;
    for (const name of SNAPSHOT_STORES) {
      const store = tx.objectStore(name);
      for (const row of snapshot.payload[name]) {
        if (pending.has(row.id) || await store.getKey(row.id) !== undefined) continue;
        if (name === 'entries' && await tx.objectStore('entrySync').getKey(row.id) !== undefined) continue;
        await store.add(row as never);
        added++;
      }
    }
    await tx.done;
    return added;
  } catch (error) {
    try { tx.abort(); } catch { /* already aborted */ }
    await tx.done.catch(() => undefined);
    throw error;
  }
}
