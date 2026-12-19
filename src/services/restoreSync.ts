import type { ServerEntryRecord } from '../contracts/sync';
import type { BatchMovement, BatchMovementKind } from '../contracts/batch';
import type { Batch, ConsumptionEntry } from '../types';
import { getSyncTransportConfig, type SyncTransportConfig } from './outboxSync';
import { getDB, isConsumptionEntry } from '../utils/db';

export type RestoreResult =
  | { status: 'disabled' | 'error'; restored: 0 }
  | {
      status: 'ok'; restored: number; restoredBatches: number; restoredMovements: number;
      skipped: number; invalid: number;
    };

// Сервер отдаёт окно OFFSET/LIMIT с тем же cap 500 (supabase/functions/sync-operations).
// Короткая страница — конец выдачи.
const SERVER_PAGE = 500;

// Формы ответов GET /api/sync/{batches,batch-movements} — зеркало TABLES.map из Edge Function.
export interface ServerBatchRecord {
  batchId: string; revision: number; deleted: boolean;
  createdAt?: string; updatedAt: string; payload: Record<string, unknown>;
}
export interface ServerMovementRecord {
  movementId: string; batchId: string; entryId: string | null; operationId: string; kind: string;
  deltaMassMg?: number | null; deltaVolumeMl?: number | null; revision: number; createdAt: string;
}

async function fetchAll<T>(config: SyncTransportConfig, route: string, key: string, pageSize: number, signal?: AbortSignal): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const response = await fetch(`${config.apiBaseUrl}${route}?offset=${offset}&limit=${pageSize}`, {
      headers: { 'X-Telegram-Init-Data': config.initData }, signal, cache: 'no-store', redirect: 'error'
    });
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    const page = body ? body[key] : undefined;
    if (!Array.isArray(page)) throw new Error('INVALID_SERVER_RESPONSE');
    all.push(...(page as T[]));
    if (page.length < pageSize) return all;
  }
}

export function listServerEntries(config: SyncTransportConfig, pageSize = SERVER_PAGE, signal?: AbortSignal) {
  return fetchAll<ServerEntryRecord>(config, '/api/sync/entries', 'entries', pageSize, signal);
}

// Payload create-операции → локальная запись. Поля, которые на сервер не уезжали
// (methodDetails, trigger, геолокация), восстановлены быть не могут — пустуют осознанно.
function toEntry(record: ServerEntryRecord, knownSiteIds: ReadonlySet<string>): ConsumptionEntry | null {
  const payload = record.payload;
  const timestamp = payload.occurredAt ? Date.parse(payload.occurredAt) : NaN;
  if (!payload.entryId || !payload.substanceId || !payload.methodId || !payload.amount || !Number.isFinite(timestamp)) return null;
  const updatedAt = Number.isFinite(Date.parse(record.updatedAt)) ? Date.parse(record.updatedAt) : Date.now();
  // Ссылку на точку восстанавливаем только если справочник знает такую точку: висячий siteId
  // хуже пустого. Текстовая подпись места (legacy) сохраняется всегда.
  const siteId = typeof payload.siteId === 'string' && knownSiteIds.has(payload.siteId) ? payload.siteId : undefined;
  const injectionSite = typeof payload.injectionSite === 'string' && payload.injectionSite ? payload.injectionSite : undefined;
  return {
    id: payload.entryId, substanceId: payload.substanceId, substanceName: payload.substanceName,
    methodId: payload.methodId, timestamp, dose: payload.amount.value, doseUnit: payload.amount.unit,
    methodDetails: {
      ...(injectionSite ? { site: injectionSite } : {}),
      ...(payload.methodId === 'inject' && typeof payload.injectionRoute === 'string' ? { route: payload.injectionRoute } : {})
    }, notes: payload.notes, batchId: payload.batchId, alone: payload.alone === true,
    ...(siteId ? { siteId } : {}),
    ...(injectionSite ? { injectionSite } : {}),
    createdAt: updatedAt, updatedAt
  };
}

const MOVEMENT_KINDS: BatchMovementKind[] = ['initial', 'consume', 'refill', 'correction', 'reverse'];

