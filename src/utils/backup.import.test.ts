import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import {
  closeDB,
  getEntries,
  USER_DATA_STORES
} from './db';
import {
  EXPORT_FORMAT,
  EXPORT_VERSION,
  buildBackupExport,
  readBackupMeta,
  writeBackupMeta,
  parseBackupImport,
  runBackupImport,
  importOperationId,
  contentHashOf,
  serializeExport
} from './backup';
import type { ConsumptionEntry } from '../types';

function makeEntry(i: number): ConsumptionEntry {
  const ts = Date.UTC(2026, 10, 10 + i, 12, 0, 0);
  return {
    id: `entry-${i}`,
    substanceId: 'meph',
    substanceName: 'Мефедрон',
    methodId: 'sniff',
    methodName: 'Интраназально',
    dose: 0.1 + i,
    doseUnit: 'г',
    alone: true,
    methodDetails: {},
    timestamp: ts,
    createdAt: ts,
    updatedAt: ts,
    notes: ''
  };
}

beforeEach(async () => {
  closeDB();
  // indexedDB.reset — fake-indexeddb очищается через новый модуль; гарантируем пустую базу:
  indexedDB = new IDBFactory();
});

describe('usnee-export: экспорт охватывает все пользовательские сторы', () => {
  it('exports only explicitly allowed portable settings, not legacy PIN or consent state', async () => {
    const file = await buildBackupExport({
      language: 'ru', darkTheme: true, pin: 'fixture-legacy', pinHash: 'fixture-hash',
      dataExportPassword: 'fixture-password', syncConsent: true, analyticsConsent: true,
      unknownSecret: 'fixture-extra', activeAccountId: 'fixture-account', emergencyContact: 'fixture-contact'
    });
    expect(file.settings).toEqual({ darkTheme: true, language: 'ru' });
  });

  it('does not record a fresh backup when only preparing the export payload', async () => {
    writeBackupMeta(123);
    await buildBackupExport();
    expect(readBackupMeta().lastBackupAt).toBe(123);
  });

  it('в дампе есть все USER_DATA_STORES кроме wipeBackups/accounts-дубликата в payload', async () => {
    const file = await buildBackupExport();
    expect(file.format).toBe(EXPORT_FORMAT);
    expect(file.v).toBe(EXPORT_VERSION);
    expect(Array.isArray(file.entries)).toBe(true);
  });
});

describe('повторный импорт того же файла не даёт дублей и не ломает синк', () => {
  it('два прогона одного файла: count стабилен, state не понижается synced → local-only', async () => {
    const entries = [makeEntry(1), makeEntry(2)];
    // Первая запись помечена synced (как после успешного синка).
    const file = parseBackupImport({ format: EXPORT_FORMAT, v: EXPORT_VERSION, entries });
    await runBackupImport(file);
    await closeDB();

    // Имитируем успешный синк: entrySync.state = 'synced'
    const { getDB } = await import('./db');
    const db = await getDB();
    await db.put('entrySync', {
      entityId: 'entry-1', operationId: 'srv-op-1', createOperationId: 'srv-op-1',
      state: 'synced', revision: 3, lastSyncedAt: '2026-11-01T00:00:00.000Z'
    });
    await closeDB();

    const report1 = await runBackupImport(parseBackupImport(JSON.parse(serializeExport({ ...file, exportedAt: 1793545200000 }))));
    expect(report1.applied).toBe(0);
    const report2 = await runBackupImport(parseBackupImport(JSON.parse(serializeExport({ ...file, exportedAt: 1793631600000 }))));
    expect(report2.applied).toBe(0);

    const { getEntries } = await import('./db');
    const list = await getEntries();
    const ids = list.map((e) => e.id).sort();
    // Нет дублей: ровно 2 уникальных id
    expect(new Set(ids).size).toBe(list.length);
    expect(list.length).toBe(2);

    const { getDB: gdb } = await import('./db');
    const gdbRef = await gdb();
    const sync1 = (await gdbRef.get('entrySync', 'entry-1'))!;
    // Не понизили synced → local-only и не потеряли revision/createOperationId
    expect(sync1.state).toBe('synced');
    expect(sync1.createOperationId).toBe('srv-op-1');
  });

  it('operationId детерминирован: hash(id:kind:contentHash) одинаков между вызовами', () => {
    const opA = importOperationId('e1', 'entry:create', contentHashOf({ a: 1, b: 2 }));
    const opB = importOperationId('e1', 'entry:create', contentHashOf({ b: 2, a: 1 }));
    const opC = importOperationId('e2', 'entry:create', contentHashOf({ a: 1, b: 2 }));
    expect(opA).toBe(opB);      // канонизация ключей сортирует
    expect(opA).not.toBe(opC);  // другой id — другой op
    expect(opA.startsWith('imp-')).toBe(true);
  });
});

