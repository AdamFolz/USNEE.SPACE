import { describe, expect, it } from 'vitest';
import type { ConsumptionEntry, MoodEntry, SleepEntry } from '../types';
import { buildInsights } from './insights';

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const NOW = new Date(2026, 11, 3, 12).getTime();

function entry(id: string, timestamp: number, extra: Partial<ConsumptionEntry> = {}): ConsumptionEntry {
  return {
    id, substanceId: 'meph', methodId: 'inject', timestamp,
    dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true,
    createdAt: timestamp, updatedAt: timestamp, ...extra
  };
}

function mood(id: string, timestamp: number, m: MoodEntry['mood']): MoodEntry {
  return { id, timestamp, mood: m, intensity: 3 };
}

function sleep(id: string, endTime: number, hours: number): SleepEntry {
  return { id, startTime: endTime - hours * HOUR, endTime, duration: hours * HOUR };
}

function assertNoNumericLeaks(result: ReturnType<typeof buildInsights>) {
  const blob = JSON.stringify(result);
  expect(blob).not.toContain('NaN');
  expect(blob).not.toContain('Infinity');
  for (const insight of result.insights) {
    expect(insight.text).not.toMatch(/NaN|Infinity|undefined/);
  }
}

describe('buildInsights — краевые объёмы данных', () => {
  it('insights on zero records: no crash, honest note, no NaN', () => {
    const result = buildInsights([], [], [], 7, NOW);
    assertNoNumericLeaks(result);
    expect(result.insights).toEqual([]);
    expect(result.note).toBe('За 7 дней недостаточно сопоставимых отметок.');
    expect(result.summary).toEqual({
      windowDays: 7, entriesCount: 0, daysWithEntries: 0, moodMarks: 0, avgSleepHours: null
    });
  });

  it('insights on one record: no correlation invented, note is honest', () => {
    const result = buildInsights(
      [entry('1', NOW - HOUR)],
      [mood('m1', NOW - HOUR, 'good')],
      [sleep('s1', NOW - 2 * HOUR, 8)],
      7,
      NOW
    );
    assertNoNumericLeaks(result);
    expect(result.insights).toEqual([]);
    expect(result.note).toContain('недостаточно сопоставимых отметок');
    expect(result.summary.entriesCount).toBe(1);
    expect(result.summary.avgSleepHours).toBe(8);
  });

  it('insights on 500 records: finite output, no NaN or Infinity, texts renderable', () => {
    const entries: ConsumptionEntry[] = [];
    const moods: MoodEntry[] = [];
    const sleeps: SleepEntry[] = [];
    for (let i = 0; i < 500; i++) {
      const ts = NOW - (i % 30) * DAY - (i % 24) * HOUR;
      entries.push(entry(`e${i}`, ts, i % 3 === 0 ? { triggerId: 'stress' } : i % 3 === 1 ? { triggerId: 'boredom' } : {}));
      moods.push(mood(`m${i}`, ts, i % 4 === 0 ? 'depressed' : i % 4 === 1 ? 'irritable' : i % 4 === 2 ? 'neutral' : 'good'));
      if (i % 5 === 0) sleeps.push(sleep(`s${i}`, ts, i % 10));
    }
    for (const window of [7, 30] as const) {
      const result = buildInsights(entries, moods, sleeps, window, NOW);
      assertNoNumericLeaks(result);
      expect(result.insights.length).toBeGreaterThan(0);
      expect(result.summary.entriesCount).toBeGreaterThan(0);
      expect(Number.isFinite(result.summary.avgSleepHours ?? 0)).toBe(true);
    }
  });

  it('insights on zero records for 30d window: same honesty', () => {
    const result = buildInsights([], [], [], 30, NOW);
    expect(result.insights).toEqual([]);
    expect(result.note).toContain('За 30 дней');
  });
});

describe('buildInsights — границы окна', () => {
  it('excludes data outside the selected calendar dates', () => {
    const inside = entry('in', NOW - 6 * DAY);
    const outside = entry('out', NOW - 8 * DAY, { triggerId: 'stress' });
    const result = buildInsights([inside, outside], [mood('m', NOW - 8 * DAY, 'good')], [sleep('s', NOW - 8 * DAY, 7)], 7, NOW);
    expect(result.summary.entriesCount).toBe(1);
    expect(result.summary.moodMarks).toBe(0);
    expect(result.summary.avgSleepHours).toBe(null);
  });

  it('keeps data inside the 30d window that falls out of the 7d one', () => {
    const data = [entry('e', NOW - 20 * DAY)];
    expect(buildInsights(data, [], [], 7, NOW).summary.entriesCount).toBe(0);
    expect(buildInsights(data, [], [], 30, NOW).summary.entriesCount).toBe(1);
  });

  it('ignores reversed entries', () => {
    const result = buildInsights([entry('e', NOW - HOUR, { reversedAt: NOW })], [], [], 7, NOW);
    expect(result.summary.entriesCount).toBe(0);
    expect(result.note).toContain('недостаточно сопоставимых отметок');
  });
});

