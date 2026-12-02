import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerEntryRecord } from '../contracts/sync';
import type { ConsumptionEntry } from '../types';
import { restoreFromServer } from './restoreSync';
import { closeDB, deleteEntry, getDB, getEntries, getEntryById, getEntrySync, getOutboxOperations } from '../utils/db';

const config = { apiBaseUrl: 'http://sync.test', initData: 'init' };

function serverRecord(entryId: string, overrides: Partial<ServerEntryRecord> = {}): ServerEntryRecord {
  return {
    entryId, revision: 2, deleted: false, updatedAt: '2026-12-01T00:00:00.000Z',
    payload: {
      entryId, substanceId: 'meph', methodId: 'inject',
      amount: { value: 1, unit: 'мл' }, occurredAt: '2026-11-30T10:00:00.000Z', alone: true, notes: 'н'
    },
    ...overrides
  };
}

const localEntry: ConsumptionEntry = {
  id: 'e1', substanceId: 'meph', methodId: 'inject', timestamp: 1, dose: 5, doseUnit: 'мл',
  methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1
};

async function stubFetch(entries: ServerEntryRecord[]): Promise<void> {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ entries }) })));
}

async function reset(): Promise<void> {
  closeDB();
  await new Promise<void>((resolve, reject) => {
    const tryDelete = (attempt: number): void => {
      const request = indexedDB.deleteDatabase('usnee-db');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => { if (attempt >= 20) reject(new Error('blocked')); else setTimeout(() => tryDelete(attempt + 1), 25); };
    };
    tryDelete(0);
  });
}

beforeEach(reset);
afterEach(() => { vi.unstubAllGlobals(); closeDB(); });

describe('restoreFromServer — мерж-дополнение (ADR 0004)', () => {
  it('заполняет отсутствующие: entries + entrySync synced с серверным revision', async () => {
    await stubFetch([serverRecord('s1')]);
    expect(await restoreFromServer({ config })).toEqual({ status: 'ok', restored: 1, skipped: 0 });
    expect((await getEntries()).map((e) => e.id)).toContain('s1');
    const sync = await getEntrySync('s1');
    expect(sync).toMatchObject({ state: 'synced', revision: 2, operationId: 's1' });
    expect((await getEntryById('s1'))?.timestamp).toBe(Date.parse('2026-11-30T10:00:00.000Z'));
  });

  it('не перезаписывает существующую локальную запись', async () => {
    await (await getDB()).put('entries', localEntry);
    await stubFetch([serverRecord('e1')]);
    expect(await restoreFromServer({ config })).toEqual({ status: 'ok', restored: 0, skipped: 1 });
    expect((await getEntryById('e1'))?.dose).toBe(5);
  });

  it('не воскресает tombstone и сущности с живым outbox', async () => {
    await (await getDB()).put('entries', { ...localEntry, id: 'e2' });
    await deleteEntry('e2'); // entries: физически нет, outbox: pending delete
    expect((await getOutboxOperations()).length).toBe(1);
    await stubFetch([serverRecord('e2'), serverRecord('d1', { deleted: true })]);
    expect(await restoreFromServer({ config })).toEqual({ status: 'ok', restored: 0, skipped: 2 });
    expect(await getEntryById('e2')).toBeUndefined();
  });

  it('битый payload пропускается, транспортная ошибка не пишет ничего', async () => {
    await stubFetch([serverRecord('bad', { payload: { entryId: 'bad' } })]);
    expect(await restoreFromServer({ config })).toEqual({ status: 'ok', restored: 0, skipped: 1 });
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    expect(await restoreFromServer({ config })).toEqual({ status: 'error', restored: 0 });
    expect(await getEntries()).toEqual([]);
  });

  it('без конфига транспорта — disabled, fetch не дёргается', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect(await restoreFromServer({ config: null })).toEqual({ status: 'disabled', restored: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
