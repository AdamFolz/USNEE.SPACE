import type { ConsumptionEntry, SleepEntry } from '../types';
import type { StatsPeriod } from './stats';
import { startOfDay } from '../utils/date';

/** N local calendar dates including today; never add a future clock-skew allowance. */
export function periodStart(period: StatsPeriod, now: number): number {
  if (period === 'all') return -Infinity;
  const from = new Date(startOfDay(now));
  from.setDate(from.getDate() - (period === '7d' ? 6 : 29));
  return from.getTime();
}

/** Use the most recently updated row for each ID; an undo always wins. No storage writes. */
export function recordedJournal(entries: readonly ConsumptionEntry[], now: number): ConsumptionEntry[] {
  const latest = new Map<string, ConsumptionEntry>();
  const reversed = new Set<string>();
  for (const entry of entries) {
    if (!entry) continue;
    if (entry.reversedAt !== undefined) reversed.add(entry.id);
    const prev = latest.get(entry.id);
    if (!prev || entry.updatedAt >= prev.updatedAt) latest.set(entry.id, entry);
  }
  return [...latest.values()].filter(e => !reversed.has(e.id) && Number.isFinite(e.timestamp)
    && e.timestamp <= now && Number.isFinite(new Date(e.timestamp).getTime()));
}

/** Only an actual, completed, positive *recorded* duration; do not infer missing values. */
export function completedSleepMs(entry: SleepEntry, now = Date.now()): number | null {
  const end = entry.endTime, ms = entry.duration;
  return Number.isFinite(entry.startTime) && typeof end === 'number' && Number.isFinite(end)
    && end > entry.startTime && end <= now && typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function durationLabel(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 60_000) return '<1 мин';
  const minutes = Math.round(ms / 60_000);
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? String(h) + ' ч' + (m ? ' ' + m + ' мин' : '') : m + ' мин';
}
