import { useMemo, useState } from 'react';
import { Lightbulb, Sparkles } from 'lucide-react';
import type { ConsumptionEntry, MoodEntry, SleepEntry } from '../../types';
import { buildInsights, type InsightWindow } from '../../domain/insights';
import { Surface } from '../ui';

const windows: Array<{ id: InsightWindow; label: string }> = [
  { id: 7, label: '7 дней' },
  { id: 30, label: '30 дней' }
];

function summaryParts(summary: ReturnType<typeof buildInsights>['summary']): string {
  const days = `${summary.daysWithEntries} ${pluralDays(summary.daysWithEntries)} с записью`;
  const moods = `${summary.moodMarks} ${plural(summary.moodMarks, ['отметка', 'отметки', 'отметок'])} самочувствия`;
  const sleep = summary.avgSleepHours === null
    ? 'Сон: отметок пока нет'
    : `сон в среднем ${String(summary.avgSleepHours).replace('.', ',')} ч`;
  return `За ${summary.windowDays} ${pluralDays(summary.windowDays)}: ${days} · ${moods} · ${sleep}`;
}

function plural(n: number, forms: [string, string, string]): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return forms[0];
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return forms[1];
  return forms[2];
}

function pluralDays(n: number): string {
  return plural(n, ['день', 'дня', 'дней']);
}

export interface InsightsPanelProps {
  entries: ConsumptionEntry[];
  moods: MoodEntry[];
  sleep: SleepEntry[];
}

export function InsightsPanel({ entries, moods, sleep }: InsightsPanelProps) {
  const [windowDays, setWindowDays] = useState<InsightWindow>(7);
  const data = useMemo(
    () => buildInsights(entries, moods, sleep, windowDays),
    [entries, moods, sleep, windowDays]
  );

  return (
    <section className="space-y-3" aria-labelledby="insights-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="insights-title" className="flex items-center gap-2 text-title-md">
          <Sparkles className="h-4 w-4 text-usnee-accent" aria-hidden="true" />
          Инсайты
        </h2>
        <div className="flex rounded-full border border-usnee-border bg-usnee-surface2 p-0.5" role="group" aria-label="Окно инсайтов">
          {windows.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={windowDays === item.id}
              onClick={() => setWindowDays(item.id)}
              className={`min-h-11 rounded-full px-3 text-caption font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus ${windowDays === item.id ? 'bg-usnee-brand text-white' : 'text-usnee-text2'}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <p className="text-caption text-usnee-text3">Что совпало в твоих отметках. Приложение не утверждает, что одно вызывает другое.</p>

      {data.insights.length > 0 ? (
        <ul className="space-y-2">
          {data.insights.map((insight) => (
            <li key={insight.id}>
              <Surface variant="glass" className="flex items-start gap-3 p-4">
                <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-usnee-accent" aria-hidden="true" />
                <p className="text-body-sm">{insight.text}</p>
              </Surface>
            </li>
          ))}
        </ul>
      ) : (
        <Surface variant="glass" className="p-4">
          <p className="text-body-sm text-usnee-text2">{data.note}</p>
        </Surface>
      )}

      <p className="text-caption text-usnee-text3">{summaryParts(data.summary)}</p>
    </section>
  );
}

export default InsightsPanel;
