import type { ConsumptionEntry, MoodEntry, SleepEntry, WaterEntry, FoodEntry } from '../types';
import { summarizeRecordedWater } from './waterHistory';
import type { StatsPeriod } from './stats';

export type ObservationLayer = 'journal' | 'sleep' | 'mood' | 'notes' | 'water' | 'food';
export interface ObservationInput {
  entries: readonly ConsumptionEntry[];
  moods: readonly MoodEntry[];
  sleep: readonly SleepEntry[];
  water: readonly WaterEntry[];
  food: readonly FoodEntry[];
}
interface SourceBase { id: string; timestamp: number; note: string | null; }
export type ObservationSource =
  | (SourceBase & { kind: 'journal' })
  | (SourceBase & { kind: 'mood'; mood: MoodEntry['mood'] })
  | (SourceBase & { kind: 'sleep'; durationMinutes: number | null })
  | (SourceBase & { kind: 'water'; amount: number; unit: string })
  | (SourceBase & { kind: 'food'; ate: boolean | null; description: string | null });
export interface FoodCounts { ate: number; notAte: number; unresolved: number; }
export type WaterCounts = Pick<ReturnType<typeof summarizeRecordedWater>, 'knownCount' | 'unresolvedCount'>;
export interface ObservationDay {
  day: string;
  sources: ObservationSource[];
  value: number | null;
  water?: WaterCounts;
  food?: FoodCounts;
}

const DAY_MS = 86_400_000;
// Bound a dense all-time daily timeline, without silently truncating history.
const MAX_DAYS = 36_600;
function dayIndex(timestamp: number): number {
  const local = new Date(timestamp);
  const utc = new Date(0);
  return utc.setUTCFullYear(local.getFullYear(), local.getMonth(), local.getDate()) / DAY_MS;
}
function dateKey(day: number): string {
  return new Date(day * DAY_MS).toISOString().split('T')[0];
}
function historical(timestamp: number, now: number): boolean {
  return Number.isFinite(timestamp) && timestamp <= now && Number.isFinite(dayIndex(timestamp));
}
function noteText(note: string | undefined): string | null {
  return typeof note === 'string' && note.trim() ? note : null;
}
function unique<T extends { id: string }>(records: readonly T[]): T[] {
  return [...new Map(records.map(record => [record.id, record])).values()];
}
function sources(input: ObservationInput, now: number): ObservationSource[] {
  // Defensive against duplicate input; never resurrect a reversed journal ID.
  const reversed = new Set(input.entries.filter(entry => entry.reversedAt !== undefined).map(entry => entry.id));
  const entries = unique([...input.entries].sort((a, b) => a.updatedAt - b.updatedAt));
  const journal = entries.filter(entry => !reversed.has(entry.id) && historical(entry.timestamp, now))
    .map((entry): ObservationSource => ({
      kind: 'journal', id: entry.id, timestamp: entry.timestamp, note: noteText(entry.notes)
    }));
  const mood = unique(input.moods).filter(entry => historical(entry.timestamp, now))
    .map((entry): ObservationSource => ({
      kind: 'mood', id: entry.id, timestamp: entry.timestamp, mood: entry.mood, note: noteText(entry.notes)
    }));
  const sleep: ObservationSource[] = [];
  for (const entry of unique(input.sleep)) {
    // Completed records belong to the day of waking; unfinished ones show
    // an unknown mark on their starting day. Future completions are excluded.
    const timestamp = entry.endTime ?? entry.startTime;
    if (!historical(timestamp, now) || !historical(entry.startTime, now)) continue;
    const valid = entry.endTime !== undefined && entry.endTime > entry.startTime &&
      typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration > 0;
    sleep.push({
      kind: 'sleep', id: entry.id, timestamp, note: noteText(entry.notes),
      durationMinutes: valid ? entry.duration! / 60_000 : null
    });
  }
  const water = unique(input.water).filter(entry => historical(entry.timestamp, now))
    .map((entry): ObservationSource => ({ kind: 'water', id: entry.id, timestamp: entry.timestamp, note: null, amount: entry.amount, unit: entry.unit }));
  const food = unique(input.food).filter(entry => historical(entry.timestamp, now))
    .map((entry): ObservationSource => ({ kind: 'food', id: entry.id, timestamp: entry.timestamp, note: null,
      ate: typeof entry.ate === 'boolean' ? entry.ate : null, description: noteText(entry.description) }));
  return [...journal, ...mood, ...sleep, ...water, ...food];
}

interface ObservationRange {
  firstDay: string | null;
  lastDay: string;
  dayCount: number;
}
export type ObservationHistory = ObservationRange & (
  | { status: 'range-too-large' }
  | {
    status: 'ok'; days: ObservationDay[]; coverageDays: number; recordedDays: number;
    /** Sleep: mean recorded minutes on known days; water: known ml; otherwise a count of marks. */
    total: number | null; sourceCount: number; water?: WaterCounts; food?: FoodCounts;
  }
);