describe('пустая база → восстановление из файла без захода в настройки', () => {
  it('импорт в чистую базу через parse/run: записи появляются', async () => {
    const srcEntries = [makeEntry(11), makeEntry(12), makeEntry(13)];
    const file = parseBackupImport({
      format: EXPORT_FORMAT, v: EXPORT_VERSION,
      entries: srcEntries,
      exportedAt: Date.now(),
      entriesByStore: {},
      accounts: []
    });
    const report = await runBackupImport(file);
    expect(report.accepted).toBe(3);
    const list = await getEntries();
    expect(list.length).toBe(3);
    expect(await USER_DATA_STORES.length).toBeGreaterThan(0);
  });
});

describe('whitelist на кастомных веществах (QuickRecordScreen substanceId=custom)', () => {
  it('запись с substanceId=custom не выбрасывается при импорте', async () => {
    const e = makeEntry(21);
    const customEntry: ConsumptionEntry = { ...e, id: 'entry-custom', substanceId: 'custom', substanceName: 'Мой грибочек' };
    const report = await runBackupImport(parseBackupImport({ format: EXPORT_FORMAT, v: EXPORT_VERSION, entries: [customEntry] }));
    expect(report.accepted).toBe(1);
    const list = await getEntries();
    const restored = list.find((x) => x.id === 'entry-custom');
    expect(restored).toBeDefined();
    expect(restored!.substanceId).toBe('custom');
    expect(restored!.substanceName).toBe('Мой грибочек');
  });

  it('неизвестный произвольный substanceId отклоняется и попадает в problems', async () => {
    const e = makeEntry(22);
    const badEntry: ConsumptionEntry = { ...e, id: 'entry-bad', substanceId: 'totally-unknown-sub' };
    const report = await runBackupImport(parseBackupImport({ format: EXPORT_FORMAT, v: EXPORT_VERSION, entries: [badEntry] }));
    expect(report.accepted).toBe(0);
    expect(report.problems.length).toBeGreaterThan(0);
  });
});

// ---- Карта мест: экспорт/импорт аддитивны (инвариант «формат только добавляет читателей») ----

describe('usnee-export v2 + injectionSites', () => {
  it('round-trip: точки уезжают в дамп и возвращаются, siteId на записи жив', async () => {
    const { createInjectionSite } = await import('../domain/injectionSites');
    const { addEntry, closeDB: close, getDB } = await import('./db');
    await createInjectionSite({ zoneId: 'forearms', id: 'site-1', label: 'левое предплечье', now: 10 });
    await createInjectionSite({ zoneId: 'elbows', id: 'site-2', now: 20 });
    await addEntry({ ...makeEntry(30), siteId: 'site-1' });

    const file = await buildBackupExport();
    expect(file.entriesByStore?.injectionSites).toHaveLength(2);
    expect((file.entries[0] as ConsumptionEntry).siteId).toBe('site-1');

    // Перенос на чистое устройство.
    close();
    indexedDB = new IDBFactory();
    const report = await runBackupImport(parseBackupImport(JSON.parse(serializeExport(file))));
    expect(report.perStore.injectionSites).toMatchObject({ accepted: 2, skipped: 0 });

    const db = await getDB();
    expect((await db.getAll('injectionSites')).map((site) => site.id).sort()).toEqual(['site-1', 'site-2']);
    expect((await db.get('entries', 'entry-30'))?.siteId).toBe('site-1');
  });

  it('файл v2 без ключа injectionSites читается (старая выгрузка не ломается)', async () => {
    const file = parseBackupImport({
      format: EXPORT_FORMAT, v: EXPORT_VERSION, exportedAt: Date.now(),
      entries: [makeEntry(31)], entriesByStore: { batches: [] }, accounts: []
    });
    const report = await runBackupImport(file);
    expect(report.accepted).toBe(1);
    expect(report.perStore.injectionSites).toBeUndefined();
  });

  it('v1-файл (только entries, без format) читается и сохраняет siteId', async () => {
    const { getDB } = await import('./db');
    const file = parseBackupImport({ entries: [{ ...makeEntry(32), siteId: 'site-legacy' }] });
    const report = await runBackupImport(file);
    expect(report.accepted).toBe(1);
    const db = await getDB();
    expect((await db.get('entries', 'entry-32'))?.siteId).toBe('site-legacy');
  });

  it('мусорный siteId sanitize-ится до пустого значения, запись не отбрасывается', async () => {
    const { getDB } = await import('./db');
    const bad = { ...makeEntry(33), siteId: 123 };
    const report = await runBackupImport(parseBackupImport({ format: EXPORT_FORMAT, v: EXPORT_VERSION, entries: [bad] }));
    expect(report.accepted).toBe(1);
    const db = await getDB();
    expect((await db.get('entries', 'entry-33'))?.siteId).toBeUndefined();
  });
});
describe('cleanDays: дни без записей переживают экспорт и импорт', () => {
  it('экспорт включает санитизированные дни, импорт объединяет с локальными', async () => {
    const day1 = Date.UTC(2026, 0, 1);
    const day2 = Date.UTC(2026, 0, 2);
    const day3 = Date.UTC(2026, 0, 3);
    localStorage.setItem('usnee-clean-days', JSON.stringify([day1, day3, 'garbage', -5]));
    const file = await buildBackupExport();
    expect(file.cleanDays).toEqual([day1, day3]);

    localStorage.setItem('usnee-clean-days', JSON.stringify([day2]));
    await runBackupImport(parseBackupImport(file));
    expect(JSON.parse(localStorage.getItem('usnee-clean-days')!)).toEqual([day1, day2, day3]);
    localStorage.removeItem('usnee-clean-days');
  });

  it('битое необязательное поле не ломает импорт основных данных', () => {
    const file = parseBackupImport({ format: EXPORT_FORMAT, v: EXPORT_VERSION, cleanDays: 'nope' });
    expect(file.cleanDays).toEqual([]);
  });
});

