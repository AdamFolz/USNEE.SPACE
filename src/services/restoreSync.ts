import type { ServerEntryRecord } from '../contracts/sync';
import type { ConsumptionEntry } from '../types';
import { getSyncTransportConfig, type SyncTransportConfig } from './outboxSync';
import { getDB, isConsumptionEntry } from '../utils/db';

export type RestoreResult =
  | { status: 'disabled' | 'error'; restored: 0 }
  | { status: 'ok'; restored: number; skipped: number };

async function fetchServerEntries(config: SyncTransportConfig): Promise<ServerEntryRecord[]> {
  const response = await fetch(`${config.apiBaseUrl}/api/sync/entries`, {
    headers: { 'X-Telegram-Init-Data': config.initData }
  });
  if (!response.ok) throw new Error(`HTTP_${response.status}`);
  const body = await response.json().catch(() => null) as { entries?: unknown } | null;
  if (!body || !Array.isArray(body.entries)) throw new Error('INVALID_SERVER_RESPONSE');
  return body.entries as ServerEntryRecord[];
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
 */
export async function restoreFromServer(options: { config?: SyncTransportConfig | null } = {}): Promise<RestoreResult> {
  const config = options.config === undefined ? getSyncTransportConfig() : options.config;
  if (!config) return { status: 'disabled', restored: 0 };
  let records: ServerEntryRecord[];
  try {
    records = await fetchServerEntries(config);
  } catch {
    return { status: 'error', restored: 0 };
  }
  const database = await getDB();
  const [entries, operations] = await Promise.all([database.getAll('entries'), database.getAll('outbox')]);
  const known = new Set(entries.map((entry) => entry.id));
  const inflight = new Set(operations.map((operation) => operation.entityId));
  let restored = 0;
  let skipped = 0;
  const tx = database.transaction(['entries', 'entrySync'], 'readwrite');
  for (const record of records) {
    const entry = record.deleted ? null : (!known.has(record.entryId) && !inflight.has(record.entryId) ? toEntry(record) : null);
    if (!entry || !isConsumptionEntry(entry)) { skipped++; continue; }
    await tx.objectStore('entries').add(entry);
    await tx.objectStore('entrySync').put({
      entityId: entry.id, operationId: entry.id, createOperationId: entry.id,
      state: 'synced', revision: record.revision, lastSyncedAt: record.updatedAt
    });
    restored++;
  }
  await tx.done;
  if (restored > 0) window.dispatchEvent(new Event('usnee:sync-changed'));
  return { status: 'ok', restored, skipped };
}
