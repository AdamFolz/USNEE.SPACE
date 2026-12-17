import { it, expect, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
import { getDB, closeDB, restoreAccountSnapshot, clearAllData, restoreWipeBackup } from './db';
beforeEach(() => {
  closeDB();
  indexedDB = new IDBFactory();
});
it('snapshot preserves 4 stores', async () => {
  const db = await getDB();
  const names = ['outbox', 'entrySync', 'batchMovements', 'nors'];
  for (const n of names) await db.put(n as never, { id: 'x', entityId: 'x', operationId: 'x' } as never);
  await db.put('accountSnapshots', {
    id: 's',
    payload: { entries: [], batches: [], sleep: [], mood: [], food: [], water: [] },
  } as never);
  await restoreAccountSnapshot('s');
  expect(await Promise.all(names.map((n) => db.count(n as never)))).toEqual([1, 1, 1, 1]);
});
it('wipe restore includes account and snapshot', async () => {
  const db = await getDB();
  for (const n of ['accounts', 'accountSnapshots', 'water']) await db.put(n as never, { id: 'a' } as never);
  await clearAllData();
  await restoreWipeBackup();
  expect(
    await Promise.all(['accounts', 'accountSnapshots', 'water'].map((n) => db.count(n as never))),
  ).toEqual([1, 1, 1]);
});
it('clears local settings when explicitly skipping a backup', async () => {
  const { resetUserData } = await import('./db');
  localStorage.setItem('usnee-clean-days', '[1]');
  await resetUserData({ forceWithoutBackup: true });
  expect(localStorage.getItem('usnee-clean-days')).toBeNull();
});