function countFood(rows: ObservationSource[]): FoodCounts {
  const totals: FoodCounts = { ate: 0, notAte: 0, unresolved: 0 };
  for (const row of rows) if (row.kind === 'food') {
    if (row.ate === true) totals.ate++;
    else if (row.ate === false) totals.notAte++;
    else totals.unresolved++;
  }
  return totals;
}
function countWater(rows: ObservationSource[]) {
  const water = rows.filter((row): row is Extract<ObservationSource, { kind: 'water' }> => row.kind === 'water');
  // Already filtered to historical dates by the shared calendar adapter.
  return summarizeRecordedWater(water, -Infinity, Infinity);
}
function dailyValue(layer: ObservationLayer, rows: ObservationSource[]): number | null {
  if (!rows.length) return null;
  if (layer === 'notes') return rows.filter(row => row.note !== null).length;
  if (layer !== 'sleep') return rows.length;
  let sum = 0;
  for (const row of rows) {
    if (row.kind !== 'sleep' || row.durationMinutes === null) return null;
    sum += row.durationMinutes;
    if (!Number.isFinite(sum)) return null;
  }
  return sum;
}

/** Pure retrospective calculation; exclusions affect only the computed layer. */
export function buildObservationHistory(
  input: ObservationInput, period: StatsPeriod, layer: ObservationLayer,
  now = Date.now(), excludedIds: ReadonlySet<string> = new Set()
): ObservationHistory {
  const end = dayIndex(now);
  if (!Number.isFinite(end)) throw new RangeError('Invalid observation date');
  const all = sources(input, now);
  const start = period === '7d' ? end - 6 : period === '30d' ? end - 29 :
    all.reduce<number | null>((earliest, row) => {
      const day = dayIndex(row.timestamp);
      return earliest === null ? day : Math.min(day, earliest);
    }, null);
  const base = { firstDay: start === null ? null : dateKey(start), lastDay: dateKey(end),
    dayCount: start === null ? 0 : end - start + 1 };
  if (start === null) return {
    ...base, status: 'ok', days: [], coverageDays: 0, recordedDays: 0,
    total: layer === 'sleep' || layer === 'water' ? null : 0, sourceCount: 0,
    ...(layer === 'water' ? { water: { knownCount: 0, unresolvedCount: 0 } } : layer === 'food' ? { food: countFood([]) } : {})
  };
  if (base.dayCount > MAX_DAYS) return { ...base, status: 'range-too-large' };

  const grouped = new Map<number, ObservationSource[]>();
  let sourceCount = 0;
  const kind = layer === 'notes' ? 'journal' : layer;
  for (const row of all) {
    const day = dayIndex(row.timestamp);
    if (row.kind !== kind || day < start || day > end || excludedIds.has(row.id)) continue;
    const rows = grouped.get(day) ?? [];
    rows.push(row);
    grouped.set(day, rows);
    sourceCount++;
  }
  const days: ObservationDay[] = [];
  let coverageDays = 0;
  let recordedDays = 0;
  let sum = 0;
  const water: WaterCounts | undefined = layer === 'water' ? { knownCount: 0, unresolvedCount: 0 } : undefined;
  const food = layer === 'food' ? countFood([]) : undefined;
  for (let day = start; day <= end; day++) {
    const rows = (grouped.get(day) ?? []).sort((a, b) => b.timestamp - a.timestamp);
    const waterCounts = water && countWater(rows);
    const foodCounts = food && countFood(rows);
    if (water && waterCounts) {
      water.knownCount += waterCounts.knownCount;
      water.unresolvedCount += waterCounts.unresolvedCount;
    }
    if (food && foodCounts) {
      food.ate += foodCounts.ate;
      food.notAte += foodCounts.notAte;
      food.unresolved += foodCounts.unresolved;
    }
    const value = waterCounts ? waterCounts.knownCount ? waterCounts.totalMl : null :
      foodCounts ? foodCounts.ate + foodCounts.notAte || null : dailyValue(layer, rows);
    days.push({ day: dateKey(day), sources: rows, value, ...(waterCounts ? { water: { knownCount: waterCounts.knownCount, unresolvedCount: waterCounts.unresolvedCount } } : {}), ...(foodCounts ? { food: foodCounts } : {}) });
    if (rows.length) recordedDays++;
    if (value !== null) {
      coverageDays++;
      sum += value;
    }
  }
  const total = layer === 'sleep'
    ? coverageDays && Number.isFinite(sum) ? Math.round(sum / coverageDays) : null
    : layer === 'water' ? coverageDays && Number.isFinite(sum) ? sum : null : layer === 'food' && sourceCount && !coverageDays ? null : sum;
  return { ...base, status: 'ok', days, coverageDays, recordedDays, total, sourceCount, ...(water ? { water } : {}), ...(food ? { food } : {}) };
}
