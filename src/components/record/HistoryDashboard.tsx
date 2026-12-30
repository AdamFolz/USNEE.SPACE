import { useMemo } from 'react';
import { Activity, Droplet, Flame } from 'lucide-react';
import type { ConsumptionEntry, Batch } from '../../types';
import type { HeatmapCell } from '../../domain/stats';
import { buildHeatmap, aggregateRecordedQuantities, usageStreak, cleanStreak } from '../../domain/stats';
import { Surface } from '../ui';
import { periodStart, recordedJournal } from '../../domain/reporting';
import { formatCountRu, RECORD_FORMS } from '../../utils/pluralize';

const HEATMAP_DAYS = 84; // ~12 weeks

const INTENSITY_COLORS = [
  'bg-usnee-surface3',
  'bg-usnee-brand/25',
  'bg-usnee-brand/45',
  'bg-usnee-brand/70',
  'bg-usnee-brand'
];

function formatDateLabel(ts: number): string {
  return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function HistoryDashboard({ entries }: { entries: ConsumptionEntry[]; batches: Batch[] }) {
  const now = Date.now();
  const liveEntries = useMemo(() => recordedJournal(entries, now), [entries, now]);
  const monthEntries = useMemo(() => liveEntries.filter(entry => entry.timestamp >= periodStart('30d', now)), [liveEntries, now]);
  const heatmap = useMemo(() => buildHeatmap(liveEntries, HEATMAP_DAYS, now), [liveEntries, now]);
  const recorded = useMemo(() => aggregateRecordedQuantities(monthEntries), [monthEntries]);
  const usageDays = useMemo(() => usageStreak(liveEntries), [liveEntries]);
  const cleanDays = useMemo(() => cleanStreak(liveEntries, Date.now()), [liveEntries]);

  const weeks = useMemo(() => {
    const result: HeatmapCell[][] = [];
    for (let i = 0; i < heatmap.cells.length; i += 7) {
      result.push(heatmap.cells.slice(i, i + 7));
    }
    return result;
  }, [heatmap]);

  // The first partial calendar week must not disappear; the label counts exactly the rendered dates.
  const visibleWeeks = weeks;
  const activityCount = heatmap.cells.reduce((sum, cell) => sum + cell.count, 0);
  const totalEntries = liveEntries.length;
  const totalEntries30d = monthEntries.length;

  return (
    <div className="space-y-3">
      <Surface className="grid grid-cols-3 divide-x divide-usnee-borderSubtle px-1 py-2.5 text-center">
        <div className="px-2">
          <p className="flex items-center justify-center gap-1 text-caption text-usnee-text3">
            <Flame className="h-3.5 w-3.5 text-usnee-accent" aria-hidden="true" />
            подряд
          </p>
          <p className="mt-0.5 text-title-md tabular-nums">{usageDays}</p>
        </div>
        <div className="px-2">
          <p className="text-caption text-usnee-text3">без записей</p>
          <p className="mt-0.5 text-title-md tabular-nums text-usnee-success">{cleanDays}</p>
        </div>
        <div className="px-2">
          <p className="text-caption text-usnee-text3">всего / 30д</p>
          <p className="mt-0.5 text-title-md tabular-nums">
            {totalEntries}
            <span className="text-usnee-text3"> / {totalEntries30d}</span>
          </p>
        </div>
      </Surface>

      <Surface className="p-3">
        <div className="mb-2 flex items-center justify-between">
          <p className="flex items-center gap-1.5 text-caption uppercase text-usnee-text3">
            <Activity className="h-3.5 w-3.5" aria-hidden="true" />
            Активность · 12 недель
          </p>
          <p className="text-caption text-usnee-text3">{formatCountRu(activityCount, RECORD_FORMS)}</p>
        </div>
        <div className="flex gap-1 overflow-x-auto pb-1" role="img" aria-label="Тепловая карта активности по дням">
          {visibleWeeks.map((week, wi) => (
            <div key={wi} className="flex flex-col gap-1">
              {week.map((cell) => (
                <div
                  key={cell.date}
                  className={`h-3.5 w-3.5 rounded-[3px] ${INTENSITY_COLORS[cell.intensity]}`}
                  aria-label={`${formatDateLabel(cell.date)}: ${formatCountRu(cell.count, RECORD_FORMS)}`}
                  title={`${formatDateLabel(cell.date)}: ${cell.count}`}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="mt-1.5 flex items-center justify-end gap-1 text-caption text-usnee-text3">
          <span>меньше</span>
          {INTENSITY_COLORS.map((color, index) => (
            <div key={index} className={`h-2 w-2 rounded-[2px] ${color}`} />
          ))}
          <span>больше</span>
        </div>
      </Surface>

      {recorded.length > 0 && (
        <Surface className="p-3">
          <p className="mb-1.5 flex items-center gap-1.5 text-caption uppercase text-usnee-text3">
            <Droplet className="h-3.5 w-3.5 text-usnee-accent" aria-hidden="true" />
            Записанные количества · 30 дней
          </p>
          <div className="divide-y divide-usnee-borderSubtle">
            {recorded.map(item => (
              <div key={item.id} className="space-y-1 py-2 text-body-sm">
                <span className="font-semibold text-usnee-text2 [overflow-wrap:anywhere]">{item.label}</span>
                {item.byUnit.length > 0 && (
                  <div className="flex flex-wrap gap-x-3 gap-y-1 font-bold tabular-nums">
                    {item.byUnit.map(({ unit, total }) => <span key={unit}>{total.toLocaleString('ru-RU', { maximumSignificantDigits: 15 })} {unit}</span>)}
                  </div>
                )}
                {item.unresolvedCount > 0 && <p className="text-caption text-usnee-text3">Неучтённые количества: {formatCountRu(item.unresolvedCount, RECORD_FORMS)}</p>}
              </div>
            ))}
          </div>
          <p className="mt-1 text-caption text-usnee-text3">Единицы из записей показаны отдельно, без пересчёта.</p>
        </Surface>
      )}
    </div>
  );
}
