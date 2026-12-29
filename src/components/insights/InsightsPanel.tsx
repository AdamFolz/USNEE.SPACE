import { useMemo } from 'react';
import { Lightbulb, Sparkles } from 'lucide-react';
import type { ConsumptionEntry, MoodEntry, SleepEntry } from '../../types';
import { buildInsights } from '../../domain/insights';
import type { StatsPeriod } from '../../domain/stats';
import { Surface } from '../ui';

export interface InsightsPanelProps {
  entries: ConsumptionEntry[];
  moods: MoodEntry[];
  sleep: SleepEntry[];
  period?: StatsPeriod;
  now?: number;
}

export function InsightsPanel({ entries, moods, sleep, period = '7d', now = Date.now() }: InsightsPanelProps) {
  const days = period === '7d' ? 7 : period === '30d' ? 30 : 'all';
  const data = useMemo(() => buildInsights(entries, moods, sleep, days, now), [entries, moods, sleep, days, now]);
  if (!data.insights.length) return <section aria-label="Инсайты">
    <p className="text-caption text-usnee-text2">Инсайты: {data.note.charAt(0).toLowerCase() + data.note.slice(1)}</p>
  </section>;
  return <section className="space-y-2" aria-labelledby="insights-title">
    <h2 id="insights-title" className="flex items-center gap-2 text-title-md">
      <Sparkles className="h-4 w-4 text-usnee-accent" aria-hidden="true" />Инсайты
    </h2>
    <p className="text-caption text-usnee-text3">Что совпало в твоих отметках. Совпадение не доказывает причину.</p>
    <ul className="space-y-2">{data.insights.map(insight => <li key={insight.id}>
      <Surface variant="glass" className="flex items-start gap-3 p-4">
        <Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-usnee-accent" aria-hidden="true" />
        <p className="text-body-sm">{insight.text}</p>
      </Surface>
    </li>)}</ul>
  </section>;
}
export default InsightsPanel;