// Payload batch create-операции → легаси Batch. Остаток из payload не берётся никогда —
// он производный от ledger (см. restoreFromServer), серверное поле игнорируется намеренно.
function toBatch(record: ServerBatchRecord): Batch | null {
  const payload = record.payload;
  const id = typeof payload.batchId === 'string' && payload.batchId ? payload.batchId : record.batchId;
  if (!id || typeof payload.substanceId !== 'string' || typeof payload.name !== 'string') return null;
  const totalWeight = Number(payload.totalWeight);
  const concentration = Number(payload.concentration);
  if (!Number.isFinite(totalWeight) || totalWeight <= 0 || !Number.isFinite(concentration) || concentration <= 0) return null;
  const declaredVolume = Number(payload.solutionVolume);
  const createdAt = Date.parse(record.createdAt ?? '') || Date.parse(record.updatedAt ?? '') || Date.now();
  return {
    id, substanceId: payload.substanceId, name: payload.name, totalWeight,
    weightUnit: typeof payload.weightUnit === 'string' ? payload.weightUnit : 'мг',
    solutionVolume: Number.isFinite(declaredVolume) && declaredVolume > 0 ? declaredVolume : totalWeight / concentration,
    volumeUnit: typeof payload.volumeUnit === 'string' ? payload.volumeUnit : 'мл',
    concentration, createdAt, active: payload.active !== false, remaining: totalWeight
  };
}

function toMovement(record: ServerMovementRecord): BatchMovement | null {
  if (!record.movementId || !record.batchId || !record.createdAt) return null;
  if (!MOVEMENT_KINDS.includes(record.kind as BatchMovementKind)) return null;
  const deltaMassMg = record.deltaMassMg === null || record.deltaMassMg === undefined ? undefined : Number(record.deltaMassMg);
  const deltaVolumeMl = record.deltaVolumeMl === null || record.deltaVolumeMl === undefined ? undefined : Number(record.deltaVolumeMl);
  if ((deltaMassMg !== undefined && !Number.isFinite(deltaMassMg)) || (deltaVolumeMl !== undefined && !Number.isFinite(deltaVolumeMl))) return null;
  return {
    id: record.movementId, operationId: record.operationId || record.movementId, batchId: record.batchId,
    ...(record.entryId ? { entryId: record.entryId } : {}),
    kind: record.kind as BatchMovementKind, deltaMassMg, deltaVolumeMl,
    createdAt: record.createdAt, revision: record.revision
  };
}

/**
 * Мерж-дополнение (ADR 0004): сервер занимает только пустые локальные слоты —
 * записи, партии и их движения. Не перезаписывает существующее, не воскресает
 * удалённое (tombstone и живой outbox). Остаток восстановленной партии — из ledger
 * движений (totalWeight + Σ deltaMassMg), не из серверного поля.
 * Движения восстанавливаются только для восстановленных партий: остаток живой локальной
 * партии ведёт outbox-транзакция, чужое движение рассинхронизировало бы поле и ledger.
 * Всё пишется в одной readwrite-транзакции: сбой на любой — откат целиком.
 */
