import type { ConsumptionEntry, MoodEntry, SleepEntry } from '../types';
import { TRIGGERS } from '../constants/triggers';
import { startOfDay } from '../utils/date';

// Инсайты — слой корреляций над существующими данными (фаза 1, п.13).
// Правила текстов: PRODUCT.md §Тон, ui-terms.md (без оценок, без причин, без обещаний).

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// Та же граница окна, что в stats.filterEntriesByPeriod: rolling N*24h + 5 мин на часы.
const WINDOW_GRACE = 5 * 60 * 1000;

export type InsightWindow = 7 | 30;

export interface Insight {
  id: 'mood-days' | 'sleep-interval' | 'trigger-pattern';
  text: string;
}

export interface InsightsSummary {
  windowDays: InsightWindow;
  entriesCount: number;
  daysWithEntries: number;
  moodMarks: number;
  /** Средний сон по завершённым ночам в окне; null — отметок нет. */
  avgSleepHours: number | null;
}

export interface InsightsResult {
  summary: InsightsSummary;
  /** Только готовые корреляции; пусто при бедных данных. */
  insights: Insight[];
  /** Честная строка, когда insights пуст; иначе ''. */
  note: string;
}

/**
 * Валентность отметки: знак ощущения (плюс/нейтраль/минус), не оценка человека.
 * «euphoric» и «good» — оба «плюс»: эйфория во время не приравнивается к лучшему самочувствию.
 */
const MOOD_VALENCE: Record<MoodEntry['mood'], number> = {
  euphoric: 1,
  good: 1,
  neutral: 0,
  anxious: -1,
  irritable: -1,
  depressed: -2
};

const SHORT_SLEEP_H = 6;
const LONG_SLEEP_H = 7;
const MIN_GROUP_SIZE = 2;

function isNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function safeAvg(values: number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((acc, v) => acc + v, 0);
  return Number.isFinite(sum) ? sum / values.length : null;
}

/** Часы для текста: без NaN, с запятой, без лишних нулей. */
function hoursText(ms: number): string {
  if (!isNum(ms) || ms <= 0) return '—';
  const h = Math.round((ms / HOUR) * 10) / 10;
  return Number.isInteger(h) ? String(h) : h.toFixed(1).replace('.', ',');
}

function plural(n: number, forms: [string, string, string]): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return forms[0];
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return forms[1];
  return forms[2];
}

function daysLabel(n: number): string {
  return `${n} ${plural(n, ['день', 'дня', 'дней'])}`;
}

/** Длительность завершённой ночи в мс; некорректная/слишком длинная — null. */
function sleepDurationMs(entry: SleepEntry): number | null {
  const direct = isNum(entry.duration) ? entry.duration : null;
  const derived = isNum(entry.startTime) && isNum(entry.endTime) ? entry.endTime - entry.startTime : null;
  const ms = direct !== null && direct > 0 ? direct : derived;
  if (!isNum(ms) || ms <= 0 || ms > DAY) return null;
  return ms;
}

function entryTriggerName(entry: ConsumptionEntry): string | null {
  const custom = entry.customTrigger?.trim();
  if (custom) return custom;
  if (!entry.triggerId) return null;
  const known = TRIGGERS.find((t) => t.id === entry.triggerId);
  if (known && known.id !== 'custom') return known.name;
  const named = entry.triggerName?.trim();
  return named || null;
}

/** Сводка окна: дни с записью, отметки самочувствия, средний сон. Все деления защищены. */
function buildSummary(entries: ConsumptionEntry[], moods: MoodEntry[], sleep: SleepEntry[], windowDays: InsightWindow): InsightsSummary {
  const days = new Set<number>();
  for (const entry of entries) {
    if (isNum(entry.timestamp)) days.add(startOfDay(entry.timestamp));
  }
  const durations = sleep.map(sleepDurationMs).filter(isNum);
  const avgMs = safeAvg(durations);
  return {
    windowDays,
    entriesCount: entries.length,
    daysWithEntries: days.size,
    moodMarks: moods.length,
    avgSleepHours: avgMs === null ? null : Math.round((avgMs / HOUR) * 10) / 10
  };
}

/** Дни с записью × среднее самочувствие. Только при ≥2 отметках в каждой группе. */
function moodDaysInsight(entries: ConsumptionEntry[], moods: MoodEntry[]): Insight | null {
  const days = new Set(entries.filter((e) => isNum(e.timestamp)).map((e) => startOfDay(e.timestamp)));
  const onDays: number[] = [];
  const offDays: number[] = [];
  for (const mood of moods) {
    if (!isNum(mood.timestamp)) continue;
    const valence = MOOD_VALENCE[mood.mood];
    if (!isNum(valence)) continue;
    (days.has(startOfDay(mood.timestamp)) ? onDays : offDays).push(valence);
  }
  if (onDays.length < MIN_GROUP_SIZE || offDays.length < MIN_GROUP_SIZE) return null;
  const on = safeAvg(onDays);
  const off = safeAvg(offDays);
  if (on === null || off === null) return null;
  const diff = on - off;
  let text: string;
  if (diff <= -0.4) {
    text = 'В дни с записью самочувствие по отметкам ниже, чем в дни без.';
  } else if (diff >= 0.4) {
    text = 'В дни с записью самочувствие по отметкам выше, чем в дни без.';
  } else {
    text = 'Самочувствие по отметкам в дни с записью и без — почти одинаковое.';
  }
  return { id: 'mood-days', text };
}

