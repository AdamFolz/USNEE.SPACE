import { useEffect, useState } from 'react';
import type { EntrySyncRecord } from '../contracts/persistence';
import type { OutboxOperation, SyncState } from '../contracts/sync';
import { getSyncTransportConfig } from '../services/outboxSync';
import { getDB } from '../utils/db';

export type HomeSyncSnapshot = { state: SyncState; pendingCount: number; lastConfirmedAt?: string };
const local: HomeSyncSnapshot = { state: 'local-only', pendingCount: 0 };

// Read-only summary of entry metadata, not proof of sync for wellness data or other stores.
export function summarizeEntrySync(ids: string[], records: EntrySyncRecord[], operations: OutboxOperation[], reconciled: boolean): HomeSyncSnapshot {
  const queue = operations.filter((op) => op.entityType === 'entry');
  const relevantIds = new Set([...ids, ...queue.map((op) => op.entityId)]);
  const relevant = records.filter((row) => relevantIds.has(row.entityId));
  const confirmed = records.filter((row) => row.revision > 0 && row.lastSyncedAt && Number.isFinite(Date.parse(row.lastSyncedAt)));
  const last = confirmed.reduce<string | undefined>((latest, row) => !latest || Date.parse(row.lastSyncedAt!) > Date.parse(latest) ? row.lastSyncedAt : latest, undefined);
  const base = { pendingCount: queue.length, lastConfirmedAt: last };
  if (relevant.some((row) => row.divergedAt || row.state === 'conflicted')) return { ...base, state: 'conflicted' };
  if (queue.some((op) => op.blocked) || relevant.some((row) => row.state === 'blocked')) return { ...base, state: 'blocked' };
  if (relevant.some((row) => row.state === 'failed')) return { ...base, state: 'failed' };
  if (relevant.some((row) => row.state === 'syncing')) return { ...base, state: 'syncing' };
  if (queue.length || relevant.some((row) => row.state === 'pending') || !reconciled) return { ...base, state: 'pending' };
  const acknowledgedIds = new Set(confirmed.filter((row) => row.state === 'synced').map((row) => row.entityId));
  return { ...base, state: ids.length > 0 && ids.every((id) => acknowledgedIds.has(id)) ? 'synced' : 'local-only' };
}

export function useHomeSyncStatus(enabled: boolean, reconciled: boolean): HomeSyncSnapshot {
  const [snapshot, setSnapshot] = useState(local);
  useEffect(() => {
    if (!enabled) { setSnapshot(local); return; }
    let request = 0;
    const refresh = async () => {
      const current = ++request;
      if (!getSyncTransportConfig()) {
        setSnapshot({ state: 'blocked', pendingCount: 0 });
        return;
      }
      // Do not retain a stale green indicator across an outbox/restore event.
      setSnapshot(local);
      try {
        const tx = (await getDB()).transaction(['entries', 'entrySync', 'outbox'], 'readonly');
        const [ids, records, operations] = await Promise.all([
          tx.objectStore('entries').getAllKeys(), tx.objectStore('entrySync').getAll(), tx.objectStore('outbox').getAll()
        ]);
        await tx.done;
        if (request === current) setSnapshot(summarizeEntrySync(ids, records, operations, reconciled));
      } catch {
        if (request === current) setSnapshot({ state: 'failed', pendingCount: 0 });
      }
    };
    const events = ['usnee:sync-changed', 'usnee:outbox-changed', 'usnee:restored', 'online'];
    void refresh();
    events.forEach((event) => window.addEventListener(event, refresh));
    return () => { request++; events.forEach((event) => window.removeEventListener(event, refresh)); };
  }, [enabled, reconciled]);
  return enabled ? snapshot : local;
}