export async function restoreFromServer(options: { config?: SyncTransportConfig | null; pageSize?: number; signal?: AbortSignal } = {}): Promise<RestoreResult> {
  const config = options.config === undefined ? getSyncTransportConfig() : options.config;
  if (!config) return { status: 'disabled', restored: 0 };
  const pageSize = options.pageSize ?? SERVER_PAGE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > SERVER_PAGE || options.signal?.aborted) return { status: 'error', restored: 0 };
  let records: ServerEntryRecord[];
  let batchRecords: ServerBatchRecord[];
  let movementRecords: ServerMovementRecord[];
  try {
    [records, batchRecords, movementRecords] = await Promise.all([
      listServerEntries(config, pageSize, options.signal),
      fetchAll<ServerBatchRecord>(config, '/api/sync/batches', 'batches', pageSize, options.signal),
      fetchAll<ServerMovementRecord>(config, '/api/sync/batch-movements', 'batchMovements', pageSize, options.signal)
    ]);
  } catch {
    return { status: 'error', restored: 0 };
  }
  const database = await getDB();
  const [entries, operations, batches, movements, sites] = await Promise.all([
    database.getAll('entries'), database.getAll('outbox'), database.getAll('batches'), database.getAll('batchMovements'), database.getAll('injectionSites')
  ]);
  const knownSiteIds = new Set(sites.map((site) => site.id));
  const known = new Set(entries.map((entry) => entry.id));
  const inflight = new Set(operations.map((operation) => operation.entityId));
  const knownBatches = new Set(batches.map((batch) => batch.id));
  const knownMovements = new Set(movements.map((movement) => movement.id));
  let skipped = 0;
  let invalid = 0;

  const restoredBatches: Batch[] = [];
  const restoredBatchIds = new Set<string>();
  for (const record of batchRecords) {
    if (record.deleted || knownBatches.has(record.batchId) || inflight.has(record.batchId)) { skipped++; continue; }
    const batch = toBatch(record);
    if (!batch) { invalid++; continue; }
    restoredBatches.push(batch);
    restoredBatchIds.add(batch.id);
  }

  // Остаток производный: ledger = локальные движения + восстановленные серверные.
  const ledger = new Map<string, number>();
  for (const movement of movements) {
    ledger.set(movement.batchId, (ledger.get(movement.batchId) ?? 0) + (movement.deltaMassMg ?? 0));
  }
  const restoredMovements: BatchMovement[] = [];
  for (const record of movementRecords) {
    const blocked = !restoredBatchIds.has(record.batchId) || knownMovements.has(record.movementId)
      || inflight.has(record.movementId) || (!!record.entryId && inflight.has(record.entryId));
    if (blocked) { skipped++; continue; }
    const movement = toMovement(record);
    if (!movement) { invalid++; continue; }
    restoredMovements.push(movement);
    ledger.set(record.batchId, (ledger.get(record.batchId) ?? 0) + (movement.deltaMassMg ?? 0));
  }
  for (const batch of restoredBatches) {
    batch.remaining = Math.max(0, batch.totalWeight + (ledger.get(batch.id) ?? 0));
  }

  const presentBatches = new Set([...knownBatches, ...restoredBatchIds]);
  let restored = 0;
  if (options.signal?.aborted) return { status: 'error', restored: 0 };
  const tx = database.transaction(['entries', 'entrySync', 'outbox', 'batches', 'batchMovements'], 'readwrite');
  const cancel = () => { try { tx.abort(); } catch { /* transaction already ended */ } };
  options.signal?.addEventListener('abort', cancel, { once: true });
  try {
    // Сбой add() прерывает транзакцию; этот же промис awaited ниже — холостой обработчик глушит unhandled rejection.
    tx.done.catch(() => undefined);
    // Capture markers before adding any rows. Duplicate ids inside a server page
    // must still trip add() and roll back the whole restore.
    const protectedIds = new Set([
      ...await tx.objectStore('entrySync').getAllKeys(),
      ...(await tx.objectStore('outbox').getAll()).map(op => op.entityId)
    ]);
    for (const batch of restoredBatches) await tx.objectStore('batches').add(batch);
    for (const movement of restoredMovements) await tx.objectStore('batchMovements').add(movement);
    for (const record of records) {
      if (record.deleted || known.has(record.entryId) || inflight.has(record.entryId)) { skipped++; continue; }
      if (protectedIds.has(record.entryId)) {
        skipped++;
        continue;
      }
      const entry = toEntry(record, knownSiteIds);
      if (!entry || !isConsumptionEntry(entry)) { invalid++; continue; }
      // Партия не восстановилась (tombstone / живой outbox / нет на сервере): битую ссылку
      // обнуляем, потерю помечаем в entrySync.
      const batchLost = entry.batchId !== undefined && !presentBatches.has(entry.batchId);
      if (batchLost) entry.batchId = undefined;
      await tx.objectStore('entries').add(entry);
      await tx.objectStore('entrySync').put({
        entityId: entry.id, operationId: entry.id, createOperationId: entry.id,
        state: 'synced', revision: record.revision, lastSyncedAt: record.updatedAt,
        ...(batchLost ? { batchLostAt: new Date().toISOString() } : {})
      });
      restored++;
    }
    await tx.done;
  } catch {
    cancel();
    return { status: 'error', restored: 0 };
  } finally {
    options.signal?.removeEventListener('abort', cancel);
  }
  if (restored + restoredBatches.length + restoredMovements.length > 0) window.dispatchEvent(new Event('usnee:sync-changed'));
  return {
    status: 'ok', restored, restoredBatches: restoredBatches.length,
    restoredMovements: restoredMovements.length, skipped, invalid
  };
}
