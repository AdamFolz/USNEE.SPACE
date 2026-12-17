import { beforeEach, describe, expect, it } from 'vitest';
import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import type { DBSchema } from 'idb';
import {
  ALL_STORES,
  SNAPSHOTS_PER_ACCOUNT_LIMIT,
  SERVICE_STORES,
  USER_DATA_STORES,
  WIPE_BACKUP_VERSION,
  clearAllData,
  importEntriesLocalOnly,
  listAccounts,
  listSnapshots,
  putAccount,
  resetUserData,
  restoreWipeBackup,
  saveAccountSnapshot
} from './db';
import type { USNEEDB } from './db';

// ---- Классификация сторов: круговая сверка со СХЕМОЙ, не со списком из db.ts ----

describe('классификация сторов (STORE_CLASSIFICATION_TEST)', () => {
  it('каждый стор схемы попадает ровно в один список USER_DATA_STORES/SERVICE_STORES', async () => {
    // Читаем сторы из РЕАЛЬНОЙ базы (v4), а не из типов: так новый createObjectStore
    // без классификации гарантированно валит тест.
    const probe = await openDB<USNEEDB & DBSchema>('usnee-db-classify-probe', 4, {
      upgrade(database, _old, _new, tx) {
        // Повторяем схему целиком — см. db.ts upgrade(). Если схема выросла, этот блок правят синхронно.
        if (tx.objectStoreNames.contains('entries')) return;
        void database;
        // forge indexes exact as in db.ts
      }
    }).catch(() => null);

    // Живой способ: открыть настоящий initDB() и прочитать db.objectStoreNames.
    const { initDB } = await import('./db');
    const live = await initDB();
    const schemaStores = Array.from(
      // idb proxies objectStoreNames через .objectStoreNames на самой базе
      (live as unknown as { objectStoreNames: DOMStringList }).objectStoreNames
    );
    probe?.close();

    expect(schemaStores.length).toBeGreaterThan(0);

    const classified = new Set<string>(ALL_STORES);
    const seen = new Set<string>();
    for (const store of schemaStores) {
      expect(seen.has(store), `стор '${store}' упомянут дважды в ALL_STORES`).toBe(false);
      seen.add(store);
      expect(classified.has(store), `новый стор '${store}' из схемы не классифицирован: добавь в USER_DATA_STORES или SERVICE_STORES`).toBe(true);
    }
    for (const name of ALL_STORES) {
      expect(seen.has(name), `${name} есть в классификации, но нет в схеме — убери или добавь в upgrade()`).toBe(true);
    }
    // Служебные никогда не стираются вайпом, данные — всегда.
    for (const name of USER_DATA_STORES) expect(SERVICE_STORES).not.toContain(name);
  });

  it('wipeBackups — служебный: переживает clearAllData', async () => {
    await clearAllData(); // создаёт БД и, возможно, пустой дамп не пишет
    const { initDB } = await import('./db');
    const live = await initDB();
    // Пишем маркер в wipeBackups руками через idb API
    await live.put('wipeBackups', {
      id: 'marker',
      backupVersion: WIPE_BACKUP_VERSION,
      wipedAt: 1,
      payload: { stores: {} as never }
    });
    await clearAllData();
    const marker = await live.get('wipeBackups', 'marker');
    expect(marker).toBeTruthy(); // вайп не тронул служебный стор
  });
});

// ---- Вайп: программный обход всех USER_DATA_STORES, без хардкода списка ----

const entry = (id: string) => ({
  id, substanceId: 'caffeine', substanceName: 'Кофеин', methodId: 'oral', methodName: 'Перорально',
  timestamp: Date.now(), dose: 100, doseUnit: 'мг', methodDetails: {}, alone: true, createdAt: Date.now(), updatedAt: Date.now()
});

async function countRowsInAllUserStores(): Promise<Record<string, number>> {
  const { initDB } = await import('./db');
  const live = await initDB();
  const counts: Record<string, number> = {};
  for (const name of USER_DATA_STORES) {
    counts[name] = (await live.getAll(name)).length;
  }
  return counts;
}

