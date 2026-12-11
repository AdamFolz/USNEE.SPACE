import { openDB } from 'idb';
import type { IDBPDatabase } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import type { Batch, ConsumptionEntry } from '../types';
import {
  SCHEMA_VERSION,
  USER_DATA_STORES,
  WIPE_BACKUP_VERSION,
  clearAllData,
  closeDB,
  createEntryTransaction,
  deleteInjectionSite,
  getDB,
  getEntries,
  getInjectionSite,
  getInjectionSites,
  getInjectionSitesByZone,
  putInjectionSite,
  restoreWipeBackup,
  reverseEntryTransaction,
  updateEntryDetailsTransaction
} from './db';
import type { USNEEDB } from './db';
import { prepareRecordCommand } from '../services/recordPersistence';
import {
  createInjectionSite,
  deriveSiteUsages,
  getSiteBoard,
  getSiteHistory,
  listInjectionSites,
  renameInjectionSite
} from '../domain/injectionSites';

const DAY = 24 * 3600_000;
const batch: Batch = { id: 'b1', substanceId: 'meph', name: '№014', totalWeight: 400, weightUnit: 'мг', solutionVolume: 20, volumeUnit: 'мл', concentration: 20, createdAt: 1, active: true, remaining: 260 };

/** Схема v4 целиком — как в db.ts до шага 10. Правим синхронно со схемой. */
async function openV4Database(): Promise<IDBPDatabase<USNEEDB>> {
  return openDB<USNEEDB>('usnee-db', 4, {
    upgrade(database) {
      const entries = database.createObjectStore('entries', { keyPath: 'id' });
      entries.createIndex('by-timestamp', 'timestamp');
      entries.createIndex('by-substance', 'substanceId');
      database.createObjectStore('batches', { keyPath: 'id' });
      for (const name of ['sleep', 'mood', 'food', 'water', 'nors'] as const) database.createObjectStore(name, { keyPath: 'id' });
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
      database.createObjectStore('accounts', { keyPath: 'id' });
      const snapshots = database.createObjectStore('accountSnapshots', { keyPath: 'id' });
      snapshots.createIndex('by-account', 'accountId');
      database.createObjectStore('wipeBackups', { keyPath: 'id' });
    }
  });
}

/** Запись в формате v4: без siteId (поля ещё не существовало). */
function legacyEntry(id: string, timestamp: number): ConsumptionEntry {
  return {
    id, substanceId: 'meph', substanceName: 'Мефедрон', methodId: 'inject', methodName: 'Инъекция',
    timestamp, dose: 1, doseUnit: 'мл', methodDetails: { site: 'Вена локтя' }, alone: true,
    injectionSite: 'Вена локтя', createdAt: timestamp, updatedAt: timestamp
  };
}

