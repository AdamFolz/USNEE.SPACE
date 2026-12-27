import type { EntrySyncRecord } from '../contracts/persistence';
import type { CreateEntryOperation, OutboxOperation } from '../contracts/sync';
import type { ConsumptionEntry } from '../types';
import { getDB } from '../utils/db';
import { createUuid } from '../utils/ids';
import type { SyncTransportConfig } from './outboxSync';
import { listServerEntries } from './restoreSync';

function eligibleEntries(entries: ConsumptionEntry[], sync: EntrySyncRecord[], queue: OutboxOperation[], serverIds: ReadonlySet<string>) {
  const excluded = new Set(serverIds);
  for (const row of sync) {
    if (row.revision > 0 || row.state === 'synced' || row.state === 'local-only') excluded.add(row.entityId);
  }
  for (const operation of queue) {
    if (operation.entityType === 'entry' && (operation.blocked || operation.attempts > 0)) excluded.add(operation.entityId);
  }
  return entries.filter(entry => !entry.reversedAt && Number.isFinite(new Date(entry.timestamp).getTime()) && !excluded.has(entry.id));
}

export async function prepareFirstSync(config: SyncTransportConfig, signal: AbortSignal): Promise<void> {
  const server = await listServerEntries(config, undefined, signal);
  const serverIds = new Set(server.map(entry => entry.entryId));
  const database = await getDB();
  signal.throwIfAborted();
  const tx = database.transaction(['entries', 'entrySync', 'outbox'], 'readwrite');
  const cancel = () => { try { tx.abort(); } catch { /* transaction already ended */ } };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    void tx.done.catch(() => undefined);
    const outbox = tx.objectStore('outbox');
    const syncStore = tx.objectStore('entrySync');
    const [entries, sync, queue] = await Promise.all([tx.objectStore('entries').getAll(), syncStore.getAll(), outbox.getAll()]);
    signal.throwIfAborted();
    const approvedEntries = eligibleEntries(entries, sync, queue, serverIds);
    const approvedIds = new Set(approvedEntries.map(entry => entry.id));

    const blockedAt = new Date().toISOString();
    const syncById = new Map(sync.map(row => [row.entityId, row]));
    const pending = new Map<string, OutboxOperation[]>();
    for (const operation of queue) {
      if (operation.entityType === 'entry' && approvedIds.has(operation.entityId)) {
        const operations = pending.get(operation.entityId) ?? [];
        operations.push(operation);
        pending.set(operation.entityId, operations);
      } else if (!operation.blocked) {
        const errorCode = operation.kind === 'create' && operation.entityType === 'entry' && serverIds.has(operation.entityId)
          ? 'ALREADY_EXISTS' : 'SYNC_REVIEW';
        await outbox.put({ ...operation, blocked: { errorCode, blockedAt } });
        const current = operation.entityType === 'entry' ? syncById.get(operation.entityId) : undefined;
        if (current?.operationId === operation.operationId) await syncStore.put({ ...current, state: 'blocked', errorCode });
      }
    }

    for (const entry of approvedEntries) {
      const operations = pending.get(entry.id) ?? [];
      if (operations.some(operation => operation.kind === 'create')) continue;
      const operationId = createUuid();
      const first = operations.reduce((time, operation) => Math.min(time, Date.parse(operation.createdAt)), Date.now());
      const operation: CreateEntryOperation = {
        operationId, entityId: entry.id, entityType: 'entry', kind: 'create', baseRevision: 0,
        createdAt: new Date(Number.isFinite(first) ? first - 1 : 0).toISOString(), attempts: 0,
        payload: {
          entryId: entry.id, substanceId: entry.substanceId, substanceName: entry.substanceName, methodId: entry.methodId,
          amount: { value: entry.dose, unit: entry.doseUnit }, occurredAt: new Date(entry.timestamp).toISOString(), alone: entry.alone,
          batchId: entry.batchId, notes: entry.notes, siteId: entry.siteId, injectionSite: entry.injectionSite,
          ...(entry.methodId === 'inject' && typeof entry.methodDetails?.route === 'string'
            ? { injectionRoute: entry.methodDetails.route } : {})
        }
      };
      await outbox.add(operation);
      const prior = syncById.get(entry.id);
      await syncStore.put({
        ...prior, entityId: entry.id, operationId: operations.length ? prior?.operationId ?? operationId : operationId,
        createOperationId: operationId, revision: 0, state: 'pending', errorCode: undefined
      });
    }
    await tx.done;
  } catch (error) {
    cancel();
    await tx.done.catch(() => undefined);
    // Consistency: a revoked session must leave no partially prepared queue.
    if (signal.aborted) signal.throwIfAborted();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
