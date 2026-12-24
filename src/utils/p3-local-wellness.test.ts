import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoodEntry, WaterEntry } from '../types';
import { addFood, addWater, clearAllData, closeDB, getFood, getWater, getOutboxOperations, getDB, purgeWipeBackup, restoreWipeBackup } from './db';
import { buildBackupExport, EXPORT_FORMAT, EXPORT_VERSION, parseBackupImport, runBackupImport, serializeExport } from './backup';
import { useAppStore } from '../stores/appStore';

vi.mock('../integrations/analytics', () => ({ trackEvent: vi.fn() }));
const timestamp = Date.UTC(2026, 0, 10, 12);
const water: WaterEntry = { id: 'synthetic-water-1', timestamp, amount: 250, unit: 'мл' };
const food: FoodEntry = { id: 'synthetic-food-1', timestamp, ate: true, description: 'SYNTHETIC' };
const backup = (waters: unknown[], foods: unknown[]) => parseBackupImport({ format: EXPORT_FORMAT, v: EXPORT_VERSION, entries: [], entriesByStore: { water: waters, food: foods }, settings: { syncConsent: true, analyticsConsent: true } });

beforeEach(() => {
  closeDB(); indexedDB = new IDBFactory(); localStorage.clear();
  useAppStore.getState().updateSettings({ syncConsent: false, analyticsConsent: false });
});
afterEach(() => { closeDB(); vi.restoreAllMocks(); });

describe('P3 local-only water and food', () => {
  it('retains exact IDs, same-time independent records, and repeated imports without creating transport work', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    useAppStore.getState().updateSettings({ syncConsent: true });
    await addWater(water); await addWater({ ...water, id: 'synthetic-water-2' });
    await addFood(food); await addFood({ ...food, id: water.id });
    expect(await getOutboxOperations()).toEqual([]);
    expect(await (await getDB()).getAll('entrySync')).toEqual([]);
    const exported = parseBackupImport(JSON.parse(serializeExport(await buildBackupExport())));
    closeDB(); indexedDB = new IDBFactory();
    useAppStore.getState().updateSettings({ syncConsent: false, analyticsConsent: false });
    expect((await runBackupImport(exported)).applied).toBe(4);
    expect((await runBackupImport(exported)).applied).toBe(0);
    expect((await getWater()).map(row=>row.id)).toEqual([water.id, 'synthetic-water-2']);
    expect((await getFood()).map(row=>row.id)).toEqual([food.id, water.id]);
    expect(await getOutboxOperations()).toEqual([]);
    expect(await (await getDB()).getAll('entrySync')).toEqual([]);
    expect(useAppStore.getState().settings.syncConsent).toBe(false);
    expect(useAppStore.getState().settings.analyticsConsent).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('does not overwrite existing food or water on import, even with divergent fields and imported consent', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    await addFood({ ...food, description: 'LOCAL' }); await addWater({ ...water, amount: 125 });
    const report = await runBackupImport(backup([water], [food]));
    expect(report.applied).toBe(0); expect(report.duplicates).toBe(2);
    expect(await getFood()).toEqual([{ ...food, description: 'LOCAL' }]);
    expect(await getWater()).toEqual([{ ...water, amount: 125 }]);
    expect(await getOutboxOperations()).toEqual([]);
    expect(useAppStore.getState().settings.syncConsent).toBe(false);
    expect(useAppStore.getState().settings.analyticsConsent).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('explicit local wipe is recoverable before purge, repeat recovery preserves local records, then purge prevents recovery', async () => {
    await addWater(water); await addFood(food);
    await clearAllData(); expect(await getWater()).toEqual([]); expect(await getFood()).toEqual([]);
    await addWater({ ...water, amount: 125 });
    expect(await restoreWipeBackup()).toBe(1); expect(await restoreWipeBackup()).toBe(0);
    expect(await getWater()).toEqual([{ ...water, amount: 125 }]); expect(await getFood()).toEqual([food]);
    await clearAllData(); await purgeWipeBackup();
    expect(await restoreWipeBackup()).toBe(0); expect(await getWater()).toEqual([]); expect(await getFood()).toEqual([]);
    expect(await getOutboxOperations()).toEqual([]);
  });

  it('roundtrips long legacy IDs without truncation or duplicate-transaction failure', async () => {
    const wide = { ...water, id: 'legacy-'+ 'x'.repeat(140) };
    const second = { ...wide, id: wide.id + '-other' };
    const meal = { ...food, id: wide.id };
    const file = backup([wide, second], [meal]);
    expect((await runBackupImport(file)).applied).toBe(3);
    expect(await getWater()).toEqual([wide, second]);
    expect((await runBackupImport(file)).applied).toBe(0);
    expect(await getWater()).toEqual([wide, second]);
    expect(await getFood()).toEqual([meal]);
  });

  it('reports structurally malformed neutral records instead of storing them', async () => {
    const result = await runBackupImport(backup([
      water, { ...water, id: 'invalid-amount', amount: 'not-number' }, { ...water, id: 'invalid-time', timestamp: 'bad' }
    ], [
      food, { ...food, id: 'invalid-ate', ate: 'not-boolean' }, { ...food, id: 'invalid-desc', description: 1 }
    ]));
    expect(result.perStore.water.skipped).toBe(2); expect(result.perStore.food.skipped).toBe(2);
    expect(await getWater()).toEqual([water]); expect(await getFood()).toEqual([food]);
  });
});