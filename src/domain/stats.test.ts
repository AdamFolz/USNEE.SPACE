import { describe, expect, it } from 'vitest';
import type { ConsumptionEntry } from '../types';
import { startOfDay } from '../utils/date';
import {
  aggregateSimpleStats,
  filterEntriesByPeriod,
  filterHistoricalEntriesByPeriod,
  usageStreak,
  maxUsageStreak,
  cleanStreak,
  aggregateRecordedQuantities,
  buildHeatmap,
  getCalendarWeekEntries,
} from './stats';

function entry(id: string, substanceId: string, timestamp: number): ConsumptionEntry {
  return { id, substanceId, methodId: 'inject', timestamp, dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true, createdAt: timestamp, updatedAt: timestamp };
}

describe('aggregateSimpleStats', () => {
  it('counts total, days and substances without summing incompatible doses', () => {
    const first = new Date(2026, 7, 7, 12).getTime();
    const second = new Date(2026, 7, 6, 12).getTime();
    const result = aggregateSimpleStats([entry('1', 'meph', first), entry('2', 'meph', first), entry('3', 'mdma', second)]);
    expect(result.total).toBe(3);
    expect(result.byDay.map((item) => item.count).sort()).toEqual([1, 2]);
    expect(result.bySubstance[0]).toMatchObject({ id: 'meph', label: 'Мефедрон', count: 2 });
    expect(result).not.toHaveProperty('totalDose');
  });

  it('returns empty aggregates for no entries', () => {
    expect(aggregateSimpleStats([])).toEqual({ total: 0, byDay: [], bySubstance: [] });
  });

  it('filters 7 and 30 day periods without changing all-time data', () => {
    const now = new Date(2026, 7, 30, 12).getTime();
    const recent = entry('recent', 'meph', now - 2 * 24 * 60 * 60 * 1000);
    const month = entry('month', 'mdma', now - 20 * 24 * 60 * 60 * 1000);
    const old = entry('old', 'opioid', now - 60 * 24 * 60 * 60 * 1000);
    expect(filterEntriesByPeriod([recent, month, old], '7d', now).map((item) => item.id)).toEqual(['recent']);
    expect(filterEntriesByPeriod([recent, month, old], '30d', now).map((item) => item.id)).toEqual(['recent', 'month']);
    expect(filterEntriesByPeriod([recent, month, old], 'all', now)).toHaveLength(3);
  });
});

const DAY = 24 * 60 * 60 * 1000;

describe('historic period boundary', () => {
  it('uses the exact present boundary while leaving the earlier clock-grace helper intact', () => {
    const now = Date.UTC(2026, 8, 2, 12);
    const edge = entry('edge', 'custom', now);
    const future = entry('future', 'custom', now + 60_000);
    expect(filterEntriesByPeriod([edge, future], '30d', now)).toEqual([edge, future]);
    expect(filterHistoricalEntriesByPeriod([edge, future], '30d', now)).toEqual([edge]);
    expect(filterHistoricalEntriesByPeriod([edge, future], 'all', now)).toEqual([edge]);
  });
});
describe('usageStreak', () => {
  it('counts consecutive days with entries up to today', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    const e1 = entry('1', 'meph', now);
    const e2 = entry('2', 'meph', now - DAY);
    const e3 = entry('3', 'meph', now - 2 * DAY);
    expect(usageStreak([e1, e2, e3], now)).toBe(3);
  });

  it('counts from yesterday when today is empty (streak survives midnight)', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    const e1 = entry('1', 'meph', now - DAY);
    const e2 = entry('2', 'meph', now - 2 * DAY);
    expect(usageStreak([e1, e2], now)).toBe(2);
  });

  it('returns 0 when both today and yesterday are empty', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    const e1 = entry('1', 'meph', now - 3 * DAY);
    expect(usageStreak([e1], now)).toBe(0);
  });

  it('returns 0 for empty entries', () => {
    expect(usageStreak([], Date.now())).toBe(0);
  });
});

describe('maxUsageStreak', () => {
  it('finds the longest run of consecutive days', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    const e1 = entry('1', 'meph', now);
    const e2 = entry('2', 'meph', now - DAY);
    const e3 = entry('3', 'meph', now - 2 * DAY);
    const e4 = entry('4', 'meph', now - 5 * DAY); // gap
    expect(maxUsageStreak([e1, e2, e3, e4])).toBe(3);
  });

  it('returns 0 for empty', () => {
    expect(maxUsageStreak([])).toBe(0);
  });
});

describe('cleanStreak', () => {
  it('counts clean days from today backwards', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    const e1 = entry('1', 'meph', now - 3 * DAY); // 3 days ago
    expect(cleanStreak([e1], now)).toBe(3); // today, yesterday, day-before = 3 clean
  });

  it('returns 0 when today has an entry', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    expect(cleanStreak([entry('1', 'meph', now)], now)).toBe(0);
  });

  it('returns 0 for empty entries (no data = no clean streak)', () => {
    expect(cleanStreak([], Date.now())).toBe(0);
  });
});