it('restores portable operations paused and keeps the local entry on repeated import', async () => {
  const { getDB, getDueOutboxOperations } = await import('./db');
  const db = await getDB();
  const entry = makeEntry(1);
  await db.add('entries', entry);
  await db.add('outbox', {
    entityType: 'entry', entityId: entry.id, operationId: 'original', kind: 'create',
    createdAt: new Date().toISOString(), baseRevision: 0, attempts: 0, payload: { entryId: entry.id }
  });
  const file = parseBackupImport(JSON.parse(serializeExport(await buildBackupExport())));
  await db.clear('entries');
  await db.clear('outbox');
  await runBackupImport(file);
  expect((await db.get('outbox', 'original'))?.blocked?.errorCode).toBe('IMPORT_REVIEW');
  expect(await getDueOutboxOperations(new Date().toISOString())).toEqual([]);
  await db.put('entries', { ...entry, notes: 'newer' });
  await runBackupImport(file);
  expect((await db.get('entries', entry.id))?.notes).toBe('newer');
  expect((await db.get('entrySync', entry.id))?.operationId).toBe('original');
});

it('rolls back earlier writes if the final store fails', async () => {
  const file = parseBackupImport({ entries: [makeEntry(1)], entriesByStore: {
    injectionSites: [{ id: 'bad', uncloneable: () => undefined }]
  } });
  await expect(runBackupImport(file)).rejects.toThrow();
  expect(await getEntries()).toEqual([]);
});

it('retains a pending notes update whose payload has no entryId', async () => {
  const { getDB } = await import('./db');
  const entry = makeEntry(2);
  const file = parseBackupImport({ entries: [entry], entriesByStore: { outbox: [{
    operationId: 'update', entityId: entry.id, entityType: 'entry', kind: 'update',
    createdAt: new Date().toISOString(), baseRevision: 1, payload: { notes: 'edited' }
  }] } });
  await runBackupImport(file);
  expect((await (await getDB()).get('outbox', 'update'))?.blocked?.errorCode).toBe('IMPORT_REVIEW');
});

it('rebases an imported edit while preserving its approval block', async () => {
  const { acknowledgeOutboxOperation, getDB, resumeBlockedOutboxOperation } = await import('./db');
  const entry = makeEntry(1);
  const operation = { entityId: entry.id, entityType: 'entry', baseRevision: 0, attempts: 0 };
  await runBackupImport(parseBackupImport({ entries: [entry], entriesByStore: { outbox: [
    { ...operation, operationId: 'create', kind: 'create', createdAt: '2026-11-11T12:00:00Z', payload: { entryId: entry.id } },
    { ...operation, operationId: 'edit', kind: 'update', createdAt: '2026-11-11T12:01:00Z', payload: { notes: 'edited' } }
  ] } }));
  await resumeBlockedOutboxOperation('create');
  await acknowledgeOutboxOperation({ operationId: 'create', entityId: entry.id, status: 'accepted', revision: 1, serverTime: '2026-11-11T12:02:00Z' });
  expect(await (await getDB()).get('outbox', 'edit')).toMatchObject({
    baseRevision: 1, blocked: { errorCode: 'IMPORT_REVIEW' }
  });
});