describe('buildInsights — дни с записью × самочувствие', () => {
  it('reports lower mood on entry days when marks diverge', () => {
    const entries = [
      entry('e1', NOW - 1 * DAY - 10 * HOUR),
      entry('e2', NOW - 2 * DAY - 10 * HOUR),
      entry('e3', NOW - 3 * DAY - 10 * HOUR)
    ];
    const moods = [
      mood('m1', NOW - 1 * DAY - 5 * HOUR, 'depressed'),
      mood('m2', NOW - 2 * DAY - 5 * HOUR, 'irritable'),
      mood('m3', NOW - 4 * DAY, 'good'),
      mood('m4', NOW - 5 * DAY, 'neutral')
    ];
    const result = buildInsights(entries, moods, [], 7, NOW);
    const insight = result.insights.find((i) => i.id === 'mood-days');
    expect(insight?.text).toBe('В дни с записью самочувствие по отметкам ниже, чем в дни без.');
  });

  it('reports near-equal mood when groups are similar', () => {
    const entries = [entry('e1', NOW - DAY), entry('e2', NOW - 2 * DAY)];
    const moods = [
      mood('m1', NOW - DAY, 'neutral'),
      mood('m2', NOW - 2 * DAY, 'good'),
      mood('m3', NOW - 3 * DAY, 'good'),
      mood('m4', NOW - 4 * DAY, 'neutral')
    ];
    const result = buildInsights(entries, moods, [], 7, NOW);
    expect(result.insights.find((i) => i.id === 'mood-days')?.text)
      .toBe('Самочувствие по отметкам в дни с записью и без — почти одинаковое.');
  });

  it('stays silent when one group has too few marks', () => {
    const entries = [entry('e1', NOW - DAY), entry('e2', NOW - 2 * DAY)];
    const moods = [mood('m1', NOW - DAY, 'depressed'), mood('m2', NOW - 2 * DAY, 'anxious')];
    const result = buildInsights(entries, moods, [], 7, NOW);
    expect(result.insights.find((i) => i.id === 'mood-days')).toBeUndefined();
    expect(result.note).toContain('недостаточно сопоставимых отметок');
  });
});

describe('buildInsights — интервал до следующей записи × сон', () => {
  it('reports shorter pause after short sleep when pairs exist', () => {
    // Две ночи <6ч с короткими паузами и две ночи ≥7ч с длинными.
    const entries = [
      entry('a1', NOW - 6 * DAY - 4 * HOUR), entry('a2', NOW - 6 * DAY),   // 4ч после ночи 4ч
      entry('b1', NOW - 5 * DAY - 4 * HOUR), entry('b2', NOW - 5 * DAY),   // 4ч после ночи 5ч
      entry('c1', NOW - 4 * DAY - 12 * HOUR), entry('c2', NOW - 4 * DAY),  // 12ч после ночи 8ч
      entry('d1', NOW - 3 * DAY - 12 * HOUR), entry('d2', NOW - 3 * DAY)   // 12ч после ночи 9ч
    ];
    const sleeps = [
      sleep('s-a2', NOW - 6 * DAY - 0.5 * HOUR, 4),
      sleep('s-b2', NOW - 5 * DAY - 0.5 * HOUR, 5),
      sleep('s-c2', NOW - 4 * DAY - 0.5 * HOUR, 8),
      sleep('s-d2', NOW - 3 * DAY - 0.5 * HOUR, 9)
    ];
    const result = buildInsights(entries, [], sleeps, 7, NOW);
    const insight = result.insights.find((i) => i.id === 'sleep-interval');
    expect(insight?.text).toBe(
      'После сна меньше 6 часов пауза до следующей записи короче: 4 ч против 12 ч после сна от 7 часов.'
    );
  });

  it('reports roughly equal pauses when both groups match', () => {
    const entries = [
      entry('a1', NOW - 6 * DAY - 8 * HOUR), entry('a2', NOW - 6 * DAY),
      entry('b1', NOW - 5 * DAY - 8 * HOUR), entry('b2', NOW - 5 * DAY),
      entry('c1', NOW - 4 * DAY - 8 * HOUR), entry('c2', NOW - 4 * DAY),
      entry('d1', NOW - 3 * DAY - 8 * HOUR), entry('d2', NOW - 3 * DAY)
    ];
    const sleeps = [
      sleep('s1', NOW - 6 * DAY - 0.5 * HOUR, 4),
      sleep('s2', NOW - 5 * DAY - 0.5 * HOUR, 5),
      sleep('s3', NOW - 4 * DAY - 0.5 * HOUR, 8),
      sleep('s4', NOW - 3 * DAY - 0.5 * HOUR, 9)
    ];
    const result = buildInsights(entries, [], sleeps, 7, NOW);
    expect(result.insights.find((i) => i.id === 'sleep-interval')?.text)
      .toBe('Пауза до следующей записи примерно одинаковая после короткого и длинного сна: 8 ч против 8 ч.');
  });

  it('skips malformed sleep rows (zero, negative, over-day durations) without NaN', () => {
    const entries = [
      entry('e1', NOW - 5 * DAY), entry('e2', NOW - 4 * DAY),
      entry('e3', NOW - 3 * DAY), entry('e4', NOW - 2 * DAY)
    ];
    const sleeps: SleepEntry[] = [
      { id: 'bad0', startTime: NOW - 4 * DAY, endTime: NOW - 4 * DAY, duration: 0 },
      { id: 'badneg', startTime: NOW - 3 * DAY, endTime: NOW - 2 * DAY, duration: -5 * HOUR },
      { id: 'badlong', startTime: NOW - 2 * DAY - 30 * HOUR, endTime: NOW - 2 * DAY, duration: 30 * HOUR }
    ];
    const result = buildInsights(entries, [], sleeps, 7, NOW);
    expect(result.insights.find((i) => i.id === 'sleep-interval')).toBeUndefined();
    assertNoNumericLeaks(result);
  });

  it('stays honest when sleep data is too thin to pair', () => {
    const result = buildInsights(
      [entry('e1', NOW - DAY), entry('e2', NOW - 2 * DAY)],
      [],
      [sleep('s', NOW - 2 * DAY, 5)],
      7,
      NOW
    );
    expect(result.insights.find((i) => i.id === 'sleep-interval')).toBeUndefined();
    expect(result.note).toContain('недостаточно сопоставимых отметок');
  });
});

