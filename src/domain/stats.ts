import type { ConsumptionEntry } from '../types';
import { SUBSTANCES } from '../constants/substances';
import { startOfDay } from '../utils/date';
import { recordedJournal } from './reporting';

const DAY = 24 * 60 * 60 * 1000;

export interface CountAggregate { id: string; label: string; count: number; }
export interface SimpleStats { total: number; byDay: CountAggregate[]; bySubstance: CountAggregate[]; }
export type StatsPeriod = '7d' | '30d' | 'all';

export function filterEntriesByPeriod(entries: ConsumptionEntry[], period: StatsPeriod, now = Date.now()): ConsumptionEntry[] {
  if (period === 'all') return entries;
  const days = period === '7d' ? 7 : 30;
  const from = now - days * 24 * 60 * 60 * 1000;
  // 7d = rolling 168h, not a calendar week.
  return entries.filter((entry) => entry.timestamp >= from && entry.timestamp <= now + 5 * 60_000);
}

/** Исторические экраны: то же окно, но без допуска для часов в будущем. */
export function filterHistoricalEntriesByPeriod(entries: ConsumptionEntry[], period: StatsPeriod, now = Date.now()): ConsumptionEntry[] {
  return filterEntriesByPeriod(entries, period, now).filter(entry => entry.timestamp <= now);
}
function recordedIdentity(entry: ConsumptionEntry): { id: string; label: string } {
  if (entry.substanceId === 'custom') {
    const name = typeof entry.substanceName === 'string' && entry.substanceName.trim() ? entry.substanceName : '';
    return { id: JSON.stringify(['custom', name]), label: name || 'Без названия' };
  }
  return { id: entry.substanceId, label: SUBSTANCES.find(item => item.id === entry.substanceId)?.name ?? entry.substanceName ?? entry.substanceId };
}
export function aggregateSimpleStats(entries: ConsumptionEntry[], locale = 'ru-RU'): SimpleStats {
  const dayCounts = new Map<string, number>();
  const substanceCounts = new Map<string, CountAggregate>();
  for (const entry of entries) {
    const date = new Date(entry.timestamp);
    const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1);
    const identity = recordedIdentity(entry);
    const prev = substanceCounts.get(identity.id);
    substanceCounts.set(identity.id, { ...identity, count: (prev?.count ?? 0) + 1 });
  }
  return {
    total: entries.length,
    byDay: [...dayCounts.entries()].map(([id, count]) => ({
      id,
      label: new Date(`${id}T12:00:00`).toLocaleDateString(locale, { year: 'numeric', month: '2-digit', day: '2-digit' }),
      count
    })).sort((a, b) => b.id.localeCompare(a.id)),
    bySubstance: [...substanceCounts.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
  };
}

// ─── Canonical streak functions ───────────────────────────────────────

/** Текущая серия дней подряд с хотя бы одной записью. Сегодня пусто — серия считает со вчера (не обнуляется в полночь). */
export function usageStreak(entries: ConsumptionEntry[], now = Date.now()): number {
  if (entries.length === 0) return 0;
  const days = new Set(entries.map((entry) => startOfDay(entry.timestamp)));
  let streak = 0;
  let check = startOfDay(now);
  if (!days.has(check)) check -= DAY; // сегодня пусто — начинаем со вчера
  while (days.has(check)) {
    streak++;
    check -= DAY;
  }
  return streak;
}

/** Максимальная серия дней подряд с хотя бы одной записью за всё время. */
export function maxUsageStreak(entries: ConsumptionEntry[]): number {
  if (entries.length === 0) return 0;
  const sortedDays = Array.from(new Set(entries.map((entry) => startOfDay(entry.timestamp)))).sort((a, b) => a - b);
  let maxStreak = 0;
  let streak = 0;
  for (let i = 0; i < sortedDays.length; i++) {
    if (i === 0 || sortedDays[i] - sortedDays[i - 1] === DAY) {
      streak++;
      maxStreak = Math.max(maxStreak, streak);
    } else {
      streak = 1;
    }
  }
  return maxStreak;
}

/** Текущая серия чистых дней (без записей) до сегодня. 0 если сегодня есть запись. */
export function cleanStreak(entries: ConsumptionEntry[], now = Date.now()): number {
  // Calendar dates stay adjacent even when local midnight moves by 23 or 25 hours.
  const day = (ts: number) => {
    const d = new Date(ts);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
  };
  const today = day(now);
  let latest = -Infinity;
  for (const entry of entries) {
    const date = day(entry.timestamp);
    if (date <= today && date > latest) latest = date;
  }
  return Number.isFinite(latest) ? today - latest : 0;
}