async function wipeEverything(): Promise<void> {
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

beforeEach(wipeEverything);
afterEach(() => closeDB());

describe('миграция схемы v4 → v5 (карта мест)', () => {
  it('версия схемы поднята, новый стор классифицирован как данные пользователя', async () => {
    expect(SCHEMA_VERSION).toBe(5);
    expect(USER_DATA_STORES).toContain('injectionSites');
    const db = await getDB();
    expect(db.version).toBe(5);
    expect(db.objectStoreNames.contains('injectionSites')).toBe(true);
    const tx = db.transaction('injectionSites');
    expect([...tx.objectStore('injectionSites').indexNames]).toContain('by-zone');
  });

  it('непустая v4-база после миграции сохраняет все данные, injectionSites пуст', async () => {
    const legacy = await openV4Database();
    await legacy.put('entries', legacyEntry('old-1', 1_700_000_000_000));
    await legacy.put('entries', legacyEntry('old-2', 1_700_000_100_000));
    await legacy.put('batches', batch);
    await legacy.put('mood', { id: 'm1', timestamp: 1_700_000_000_000, mood: 'neutral', intensity: 3 });
    await legacy.put('outbox', { operationId: 'op-1', entityId: 'old-1', entityType: 'entry', kind: 'create', baseRevision: 0, payload: {}, createdAt: '2026-01-01T00:00:00.000Z', attempts: 0 });
    await legacy.put('entrySync', { entityId: 'old-1', operationId: 'op-1', createOperationId: 'op-1', state: 'pending', revision: 0 });
    await legacy.put('batchMovements', { id: 'mv-1', operationId: 'op-1', batchId: 'b1', entryId: 'old-1', kind: 'consume', deltaMassMg: -20, createdAt: '2026-01-01T00:00:00.000Z', revision: 0 });
    await legacy.put('accounts', { id: 'acc-1', name: 'Акк', createdAt: 1, updatedAt: 1 });
    await legacy.put('accountSnapshots', { id: 'sn-1', accountId: 'acc-1', label: 'копия', createdAt: 1, counts: { entries: 0, batches: 0, sleep: 0, mood: 0, food: 0, water: 0 }, payload: { entries: [], batches: [], sleep: [], mood: [], food: [], water: [] } });
    await legacy.put('wipeBackups', { id: 'latest', backupVersion: WIPE_BACKUP_VERSION, wipedAt: 1, payload: { stores: { entries: [legacyEntry('dumped', 1)] } as never } });
    legacy.close();

    const db = await getDB();
    expect(db.version).toBe(5);
    // Данные v4 целы.
    expect((await getEntries()).map((entry) => entry.id).sort()).toEqual(['old-1', 'old-2']);
    expect(await db.get('batches', 'b1')).toEqual(batch);
    expect(await db.get('mood', 'm1')).toBeTruthy();
    expect(await db.get('outbox', 'op-1')).toBeTruthy();
    expect(await db.get('entrySync', 'old-1')).toMatchObject({ state: 'pending', revision: 0 });
    expect(await db.getAll('batchMovements')).toHaveLength(1);
    expect(await db.get('accounts', 'acc-1')).toBeTruthy();
    expect(await db.get('accountSnapshots', 'sn-1')).toBeTruthy();
    expect(await db.get('wipeBackups', 'latest')).toBeTruthy();
    // Новый стор пуст, а не заполнен мусором.
    expect(await db.getAll('injectionSites')).toEqual([]);
  });

  it('v4-записи без siteId читаются, производные не падают, висячих точек нет', async () => {
    const legacy = await openV4Database();
    await legacy.put('entries', legacyEntry('old-1', 1_700_000_000_000));
    legacy.close();

    const db = await getDB();
    const loaded = await db.get('entries', 'old-1');
    expect(loaded).toBeTruthy();
    expect(loaded!.siteId).toBeUndefined();

    const entries = await getEntries();
    expect(deriveSiteUsages(entries).size).toBe(0);

    const board = await getSiteBoard();
    expect(board.zones.map((zone) => zone.zone.id)).toContain('forearms');
    expect(board.zones.every((zone) => zone.sites.length === 0)).toBe(true);
    expect(board.orphanUsages).toEqual([]);
  });
});

describe('siteId на записях и справочник injectionSites', () => {
  it('put в keyPath-стор: значение само задаёт ключ', async () => {
    const site = await createInjectionSite({ zoneId: 'forearms', label: 'левое предплечье', id: 's1', now: 10 });
    expect(site.id).toBe('s1');
    expect(await getInjectionSite('s1')).toEqual(site);
    await putInjectionSite({ ...site, label: 'предплечье (левое)', updatedAt: 20 });
    expect(await getInjectionSite('s1')).toMatchObject({ label: 'предплечье (левое)', updatedAt: 20, createdAt: 10 });
    expect(await listInjectionSites()).toHaveLength(1);
  });

  it('неизвестная зона отклоняется, битых строк в справочнике не появляется', async () => {
    await expect(createInjectionSite({ zoneId: 'lazy-vein' as never, id: 'bad' })).rejects.toThrow('UNKNOWN_SITE_ZONE');
    expect(await getInjectionSite('bad')).toBeUndefined();
  });

  it('индекс by-zone отдаёт точки зоны, порядок — по createdAt', async () => {
    await createInjectionSite({ zoneId: 'elbows', id: 'e2', now: 20 });
    await createInjectionSite({ zoneId: 'elbows', id: 'e1', now: 10 });
    await createInjectionSite({ zoneId: 'hands', id: 'h1', now: 15 });
    expect((await getInjectionSitesByZone('elbows')).map((site) => site.id)).toEqual(['e1', 'e2']);
    expect((await getInjectionSitesByZone('hands')).map((site) => site.id)).toEqual(['h1']);
    expect(await getInjectionSitesByZone('neck')).toEqual([]);
  });

  it('запись создаётся со siteId, правка деталей ссылку сохраняет', async () => {
    await createInjectionSite({ zoneId: 'forearms', id: 's1', now: 10 });
    const command = prepareRecordCommand(
      { substanceId: 'meph', methodId: 'inject', amountInput: '1', amountUnit: 'мл', occurredAt: Date.now(), alone: true, siteId: 's1' },
      null,
      { entryId: 'e1', operationId: 'o1' }
    );
    expect(command.entry.siteId).toBe('s1');
    expect(await createEntryTransaction(command)).toBe('created');
    const db = await getDB();
    expect((await db.get('entries', 'e1'))?.siteId).toBe('s1');

    const updated = await updateEntryDetailsTransaction('e1', Date.now() - 1000, 'заметка');
    expect(updated.siteId).toBe('s1');
    expect((await db.get('entries', 'e1'))?.siteId).toBe('s1');
  });

  it('draft без siteId не добавляет ключа siteId в запись (формат v4 не mutated)', async () => {
    const command = prepareRecordCommand(
      { substanceId: 'meph', methodId: 'inject', amountInput: '1', amountUnit: 'мл', occurredAt: Date.now(), alone: true },
      null, { entryId: 'e-no-site', operationId: 'o-no-site' }
    );
    expect('siteId' in command.entry).toBe(false);
  });

  it('последняя живая запись точки — производная; снятая запись не считается', async () => {
    const old = Date.now() - 40 * DAY;
    const recent = Date.now() - 3600_000;
    await createInjectionSite({ zoneId: 'elbows', id: 's1', now: 1 });
    const first = prepareRecordCommand({ substanceId: 'meph', methodId: 'inject', amountInput: '1', amountUnit: 'мл', occurredAt: old, alone: true, siteId: 's1' }, null, { entryId: 'e-old', operationId: 'o-old' });
    const second = prepareRecordCommand({ substanceId: 'meph', methodId: 'inject', amountInput: '1', amountUnit: 'мл', occurredAt: recent, alone: true, siteId: 's1' }, null, { entryId: 'e-new', operationId: 'o-new' });
    await createEntryTransaction(first);
    await createEntryTransaction(second);

    const usageA = (await getSiteHistory('s1')).usage;
    expect(usageA.uses).toBe(2);
    expect(usageA.lastEntryId).toBe('e-new');
    expect(usageA.firstUsedAt).toBe(old);
    expect(usageA.state).toBe('just-used');
    expect((await getSiteHistory('s1')).totalLiveEntries).toBe(2);

    // Отмена записи (reversedAt) выводит её из производных: второго источника истины нет,
    // расходиться нечему — состояние пересчитывается из живых записей.
    await reverseEntryTransaction({
      entryId: 'e-new',
      reverseOperation: { operationId: 'r1', entityId: 'e-new', entityType: 'entry', kind: 'reverse', baseRevision: 0, payload: {}, createdAt: new Date().toISOString(), attempts: 0 }
    });
    const usageB = (await getSiteHistory('s1')).usage;
    expect(usageB.uses).toBe(1);
    expect(usageB.lastEntryId).toBe('e-old');
    expect(usageB.state).toBe('long-resting');
  });

  it('удаление точки оставляет висячий siteId на записях и не ломает чтение', async () => {
    await createInjectionSite({ zoneId: 'hands', id: 'gone', now: 1 });
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'inject', amountInput: '1', amountUnit: 'мл', occurredAt: Date.now(), alone: true, siteId: 'gone' }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);

    const result = await deleteInjectionSite('gone');
    expect(result).toEqual({ removed: true, entriesStillReferencing: 1 });
    expect(await getInjectionSite('gone')).toBeUndefined();

    const db = await getDB();
    expect((await db.get('entries', 'e1'))?.siteId).toBe('gone');
    const board = await getSiteBoard();
    expect(board.zones.reduce((sum, zone) => sum + zone.sites.length, 0)).toBe(0);
    // usage живёт в записях: справочник — только имена, поэтому статистика не потерялась
    expect(board.orphanUsages.map((usage) => usage.siteId)).toContain('gone');
  });

  it('битая зона в строке справочника (чужой импорт) не теряет точку: она в «другое»', async () => {
    await putInjectionSite({ id: 'weird', zoneId: 'armpit' as never, createdAt: 1, updatedAt: 1 });
    const board = await getSiteBoard();
    const other = board.zones.find((zone) => zone.zone.id === 'other')!;
    expect(other.sites.map((card) => card.site.id)).toEqual(['weird']);
    expect(other.sites[0].displayLabel).toBe('другое');
  });

  it('renameInjectionSite меняет подпись и updatedAt, неизвестный id — undefined', async () => {
    await createInjectionSite({ zoneId: 'groin', id: 'g1', now: 1 });
    expect(await renameInjectionSite('g1', '  пах (левый)  ', 50)).toMatchObject({ label: 'пах (левый)', updatedAt: 50, createdAt: 1 });
    expect(await renameInjectionSite('nope', 'x')).toBeUndefined();
  });
});