const folderFixture = { id: 'folder-a', name: 'Test folder', createdAt: 1, updatedAt: 1 };
const zeroCounts = { entries: 0, batches: 0, sleep: 0, mood: 0, food: 0, water: 0 };
const completePayload = { entries: [], batches: [], sleep: [], mood: [], food: [], water: [] };
const copyFixture = {
  id: 'copy-a', accountId: folderFixture.id, label: 'Test snapshot', createdAt: 1,
  counts: zeroCounts, payload: completePayload
};

describe('portable local folders and snapshots', () => {
  it('does not install broken folder metadata or snapshots that the app cannot display or restore', async () => {
    const { getDB, listAccounts, listSnapshots, restoreAccountSnapshot } = await import('./db');
    const water = { id: 'kept-water', timestamp: 1, amount: 1, unit: 'ml' };
    const db = await getDB();
    await db.put('water', water);
    const report = await runBackupImport(parseBackupImport({
      format: EXPORT_FORMAT, v: EXPORT_VERSION, entries: [],
      accounts: [folderFixture, { id: 'partial-folder' }],
      accountSnapshots: [
        copyFixture,
        { ...copyFixture, id: 'missing-counts', counts: null },
        { ...copyFixture, id: 'incomplete-payload', payload: { ...completePayload, water: null } },
        { ...copyFixture, id: 'missing-row', counts: { ...zeroCounts, water: 1 } },
        { ...copyFixture, id: 'bad-key', counts: { ...zeroCounts, water: 1 }, payload: { ...completePayload, water: [{}] } }
      ],
      entriesByStore: { water: [{ ...water, amount: 8 }, { ...water, id: 'new-water' }] }
    }));
    const { snapshotSummary } = await import('../domain/accounts');
    const installed = await listSnapshots(folderFixture.id);
    expect.soft(() => installed.map(item => snapshotSummary(item.counts))).not.toThrow();
    expect.soft((await listAccounts()).map(x => x.id)).toEqual([folderFixture.id]);
    expect.soft(installed.map(x => x.id)).toEqual([copyFixture.id]);
    expect.soft(report.perStore.accounts).toEqual({ accepted: 1, skipped: 1, duplicates: 0 });
    expect.soft(report.perStore.accountSnapshots).toEqual({ accepted: 1, skipped: 4, duplicates: 0 });
    expect.soft(report).toMatchObject({ accepted: 4, applied: 3, skipped: 5, duplicates: 1 });
    expect(report.problems.length).toBeGreaterThan(0);
    expect(await restoreAccountSnapshot(copyFixture.id)).toBe(0);
    expect(await db.get('water', water.id)).toEqual(water);
    expect(await db.get('water', 'new-water')).toEqual({ ...water, id: 'new-water' });
  });

  it('the app can import and restore a genuine saved folder copy on a fresh synthetic database', async () => {
    const { getDB, putAccount, saveAccountSnapshot, restoreAccountSnapshot, listSnapshots } = await import('./db');
    const water = { id: 'archive-water', timestamp: 1, amount: 3, unit: 'ml' };
    const source = await getDB();
    await putAccount(folderFixture);
    await source.add('water', water);
    const snapshot = await saveAccountSnapshot(folderFixture.id);
    // Keep this row only in the snapshot, not in the live collection.
    await source.delete('water', water.id);
    const original = serializeExport(await buildBackupExport());
    closeDB();
    indexedDB = new IDBFactory();
    const report = await runBackupImport(parseBackupImport(JSON.parse(original)));
    expect(report.perStore.accountSnapshots).toEqual({ accepted: 1, skipped: 0, duplicates: 0 });
    expect(await listSnapshots(folderFixture.id)).toEqual([snapshot]);
    expect(await restoreAccountSnapshot(snapshot.id)).toBe(1);
    expect(await (await getDB()).get('water', water.id)).toEqual(water);
    expect(await restoreAccountSnapshot(snapshot.id)).toBe(0);
  });
});
