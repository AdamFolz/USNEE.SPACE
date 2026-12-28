import { describe, expect, it } from 'vitest';
import type { ConsumptionEntry, MoodEntry, SleepEntry } from '../types';
import { buildObservationHistory, type ObservationInput, type ObservationLayer } from './observationHistory';

const date = (d: number, hour = 9, minute = 0) => new Date(2026, 11, d, hour, minute).getTime();
const now = date(28, 12);
const journal = (id: string, timestamp: number, notes?: string): ConsumptionEntry => ({
  id, timestamp, notes, substanceId: 'custom', methodId: 'unknown', dose: 0,
  doseUnit: '', methodDetails: {}, alone: false, createdAt: timestamp, updatedAt: timestamp
});
const mood = (id: string, timestamp: number): MoodEntry => ({ id, timestamp, mood: 'neutral', intensity: 1 });
const sleep = (id: string, endTime: number, minutes?: number): SleepEntry => ({
  id, endTime, startTime: endTime - 8 * 3_600_000, duration: minutes === undefined ? undefined : minutes * 60_000
});
const data = (partial: Partial<ObservationInput> = {}): ObservationInput => ({
  entries: [], moods: [], sleep: [], water: [], food: [], ...partial
});
function history(input: ObservationInput, period: '7d' | '30d' | 'all', layer: ObservationLayer, at = now, excluded = new Set<string>()) {
  const result = buildObservationHistory(input, period, layer, at, excluded);
  if (result.status !== 'ok') throw new Error(result.status);
  return result;
}