describe('вайп и дамп: injectionSites — пользовательские данные', () => {
  it('дамп вайпа формата v1 (без ключа injectionSites) восстанавливается без ошибок', async () => {
    const db = await getDB();
    await db.put('wipeBackups', {
      id: 'latest', backupVersion: WIPE_BACKUP_VERSION, wipedAt: 1,
      payload: { stores: { entries: [legacyEntry('old-9', 1_700_000_000_000)] } as never }
    });
    expect(await restoreWipeBackup()).toBe(1);
    expect((await getEntries()).map((entry) => entry.id)).toEqual(['old-9']);
    expect(await getInjectionSites()).toEqual([]);
  });

  it('clearAllData стирает точки, дамп вайпа их содержит, restore возвращает', async () => {
    await createInjectionSite({ zoneId: 'feet', id: 'f1', now: 5 });
    await createInjectionSite({ zoneId: 'neck', id: 'n1', now: 6 });

    await clearAllData();
    expect(await getInjectionSites()).toEqual([]);
    expect(await getEntries()).toEqual([]);

    const db = await getDB();
    const backup = await db.get('wipeBackups', 'latest');
    expect(backup).toBeTruthy();
    expect((backup!.payload.stores as Record<string, unknown[]>).injectionSites).toHaveLength(2);

    expect(await restoreWipeBackup()).toBeGreaterThanOrEqual(2);
    expect((await getInjectionSites()).map((site) => site.id).sort()).toEqual(['f1', 'n1']);
  });
});