describe('aggregateRecordedQuantities', () => {
  const sample = (id: string, label: string, dose: number, doseUnit: string) => ({
    ...entry(id, 'custom', 1), substanceName: label, methodId: 'synthetic', dose, doseUnit
  });

  it('groups original units and leaves source rows intact over repeated reads', () => {
    const records = [sample('a', 'Synthetic A', 2, 'мг'), sample('b', 'Synthetic A', 3, 'мл'),
      sample('c', 'Synthetic A', 4, 'г'), sample('d', 'Synthetic A', 1, 'мг')];
    const before = JSON.stringify(records);
    expect(aggregateRecordedQuantities(records)[0]).toMatchObject({ count: 4, unresolvedCount: 0,
      byUnit: [{ unit: 'мг', total: 3 }, { unit: 'мл', total: 3 }, { unit: 'г', total: 4 }] });
    expect(aggregateRecordedQuantities(records)).toEqual(aggregateRecordedQuantities(records));
    expect(JSON.stringify(records)).toBe(before);
  });

  it('counts unknown and invalid quantities separately without hiding known totals', () => {
    const records = [sample('a', 'Synthetic A', 2, 'г'), sample('b', 'Synthetic A', 3, 'opaque'),
      sample('c', 'Synthetic A', NaN, 'г')];
    expect(aggregateRecordedQuantities(records)[0]).toMatchObject({ count: 3, unresolvedCount: 2,
      byUnit: [{ unit: 'г', total: 2 }] });
  });

  it('keeps different custom labels distinct in history and count statistics', () => {
    const records = [sample('a', 'Synthetic A', 1, 'г'), sample('b', 'Synthetic B', 2, 'г')];
    expect(aggregateRecordedQuantities(records).map(item => item.label)).toEqual(['Synthetic A', 'Synthetic B']);
    expect(aggregateSimpleStats(records).bySubstance.map(item => item.label)).toEqual(['Synthetic A', 'Synthetic B']);
  });

  it('returns no amounts for empty or cancelled-only history', () => {
    expect(aggregateRecordedQuantities([])).toEqual([]);
    expect(aggregateRecordedQuantities([{ ...sample('a', 'Synthetic A', 1, 'г'), reversedAt: 2 }])).toEqual([]);
  });
});
describe('buildHeatmap', () => {
  it('builds cells for each day in range with correct counts', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    const e1 = entry('1', 'meph', now);
    const e2 = entry('2', 'meph', now);
    const e3 = entry('3', 'meph', now - DAY);
    const heatmap = buildHeatmap([e1, e2, e3], 7, now);
    expect(heatmap.maxCount).toBe(2);
    const todayDay = startOfDay(now);
    const todayCell = heatmap.cells.find((c) => c.date === todayDay);
    expect(todayCell?.count).toBe(2);
    expect(todayCell?.intensity).toBeGreaterThan(0);
  });

  it('keeps 84 local calendar days through clock changes, excluding future and cancelled records', () => {
    const now = new Date(2026, 10, 4, 12).getTime();
    const first = new Date(now); first.setDate(first.getDate() - 83); first.setHours(0, 0, 0, 0);
    const outside = new Date(first); outside.setDate(outside.getDate() - 1);
    const current = entry('present', 'demo', now);
    const rows = [entry('first', 'demo', first.getTime()), current, entry('old', 'demo', outside.getTime()),
      entry('future', 'demo', now + 60_000), { ...entry('reversed', 'demo', now), reversedAt: now }];
    const result = buildHeatmap(rows, 84, now);
    expect(result.cells.reduce((s, c) => s + c.count, 0)).toBe(2);
    expect(result.cells.find(c => c.date === first.getTime())?.count).toBe(1);
    expect(new Set(result.cells.map(c => new Date(c.date).toLocaleDateString())).size).toBe(result.cells.length);
    expect(result.cells.every(c => new Date(c.date).getHours() === 0)).toBe(true);
    expect(result.cells.filter(c => c.date >= first.getTime())).toHaveLength(84);
  });

  it('assigns intensity 0 for empty days', () => {
    const now = new Date(2026, 8, 2, 18).getTime();
    const heatmap = buildHeatmap([], 7, now);
    expect(heatmap.cells.every((c) => c.intensity === 0)).toBe(true);
  });

  it('pads to week boundaries (starts on Monday)', () => {
    const now = new Date(2026, 8, 2, 18).getTime(); // Wednesday
    const heatmap = buildHeatmap([], 14, now);
    // Sept 2 2026 is Wednesday → padded start should be Monday Aug 31
    const firstDate = new Date(heatmap.cells[0].date);
    expect(firstDate.getDay()).toBe(1); // Monday
  });
});

describe('getCalendarWeekEntries', () => {
  it('does not turn a future mark in this calendar week into a historical count', () => {
    const now = new Date(2026, 8, 2, 12).getTime();
    expect(getCalendarWeekEntries([entry('valid', 'demo', now), entry('future', 'demo', now + 60_000)], now).map(e => e.id)).toEqual(['valid']);
  });
  it('returns only entries in current calendar week (Mon-Sun)', () => {
    const wednesday = new Date(2026, 8, 2, 18).getTime(); // Wed Sep 2
    const monday = new Date(2026, 7, 31, 12).getTime(); // Mon Aug 31
    const lastSunday = new Date(2026, 7, 30, 12).getTime(); // Sun Aug 30 (prev week)
    const nextMonday = new Date(2026, 8, 7, 12).getTime(); // Mon Sep 7 (next week)
    const entries = [
      entry('1', 'meph', monday),
      entry('2', 'meph', wednesday),
      entry('3', 'meph', lastSunday),
      entry('4', 'meph', nextMonday),
    ];
    const weekEntries = getCalendarWeekEntries(entries, wednesday);
    expect(weekEntries.map((e) => e.id).sort()).toEqual(['1', '2']);
  });
});