// Исторические количества: исходные единицы, без пересчёта и данных партий.
export interface RecordedQuantityGroup {
  id: string;
  label: string;
  count: number;
  byUnit: { unit: string; total: number }[];
  unresolvedCount: number;
}

const HISTORY_UNITS = new Set(['мг', 'mg', 'г', 'g', 'мл', 'ml']);

export function aggregateRecordedQuantities(entries: ConsumptionEntry[]): RecordedQuantityGroup[] {
  const groups = new Map<string, RecordedQuantityGroup>();
  for (const entry of entries) {
    if (entry.reversedAt) continue;
    const identity = recordedIdentity(entry);
    const group = groups.get(identity.id) ?? { ...identity, count: 0, byUnit: [], unresolvedCount: 0 };
    group.count++;
    const existing = group.byUnit.find(item => item.unit === entry.doseUnit);
    const total = (existing?.total ?? 0) + entry.dose;
    if (!HISTORY_UNITS.has(entry.doseUnit) || !Number.isFinite(entry.dose) || entry.dose < 0 || !Number.isFinite(total)) {
      group.unresolvedCount++;
    } else if (existing) {
      existing.total = total;
    } else {
      group.byUnit.push({ unit: entry.doseUnit, total });
    }
    groups.set(identity.id, group);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}
// ─── Heatmap (calendar) ──────────────────────────────────────────────

export interface HeatmapCell {
  date: number; // startOfDay timestamp
  count: number;
  intensity: 0 | 1 | 2 | 3 | 4; // 0 = no entries, 1-4 = quartile-based
}

export interface HeatmapData {
  cells: HeatmapCell[];
  maxCount: number;
  /** Сколько недель влезает в диапазон. */
  weeks: number;
}

const shiftCalendarDay = (timestamp: number, days: number) => {
  const date = new Date(startOfDay(timestamp));
  date.setDate(date.getDate() + days);
  return date.getTime();
};

/** Построить heatmap-сетку для N последних дней, сгруппированных по неделям (пн–вс). */
export function buildHeatmap(
  entries: ConsumptionEntry[],
  days: number,
  now = Date.now()
): HeatmapData {
  const today = startOfDay(now);
  const start = shiftCalendarDay(today, -(days - 1));
  const dayCounts = new Map<number, number>();
  for (const entry of recordedJournal(entries, now)) {
    const day = startOfDay(entry.timestamp);
    if (day < start || day > today) continue;
    dayCounts.set(day, (dayCounts.get(day) ?? 0) + 1);
  }
  const counts = [...dayCounts.values()];
  const maxCount = counts.length > 0 ? Math.max(...counts) : 0;

  // Intensity thresholds: 0=none, 1=low, 2=mid, 3=high, 4=max
  const threshold1 = Math.max(1, Math.ceil(maxCount * 0.25));
  const threshold2 = Math.max(2, Math.ceil(maxCount * 0.5));
  const threshold3 = Math.max(3, Math.ceil(maxCount * 0.75));

  function intensity(count: number): 0 | 1 | 2 | 3 | 4 {
    if (count === 0) return 0;
    if (count >= threshold3) return 4;
    if (count >= threshold2) return 3;
    if (count >= threshold1) return 2;
    return 1;
  }

  const cells: HeatmapCell[] = [];
  for (let d = start; d <= today; d = shiftCalendarDay(d, 1)) {
    const count = dayCounts.get(d) ?? 0;
    cells.push({ date: d, count, intensity: intensity(count) });
  }

  // Align to weeks: pad start backwards to Monday
  const startWeekday = new Date(start).getDay() || 7; // 1=Mon..7=Sun
  const padStart = shiftCalendarDay(start, -(startWeekday - 1));

  // Pad cells with empty days at beginning
  const padded: HeatmapCell[] = [];
  for (let d = padStart; d < start; d = shiftCalendarDay(d, 1)) {
    padded.push({ date: d, count: 0, intensity: 0 });
  }
  padded.push(...cells);

  return { cells: padded, maxCount, weeks: Math.ceil(padded.length / 7) };
}

// ─── Calendar week count (for WeeklySummaryCard) ─────────────────────

/** Подсчитать записи за текущую календарную неделю (пн–вс) — не rolling 168h. */
export function getCalendarWeekEntries(
  entries: ConsumptionEntry[],
  now = Date.now()
): ConsumptionEntry[] {
  const today = new Date(now);
  const weekday = today.getDay() || 7; // 1=Mon..7=Sun
  const monday = shiftCalendarDay(now, -(weekday - 1));
  return recordedJournal(entries, now).filter(entry => entry.timestamp >= monday);
}
