import { useId } from 'react';
import { Activity } from 'lucide-react';
import type { ObservationHistory } from '../../domain/observationHistory';
import { formatCountRu, RECORD_FORMS } from '../../utils/pluralize';
import { Surface } from '../ui';

type History = Extract<ObservationHistory, { status: 'ok' }>;
const fmt = (iso: string) => iso.slice(8) + '.' + iso.slice(5, 7);
const countLabel = (n: number) => formatCountRu(n, RECORD_FORMS);

export function JournalRhythm({ history }: { history: History }) {
  const titleId = useId(), descriptionId = useId();
  // Bound the SVG for long all-time histories; no days or entries are discarded.
  const span = Math.max(1, Math.ceil(history.days.length / 30));
  const groups: { first: string; last: string; count: number }[] = [];
  for (let i = 0; i < history.days.length; i++) {
    const day = history.days[i];
    if (i % span === 0) groups.push({ first: day.day, last: day.day, count: 0 });
    const group = groups[groups.length - 1];
    group.last = day.day;
    group.count += day.sources.length;
  }
  const max = Math.max(1, ...groups.map(g => g.count));
  const step = 300 / Math.max(1, groups.length);
  const sparse = groups.length <= 7 && span === 1;
  const describe = (g: typeof groups[number]) => (g.first === g.last ? g.first : g.first + ' – ' + g.last) + ': ' + countLabel(g.count);
  return <section aria-label="Ритм записей">
    <Surface className="space-y-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <strong className="text-title-xl tabular-nums">{countLabel(history.sourceCount)}</strong>
        <span className="text-caption text-usnee-text2">{formatCountRu(history.recordedDays, ['день', 'дня', 'дней'])} с записями</span>
      </div>
      {groups.length > 0 && history.sourceCount > 0 && <>
        <h3 className="flex items-center gap-2 text-body-sm font-bold"><Activity className="h-4 w-4 text-usnee-accent" aria-hidden="true" />Ритм записей</h3>
        <svg viewBox="0 0 300 69" className="block h-auto w-full max-h-32 text-usnee-accent" role="img" aria-labelledby={titleId + ' ' + descriptionId}>
          <title id={titleId}>Количество записей за выбранный период</title>
          <desc id={descriptionId}>{groups.map(describe).join('; ')}</desc>
          {groups.map((g, i) => {
            const h = g.count / max * 38, x = i * step + step / 2;
            return <g key={g.first} data-count={g.count}>
              <title>{describe(g)}</title>
              {g.count ? <rect x={x - step * .34} y={52 - h} width={step * .68} height={h} rx={1} fill="currentColor" />
                : <line x1={x - step * .25} x2={x + step * .25} y1="52" y2="52" stroke="currentColor" opacity=".45" />}
              {sparse && <text x={x} y={48 - h} textAnchor="middle" fill="currentColor" fontSize="9">{g.count}</text>}
              {sparse && <text x={x} y="67" textAnchor="middle" className="fill-current text-usnee-text2" fontSize="9">{fmt(g.first)}</text>}
            </g>;
          })}
        </svg>
        {!sparse && <div className="flex justify-between text-caption tabular-nums text-usnee-text2"><span>{fmt(groups[0].first)}.{groups[0].first.slice(0,4)}</span><span>{fmt(groups[groups.length - 1].last)}.{groups[groups.length - 1].last.slice(0,4)}</span></div>}
        <p className="text-caption text-usnee-text3">{span === 1 ? 'Число записей по дням. Черта означает ноль.' : 'Записи по отрезкам в ' + formatCountRu(span, ['день', 'дня', 'дней']) + '; последний отрезок может быть короче.'}</p>
      </>}
    </Surface>
  </section>;
}
