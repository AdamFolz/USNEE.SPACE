import type { ServerEntryRecord } from '../contracts/sync';
import type { ConsumptionEntry } from '../types';
import { getSyncTransportConfig, type SyncTransportConfig } from './outboxSync';
import { getDB, isConsumptionEntry } from '../utils/db';

export type RestoreResult =
  | { status: 'disabled' | 'error'; restored: 0 }
  | { status: 'ok'; restored: number; skipped: number; invalid: number };

// Сервер отдаёт окно OFFSET/LIMIT с тем же cap 500 (supabase/functions/sync-operations).
// Короткая страница — конец выдачи.
const SERVER_PAGE = 500;

async function fetchAllServerEntries(config: SyncTransportConfig, pageSize: number): Promise<ServerEntryRecord[]> {
  const all: ServerEntryRecord[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const response = await fetch(`${config.apiBaseUrl}/api/sync/entries?offset=${offset}&limit=${pageSize}`, {
      headers: { 'X-Telegram-Init-Data': config.initData }
    });
    if (!response.ok) throw new Error(`HTTP_${response.status}`);
    const body = await response.json().catch(() => null) as { entries?: unknown } | null;
    if (!body || !Array.isArray(body.entries)) throw new Error('INVALID_SERVER_RESPONSE');
    const page = body.entries as ServerEntryRecord[];
    all.push(...page);
    if (page.length < pageSize) return all;
  }
}

// Payload create-операции → локальная запись. Поля, которые на сервер не уезжали
// (methodDetails, trigger, геолокация), восстановлены быть не могут — пустуют осознанно.
function toEntry(record: ServerEntryRecord): ConsumptionEntry | null {
  const payload = record.payload;
  const timestamp = payload.occurredAt ? Date.parse(payload.occurredAt) : NaN;
  if (!payload.entryId || !payload.substanceId || !payload.methodId || !payload.amount || !Number.isFinite(timestamp)) return null;
  const updatedAt = Number.isFinite(Date.parse(record.updatedAt)) ? Date.parse(record.updatedAt) : Date.now();
  return {
    id: payload.entryId, substanceId: payload.substanceId, substanceName: payload.substanceName,
    methodId: payload.methodId, timestamp, dose: payload.amount.value, doseUnit: payload.amount.unit,
    methodDetails: {}, notes: payload.notes, batchId: payload.batchId, alone: payload.alone === true,
    createdAt: updatedAt, updatedAt
  };
}

/**
 * Мерж-дополнение (ADR 0004): сервер занимает только пустые локальные слоты.
 * Не перезаписивает существующее, не воскресает удалённое (tombstone и живой outbox).
 * Все записи пишутся в одной readwrite-транзакции: сбой на любой — откат целиком.
 */
export async function restoreFromServer(options: { config?: SyncTransportConfig | null; pageSize?: number } = {}): Promise<RestoreResult> {
  const config = options.config === undefined ? getSyncTransportConfig() : options.config;
  if (!config) return { status: 'disabled', restored: 0 };
  const pageSize = options.pageSize ?? SERVER_PAGE;
  let records: ServerEntryRecord[];
  try {
    records = await fetchAllServerEntries(config, pageSize);
  } catch {
    return { status: 'error', restored: 0 };
  }
  const database = await getDB();
  const [entries, operations, batches] = await Promise.all([
    database.getAll('entries'), database.getAll('outbox'), database.getAll('batches')
  ]);
  const known = new Set(entries.map((entry) => entry.id));
  const inflight = new Set(operations.map((operation) => operation.entityId));
  const knownBatches = new Set(batches.map((batch) => batch.id));
  let restored = 0;
  let skipped = 0;
  let invalid = 0;
  try {
    const tx = database.transaction(['entries', 'entrySync'], 'readwrite');
    // Сбой add() прерывает транзакцию; этот же промис awaited ниже — холостой обработчик глушит unhandled rejection.
    tx.done.catch(() => undefined);
    for (const record of records) {
      if (record.deleted || known.has(record.entryId) || inflight.has(record.entryId)) { skipped++; continue; }
      const entry = toEntry(record);
      if (!entry || !isConsumptionEntry(entry)) { invalid++; continue; }
      // Партии на сервер не уезжают: битую ссылку обнуляем, потерю помечаем в entrySync.
      const batchLost = entry.batchId !== undefined && !knownBatches.has(entry.batchId);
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
    return { status: 'error', restored: 0 };
  }
  if (restored > 0) window.dispatchEvent(new Event('usnee:sync-changed'));
  return { status: 'ok', restored, skipped, invalid };
}