describe('clearAllData / resetUserData (вайп)', () => {
  beforeEach(async () => {
    await resetUserData();
    // дампы от предыдущих тестов тоже мешают нижележащим ассертам
    const { initDB } = await import('./db');
    const live = await initDB();
    await live.clear('wipeBackups');
    localStorage.clear();
  });

  it('после вайпа в IndexedDB пусто ВО ВСЕХ USER_DATA_STORES (обход программный)', async () => {
    // наполняем всё, что можем
    await importEntriesLocalOnly([entry('e1'), entry('e2')]);
    await putAccount({ id: 'acc-1', name: 'Акк', createdAt: 1, updatedAt: 1 });
    await saveAccountSnapshot('acc-1', 'копия');

    await resetUserData();

    const counts = await countRowsInAllUserStores();
    for (const [name, count] of Object.entries(counts)) {
      expect(count, `стор '${name}' не пуст после вайпа (${count} строк)`).toBe(0);
    }
  });

  it('USER_DATA_STORES не содержит wipeBackups', () => {
    expect(USER_DATA_STORES).not.toContain('wipeBackups');
    expect(SERVICE_STORES).toContain('wipeBackups');
  });

  it('вайп чистит все usnee- и ph_ ключи localStorage, а не только известный список', async () => {
    localStorage.setItem('usnee-clean-days', '[1]');
    localStorage.setItem('usnee-last-backup-at', '123');
    localStorage.setItem('usnee-backup-banner-dismissed', '1');
    localStorage.setItem('usnee-app-store', '{}');
    localStorage.setItem('ph_distinct_id', 'x');
    localStorage.setItem('foreign-app', 'keep');
    await resetUserData();
    for (const key of ['usnee-clean-days', 'usnee-last-backup-at', 'usnee-backup-banner-dismissed', 'usnee-app-store', 'ph_distinct_id']) {
      expect(localStorage.getItem(key), `ключ '${key}' пережил вайп`).toBeNull();
    }
    expect(localStorage.getItem('foreign-app')).toBe('keep');
  });
});

// ---- Дамп и восстановление ----

describe('wipeBackups: дамп перед первым вайпом и восстановление при сбое', () => {
  beforeEach(async () => {
    const { initDB } = await import('./db');
    const live = await initDB();
    await live.clear('wipeBackups');
    await resetUserData();
    await live.clear('wipeBackups');
    localStorage.clear();
  });

  it('перед вайпом непустой БД создаётся дамп с версией', async () => {
    await importEntriesLocalOnly([entry('e1')]);
    await clearAllData();
    const { initDB } = await import('./db');
    const live = await initDB();
    const backup = await live.get('wipeBackups', 'latest');
    expect(backup).toBeTruthy();
    expect(backup!.backupVersion).toBe(WIPE_BACKUP_VERSION);
    expect(backup!.payload.stores.entries.length).toBe(1);
    // вайп прошёл: записи стёрты, но дамп жив
    expect(await live.getAll('entries')).toHaveLength(0);
  });

  it('пустая БД не порождает дамп-мусор', async () => {
    await clearAllData();
    const { initDB } = await import('./db');
    const live = await initDB();
    expect(await live.get('wipeBackups', 'latest')).toBeFalsy();
  });

  it('restoreWipeBackup кладёт записи обратно', async () => {
    await importEntriesLocalOnly([entry('r1'), entry('r2')]);
    await clearAllData();
    const restored = await restoreWipeBackup();
    expect(restored).toBeGreaterThanOrEqual(2);
    const { getEntries } = await import('./db');
    const rows = await getEntries();
    expect(rows.map((row) => row.id).sort()).toEqual(['r1', 'r2']);
  });

  it('восстановление отказывается работать с чужой версией дампа', async () => {
    const { initDB } = await import('./db');
    const live = await initDB();
    await live.put('wipeBackups', {
      id: 'latest', backupVersion: WIPE_BACKUP_VERSION + 999, wipedAt: 1,
      payload: { stores: { entries: [entry('x')] } as never }
    });
    await expect(restoreWipeBackup()).rejects.toThrow('BACKUP_VERSION_MISMATCH');
  });
});

// ---- FIFO 5 снапшотов ----

describe('лимит снапшотов (FIFO 5)', () => {
  beforeEach(async () => {
    await resetUserData();
    const { initDB } = await import('./db');
    const live = await initDB();
    await live.clear('wipeBackups');
    await putAccount({ id: 'acc-fifo', name: 'Фифо', createdAt: 1, updatedAt: 1 });
    localStorage.clear();
  });

  it(`сохранение ${SNAPSHOTS_PER_ACCOUNT_LIMIT + 2} копий оставляет ровно ${SNAPSHOTS_PER_ACCOUNT_LIMIT} последних`, async () => {
    for (let i = 0; i < SNAPSHOTS_PER_ACCOUNT_LIMIT + 2; i++) {
      // гарантируем монотонность createdAt, чтобы FIFO был детерминированным
      await new Promise((resolve) => setTimeout(resolve, 2));
      await saveAccountSnapshot('acc-fifo', `копия-${i}`);
    }
    const remaining = await listSnapshots('acc-fifo');
    expect(remaining).toHaveLength(SNAPSHOTS_PER_ACCOUNT_LIMIT);
    // самые новые: сортировка в listSnapshots — по createdAt DESC
    const labels = remaining.map((snapshot) => snapshot.label);
    expect(labels).toContain('копия-' + SNAPSHOTS_PER_ACCOUNT_LIMIT);
    expect(labels).toContain('копия-' + (SNAPSHOTS_PER_ACCOUNT_LIMIT + 1));
    expect(labels).not.toContain('копия-0');
    expect(labels).not.toContain('копия-1');
  });

  it('после вайпа аккаунтов и их копий нет', async () => {
    await saveAccountSnapshot('acc-fifo', 'копия');
    await resetUserData();
    await expect(listAccounts()).resolves.toHaveLength(0);
    await expect(listSnapshots('acc-fifo')).resolves.toHaveLength(0);
  });
});