describe('retrospective observation history', () => {
  it('uses inclusive calendar days and exact present cutoff, not a trailing 168-hour window', () => {
    const input = data({ entries: [
      journal('previous', date(21, 23, 59)), journal('first', date(22, 0)),
      journal('now', now), journal('future', date(28, 12, 1)), journal('bad', NaN)
    ] });
    const result = history(input, '7d', 'journal');
    expect([result.firstDay, result.lastDay, result.dayCount]).toEqual(['2026-12-22', '2026-12-28', 7]);
    expect(result.days.map(day => day.value)).toEqual([1, null, null, null, null, null, 1]);
    expect([result.coverageDays, result.total]).toEqual([2, 2]);
  });

  it('has 30 calendar days across a month and year boundary', () => {
    const result = history(data(), '30d', 'journal', new Date(2027, 0, 3, 10).getTime());
    expect([result.firstDay, result.lastDay, result.days.length]).toEqual(['2026-12-05', '2027-01-03', 30]);
  });

  it('does not drop or duplicate dates across daylight-saving transitions', () => {
    for (const [month, day, span] of [
      [2, 12, ['2026-03-06', '2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12']],
      [10, 4, ['2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04']]
    ] as const) {
      const result = history(data(), '7d', 'journal', new Date(2026, month, day, 0, 30).getTime());
      expect(result.days.map(d => d.day)).toEqual(span);
    }
  });

  it('keeps the all-time range common to each layer, even without diary records', () => {
    const input = data({ moods: [mood('first', date(3))], sleep: [sleep('s', date(28), 300)] });
    for (const layer of ['journal', 'mood', 'sleep', 'notes'] as const) {
      const result = history(input, 'all', layer);
      expect([result.firstDay, result.lastDay, result.dayCount]).toEqual(['2026-12-03', '2026-12-28', 26]);
    }
    expect(history(input, 'all', 'journal').coverageDays).toBe(0);
    expect(history(input, 'all', 'mood').total).toBe(1);
  });

  it('distinguishes empty all-time, empty period, and explicit zero notes', () => {
    expect(history(data(), 'all', 'notes')).toMatchObject({ firstDay: null, days: [], coverageDays: 0, total: 0 });
    expect(history(data(), '7d', 'sleep')).toMatchObject({ dayCount: 7, coverageDays: 0, total: null });
    const input = data({ entries: [journal('blank', date(22), '  '), journal('notes', date(24), '  факт ')] });
    const result = history(input, '7d', 'notes');
    expect(result.days.map(day => day.value)).toEqual([0, null, 1, null, null, null, null]);
    expect(result.days[2].sources[0].note).toBe('  факт ');
    expect([result.coverageDays, result.total, result.sourceCount]).toEqual([2, 1, 2]);
  });

  it('calculates recorded sleep duration in minutes on wake dates; one incomplete day is not an average of its fragments', () => {
    const input = data({ sleep: [
      sleep('one', date(22), 400), sleep('two', date(22, 10), 50),
      sleep('three', date(23), 375), sleep('unknown', date(26)),
      sleep('known-fragment', date(26, 10), 60), sleep('end', date(28), 480),
      sleep('future', date(29), 420)
    ] });
    const result = history(input, '7d', 'sleep');
    expect(result.days.map(day => day.value)).toEqual([450, 375, null, null, null, null, 480]);
    expect([result.total, result.coverageDays, result.sourceCount]).toEqual([435, 3, 6]);
    expect(result.days[4].sources).toHaveLength(2);
  });

  it('does not derive sleep from times or count unfinished, zero or invalid durations as known', () => {
    const input = data({ sleep: [
      sleep('missing-duration', date(22)), { id: 'ongoing', startTime: date(23), duration: 480 * 60_000 },
      sleep('zero', date(24), 0), sleep('nan', date(25), NaN),
      { id: 'reversed-times', startTime: date(27), endTime: date(26), duration: 120_000 }
    ] });
    const result = history(input, '7d', 'sleep');
    expect([result.total, result.coverageDays, result.sourceCount]).toEqual([null, 0, 5]);
    expect(result.days.every(day => day.value === null)).toBe(true);
    expect(result.days[1].sources[0]).toMatchObject({ id: 'ongoing', durationMinutes: null });
  });

  it('counts unique IDs once, keeps latest journal version, and does not resurrect reversed records', () => {
    const entry = journal('one', date(22));
    const input = data({ entries: [entry, { ...entry, updatedAt: now, notes: 'new' },
      { ...journal('removed', date(23)), reversedAt: now }, journal('removed', date(23))],
      moods: [mood('one', date(22)), mood('one', date(22, 10)), mood('two', date(22, 11))]
    });
    expect(history(input, '7d', 'journal').total).toBe(1);
    expect(history(input, '7d', 'notes').total).toBe(1);
    expect(history(input, '7d', 'mood').total).toBe(2);
    expect(history(input, '7d', 'mood').coverageDays).toBe(1);
  });

  it('retains the calendar and original input during temporary exclusion, with no cross-layer effect', () => {
    const input = data({ sleep: Object.freeze([
      Object.freeze(sleep('id', date(22), 450)), Object.freeze(sleep('b', date(23), 375)),
      Object.freeze(sleep('last', date(28), 480))
    ]), moods: [mood('last', date(28))] });
    const snapshot = JSON.stringify(input);
    const original = history(input, 'all', 'sleep');
    const changed = history(input, 'all', 'sleep', now, new Set(['last']));
    expect([changed.firstDay, changed.lastDay, changed.total, changed.coverageDays]).toEqual([
      original.firstDay, original.lastDay, 413, 2
    ]);
    expect(original.total).toBe(435);
    expect(history(input, 'all', 'sleep').total).toBe(original.total);
    expect(history(input, 'all', 'mood').total).toBe(1);
    expect(JSON.stringify(input)).toBe(snapshot);
  });

  it('handles long history without silently truncating dates or allocating an unbounded timeline', () => {
    const long = data({ entries: [journal('old', new Date(2000, 0, 1).getTime())] });
    expect(history(long, 'all', 'journal')).toMatchObject({ firstDay: '2000-01-01', total: 1, coverageDays: 1 });
    const huge = data({ entries: [journal('old', new Date(1800, 0, 1).getTime())] });
    expect(buildObservationHistory(huge, 'all', 'journal', now)).toMatchObject({
      status: 'range-too-large', firstDay: '1800-01-01', lastDay: '2026-12-28'
    });
    expect(history(huge, '7d', 'journal').total).toBe(0);
  });

  it('matches P15b fixture known water ml, unresolved counts, calendar windows and trial IDs', () => {
    const at = 1777636800000;
    const rows = [
      ['W01', 1777032000000, 100, 'мл'], ['W02', 1777104000000, 120, 'мл'], ['W03', 1777104000000, 120, 'мл'],
      ['W04', 1777194000000, 1, 'стакан'], ['W05', 1777284000000, 0, 'мл'], ['W06', 1777456800000, 80, 'мл'],
      ['W07', 1777640400000, 50, 'мл'], ['W08', 1774000800000, 60, 'мл'], ['W09', 1775044800000, 1, 'cup'],
      ['W10', 1777633200000, 40, 'мл']
    ] as const;
    const water = [...rows, rows[1]].map(([id, timestamp, amount, unit]) => ({ id, timestamp, amount, unit }));
    const input = data({ water });
    const snap = JSON.stringify(input);
    const week = history(input, '7d', 'water', at);
    expect(week).toMatchObject({ dayCount: 7, total: 360, sourceCount: 6, coverageDays: 4, recordedDays: 5,
      water: { knownCount: 5, unresolvedCount: 1 } });
    expect(week.days[0].sources.map(row => row.id).sort()).toEqual(['W02', 'W03']);
    expect(week.days[0].value).toBe(240);
    expect(week.days[1]).toMatchObject({ value: null, water: { knownCount: 0, unresolvedCount: 1 } });
    expect(week.days[2]).toMatchObject({ value: 0, water: { knownCount: 1, unresolvedCount: 0 } });
    expect(week.days[3]).toMatchObject({ value: null, water: { knownCount: 0, unresolvedCount: 0 } });
    expect(history(input, '30d', 'water', at)).toMatchObject({ total: 460, coverageDays: 5, recordedDays: 6,
      water: { knownCount: 6, unresolvedCount: 1 } });
    expect(history(input, 'all', 'water', at)).toMatchObject({ total: 520, dayCount: 43, coverageDays: 6, recordedDays: 8,
      water: { knownCount: 7, unresolvedCount: 2 } });
    const trial = history(input, '7d', 'water', at, new Set(['W02']));
    expect([trial.total, trial.days[0].value, trial.days[0].sources[0].id]).toEqual([240, 120, 'W03']);
    expect(history(input, '7d', 'water', at).total).toBe(360);
    expect(JSON.stringify(input)).toBe(snap);
  });

  it('keeps true, false and absent food facts distinct across the P15b calendar windows', () => {
    const at = 1777636800000;
    const rows = [
      ['F01', 1774000800000, true], ['F02', 1775044800000, false], ['F03', 1777032000000, true],
      ['F04', 1777107600000, false], ['F05', 1777194000000, true], ['F06', 1777204800000, false],
      ['F07', 1777456800000, true], ['F08', 1777633200000, false], ['F09', 1777640400000, true]
    ] as const;
    const input = data({ food: rows.map(([id, timestamp, ate]) => ({ id, timestamp, ate, description: id === 'F05' ? 'Тестовый текст' : undefined })) });
    const week = history(input, '7d', 'food', at);
    expect(week).toMatchObject({ total: 5, coverageDays: 4, recordedDays: 4, food: { ate: 2, notAte: 3, unresolved: 0 } });
    expect(week.days[0]).toMatchObject({ value: 1, food: { ate: 0, notAte: 1 }, sources: [{ id: 'F04', ate: false }] });
    expect(week.days[1]).toMatchObject({ value: 2, food: { ate: 1, notAte: 1 } });
    expect(week.days[1].sources.map(row => row.id).sort()).toEqual(['F05', 'F06']);
    expect(week.days[3]).toMatchObject({ value: null, sources: [] });
    expect(history(input, '30d', 'food', at)).toMatchObject({ total: 6, coverageDays: 5, food: { ate: 3, notAte: 3 } });
    expect(history(input, 'all', 'food', at)).toMatchObject({ total: 8, dayCount: 43, coverageDays: 7, food: { ate: 4, notAte: 4 } });
    expect(history(input, '7d', 'food', at, new Set(['F04'])).food).toMatchObject({ ate: 2, notAte: 2 });
    expect(history(input, '7d', 'notes', at).sourceCount).toBe(0);
  });

  it('does not replace empty or unmeasurable water and malformed food with known zeros', () => {
    expect(history(data(), 'all', 'water')).toMatchObject({ total: null, coverageDays: 0, sourceCount: 0 });
    const input = data({ water: [{ id: 'u', timestamp: date(22), amount: 0, unit: 'cup' }],
      food: [{ id: 'invalid', timestamp: date(22), ate: undefined as unknown as boolean }] });
    expect(history(input, '7d', 'water')).toMatchObject({ total: null, sourceCount: 1, coverageDays: 0, recordedDays: 1 });
    expect(history(input, '7d', 'food')).toMatchObject({ total: null, sourceCount: 1, coverageDays: 0, recordedDays: 1, food: { unresolved: 1 } });
    expect(history(input, '7d', 'food').days[0].value).toBeNull();
  });
});
