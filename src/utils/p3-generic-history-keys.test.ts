import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MoodEntry, SleepEntry } from '../types';
import { addMood, closeDB, getMoods, getOutboxOperations, getSleep } from './db';
import { EXPORT_FORMAT, EXPORT_VERSION, parseBackupImport, runBackupImport } from './backup';

vi.mock('../integrations/analytics', () => ({ trackEvent: vi.fn() }));
const timestamp = Date.UTC(2026, 0, 10, 12);
const prefix = 'legacy-' + 'x'.repeat(140);
const mood = (id: string): MoodEntry => ({ id, timestamp, mood: 'neutral', intensity: 1 });
const sleep = (id: string): SleepEntry => ({ id, startTime: timestamp, endTime: timestamp + 60_000 });
const backup = (moods: MoodEntry[], sleeps: SleepEntry[]) => parseBackupImport({ format: EXPORT_FORMAT, v: EXPORT_VERSION, entries: [], entriesByStore: { mood: moods, sleep: sleeps } });

beforeEach(() => { closeDB(); indexedDB = new IDBFactory(); localStorage.clear(); });
afterEach(() => closeDB());

describe('exact historical keys in generic local backup imports', () => {
  it('does not conflate distinct legacy keys with identical long prefixes', async () => {
    const moods = [mood(prefix+'-a'), mood(prefix+'-b')];
    const sleeps = [sleep(prefix+'-a'), sleep(prefix+'-b')];
    const b = backup(moods, sleeps);
    expect((await runBackupImport(b)).applied).toBe(4);
    expect(await getMoods()).toEqual(moods); expect(await getSleep()).toEqual(sleeps);
    expect((await runBackupImport(b)).applied).toBe(0);
    expect(await getMoods()).toEqual(moods); expect(await getSleep()).toEqual(sleeps);
    expect(await getOutboxOperations()).toEqual([]);
  });

  it('reimport skips existing exact key and does not override a local revision', async () => {
    const original = mood(prefix+'-unique');
    const b = backup([original], []);
    expect((await runBackupImport(b)).applied).toBe(1);
    const local: MoodEntry = { ...original, notes: 'SYNTHETIC LOCAL' };
    await addMood(local);
    expect((await runBackupImport(b)).applied).toBe(0);
    expect(await getMoods()).toEqual([local]);
    expect(await getOutboxOperations()).toEqual([]);
  });
});