describe('buildInsights — триггеры', () => {
  it('names the frequent trigger with honest coverage', () => {
    const entries = [
      entry('e1', NOW - DAY, { triggerId: 'stress' }),
      entry('e2', NOW - 2 * DAY, { triggerId: 'stress' }),
      entry('e3', NOW - 3 * DAY, { triggerId: 'boredom' }),
      entry('e4', NOW - 4 * DAY)
    ];
    const result = buildInsights(entries, [], [], 7, NOW);
    expect(result.insights.find((i) => i.id === 'trigger-pattern')?.text)
      .toBe('Триггер отмечен в 3 из 4 записей за период; чаще всего — «Стресс», 2 раза.');
  });

  it('uses custom trigger text as the name', () => {
    const entries = [
      entry('e1', NOW - DAY, { triggerId: 'custom', customTrigger: 'Ночь в клубе' }),
      entry('e2', NOW - 2 * DAY, { triggerId: 'custom', customTrigger: 'Ночь в клубе' }),
      entry('e3', NOW - 3 * DAY, { triggerId: 'pain' })
    ];
    const result = buildInsights(entries, [], [], 7, NOW);
    expect(result.insights.find((i) => i.id === 'trigger-pattern')?.text)
      .toContain('«Ночь в клубе»');
  });

  it('does not invent a pattern when every trigger is unique', () => {
    const entries = [
      entry('e1', NOW - DAY, { triggerId: 'stress' }),
      entry('e2', NOW - 2 * DAY, { triggerId: 'boredom' }),
      entry('e3', NOW - 3 * DAY, { triggerId: 'social' })
    ];
    const result = buildInsights(entries, [], [], 7, NOW);
    expect(result.insights.find((i) => i.id === 'trigger-pattern')).toBeUndefined();
  });
});

describe('buildInsights — тон текстов', () => {
  it('never uses causal, moral or medical wording', () => {
    const banned = [ /потому что/i, /значит, ты/i, /тебе стоит/i, /плох/i, /молодец/i, /сорв/i, /трезв/i, /поможет/i, /безопасн/i, /леч/i, /вывод/i ];
    const entries: ConsumptionEntry[] = [
      entry('e1', NOW - DAY, { triggerId: 'stress' }),
      entry('e2', NOW - 1.2 * DAY, { triggerId: 'stress' }),
      entry('e3', NOW - 2 * DAY, { triggerId: 'boredom' }),
      entry('e4', NOW - 3 * DAY)
    ];
    const moods = [
      mood('m1', NOW - DAY, 'depressed'),
      mood('m2', NOW - 2 * DAY, 'anxious'),
      mood('m3', NOW - 4 * DAY, 'good'),
      mood('m4', NOW - 5 * DAY, 'euphoric')
    ];
    const result = buildInsights(entries, moods, [], 7, NOW);
    const texts = [...result.insights.map((i) => i.text), result.note];
    for (const text of texts) {
      for (const pattern of banned) {
        expect(text).not.toMatch(pattern);
      }
    }
  });
});