/** Интервал до следующей записи × сон накануне этой следующей записи. */
function sleepIntervalInsight(entries: ConsumptionEntry[], sleep: SleepEntry[]): Insight | null {
  const sorted = entries
    .filter((e) => isNum(e.timestamp))
    .sort((a, b) => a.timestamp - b.timestamp);
  const closed = sleep
    .map((s) => ({ end: s.endTime, duration: sleepDurationMs(s) }))
    .filter((s): s is { end: number; duration: number } => isNum(s.end) && s.duration !== null);

  const shortIntervals: number[] = [];
  const longIntervals: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1].timestamp;
    const next = sorted[i].timestamp;
    const interval = next - prev;
    if (!isNum(interval) || interval <= 10 * 60 * 1000) continue;
    // Ночь внутри интервала, завершившаяся незадолго до следующей записи (≤12 ч).
    let best: { end: number; duration: number } | null = null;
    for (const s of closed) {
      if (s.end < prev || s.end > next || next - s.end > 12 * HOUR) continue;
      if (!best || s.end > best.end) best = s;
    }
    if (!best) continue;
    const hours = best.duration / HOUR;
    if (hours < SHORT_SLEEP_H) shortIntervals.push(interval);
    else if (hours >= LONG_SLEEP_H) longIntervals.push(interval);
  }
  if (shortIntervals.length < MIN_GROUP_SIZE || longIntervals.length < MIN_GROUP_SIZE) return null;
  const shortAvg = safeAvg(shortIntervals);
  const longAvg = safeAvg(longIntervals);
  if (shortAvg === null || longAvg === null) return null;
  const shortText = hoursText(shortAvg);
  const longText = hoursText(longAvg);
  let text: string;
  if (shortAvg - longAvg <= -1 * HOUR) {
    text = `После сна меньше ${SHORT_SLEEP_H} часов пауза до следующей записи короче: ${shortText} ч против ${longText} ч после сна от ${LONG_SLEEP_H} часов.`;
  } else if (shortAvg - longAvg >= 1 * HOUR) {
    text = `После сна меньше ${SHORT_SLEEP_H} часов пауза до следующей записи длиннее: ${shortText} ч против ${longText} ч после сна от ${LONG_SLEEP_H} часов.`;
  } else {
    text = `Пауза до следующей записи примерно одинаковая после короткого и длинного сна: ${shortText} ч против ${longText} ч.`;
  }
  return { id: 'sleep-interval', text };
}

/** Триггеры: частота без выводов о причинах. */
function triggerInsight(entries: ConsumptionEntry[]): Insight | null {
  const names: string[] = [];
  for (const entry of entries) {
    const name = entryTriggerName(entry);
    if (name) names.push(name);
  }
  if (names.length < MIN_GROUP_SIZE + 1) return null; // <3 отмеченных — сравнивать нечего
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  let topName = '';
  let topCount = 0;
  for (const [name, count] of counts) {
    if (count > topCount) {
      topName = name;
      topCount = count;
    }
  }
  if (topCount < 2 || topCount === names.length) return null; // один вариант или «всё одинаково» — не паттерн
  const total = names.length;
  const all = entries.length;
  const text = `Триггер отмечен в ${total} из ${all} записей за период; чаще всего — «${topName}», ${topCount} ${plural(topCount, ['раз', 'раза', 'раз'])}.`;
  return { id: 'trigger-pattern', text };
}

function emptyNote(windowDays: InsightWindow): string {
  return `Мало данных за ${daysLabel(windowDays)}, чтобы что-то сказать. Как накопишь больше отметок — картина появится.`;
}

export function buildInsights(
  entries: ConsumptionEntry[],
  moods: MoodEntry[],
  sleep: SleepEntry[],
  windowDays: InsightWindow,
  now = Date.now()
): InsightsResult {
  const from = now - windowDays * DAY;
  const to = now + WINDOW_GRACE;
  const windowEntries = (Array.isArray(entries) ? entries : []).filter(
    (e) => e && !e.reversedAt && isNum(e.timestamp) && e.timestamp >= from && e.timestamp <= to
  );
  const windowMoods = (Array.isArray(moods) ? moods : []).filter(
    (m) => m && isNum(m.timestamp) && m.timestamp >= from && m.timestamp <= to
  );
  const windowSleep = (Array.isArray(sleep) ? sleep : []).filter(
    (s) => s && isNum(s.endTime) && s.endTime! >= from && s.endTime! <= to
  );

  const insights: Insight[] = [];
  const mood = moodDaysInsight(windowEntries, windowMoods);
  if (mood) insights.push(mood);
  const sleepLink = sleepIntervalInsight(windowEntries, windowSleep);
  if (sleepLink) insights.push(sleepLink);
  const triggers = triggerInsight(windowEntries);
  if (triggers) insights.push(triggers);

  return {
    summary: buildSummary(windowEntries, windowMoods, windowSleep, windowDays),
    insights,
    note: insights.length === 0 ? emptyNote(windowDays) : ''
  };
}
