import { useId, useState } from 'react';
import type { ConsumptionEntry, SiteZoneId } from '../../types';
import { isSiteZoneId, siteZoneLabel } from '../../domain/injectionSites';
import { formatCountRu, RECORD_FORMS } from '../../utils/pluralize';
import { Surface } from '../ui';

export type HistoryZone = SiteZoneId | 'unknown';
export const entryHistoryZone = (entry: ConsumptionEntry, siteZones: Record<string, SiteZoneId>): HistoryZone => {
  const zone = entry.siteId ? siteZones[entry.siteId] : undefined;
  return isSiteZoneId(zone) ? zone : 'unknown';
};

export function RecordedZoneMap({ entries, siteZones, selected, onSelect }: {
  entries: ConsumptionEntry[]; siteZones: Record<string, SiteZoneId>;
  selected: HistoryZone | null; onSelect: (id: HistoryZone | null) => void;
}) {
  const [view, setView] = useState(0);
  const [zoom, setZoom] = useState(false);
  const gradient = useId();
  const views = ['Спереди', 'Справа', 'Сзади', 'Слева'];
  const counts = new Map<HistoryZone, number>();
  entries.filter(entry => !entry.reversedAt).forEach(entry => {
    const zone = entryHistoryZone(entry, siteZones);
    counts.set(zone, (counts.get(zone) ?? 0) + 1);
  });
  const recorded = [...counts].sort(([a], [b]) => a.localeCompare(b));
  const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
  const effective = selected && counts.has(selected) ? selected : null;
  const hasKnownZone = recorded.some(([id]) => id !== 'unknown');
  const titleId = useId();
  const button = 'min-h-11 min-w-0 touch-manipulation rounded-lg border px-3 py-1.5 text-body-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus';
  const style = (active: boolean) => `${button} ${active ? 'border-usnee-accent bg-usnee-accent/15 font-semibold text-usnee-text' : 'border-usnee-border text-usnee-text2'}`;
  return (
    <Surface role="region" aria-labelledby={titleId} className="space-y-2 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={titleId} className="text-title-md font-semibold text-usnee-text">Карта мест</h2>
        <span className="text-body-sm tabular-nums text-usnee-text2">{formatCountRu(total, RECORD_FORMS)}</span>
      </div>
      {!hasKnownZone ? (
        <>
          <p role="status" className="text-body-md text-usnee-text2">{total ? 'Зона не определена ни в одной записи.' : 'В журнале пока нет записей.'}</p>
          {effective && <button type="button" className={style(false)} onClick={() => onSelect(null)}>Сбросить фильтр</button>}
        </>
      ) : (
        <>
          <p className="text-body-sm text-usnee-text2">Фильтр по зонам из сохранённых записей.</p>
          <div role="group" aria-label="Фильтр записанных зон" className="grid gap-1.5 sm:grid-cols-2">
            <button type="button" className={style(!effective) + ' flex items-center justify-between gap-2 text-left sm:col-span-2'} aria-pressed={!effective} onClick={() => onSelect(null)}>
              Все записи <span className="tabular-nums">{total}</span>
            </button>
            {recorded.map(([id, count]) => (
              <button type="button" key={id} className={style(effective === id) + ' flex items-center justify-between gap-2 text-left'} aria-pressed={effective === id} onClick={() => onSelect(id)}>
                <span className="min-w-0 break-words">{id === 'unknown' ? 'Без определённой зоны' : siteZoneLabel(id)}</span>
                <span className="shrink-0 tabular-nums">{formatCountRu(count, RECORD_FORMS)}</span>
              </button>
            ))}
          </div>
          <p role="status" className="sr-only">{effective ? `Выбрано: ${formatCountRu(counts.get(effective) ?? 0, RECORD_FORMS)}` : `Показаны все ${formatCountRu(total, RECORD_FORMS)}`}</p>
          <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-3 border-t border-usnee-border pt-2">
            <div className="grid place-items-center overflow-hidden" aria-hidden="true">
            <svg viewBox="-8 -10 80 152" className="h-28 w-full transition-transform duration-300 motion-reduce:transition-none" style={{ transform: `scale(${zoom ? 1.12 : 1}) scaleX(${view === 1 || view === 3 ? 0.55 : 1})` }}>
              <defs><linearGradient id={gradient} x1={view === 3 ? '100%' : '0%'} x2={view === 3 ? '0%' : '100%'}><stop offset="0" stopColor="var(--color-text-tertiary)"/><stop offset=".52" stopColor="var(--color-text-secondary)"/><stop offset="1" stopColor="var(--color-surface-3)"/></linearGradient></defs>
              <g fill={`url(#${gradient})`} stroke="var(--color-border-strong)" strokeWidth=".6" >
                <ellipse cx="32" cy="13" rx="10" ry="12"/>
                <path d="M24 28Q32 24 40 28L44 55Q43 73 32 74Q21 73 20 55Z"/>
                <rect x="11" y="29" width="10" height="42" rx="5" transform="rotate(12 16 50)"/>
                <rect x="43" y="29" width="10" height="42" rx="5" transform="rotate(-12 48 50)"/>
                <rect x="21" y="75" width="10" height="48" rx="5" transform="rotate(3 26 99)"/>
                <rect x="33" y="75" width="10" height="48" rx="5" transform="rotate(-3 38 99)"/>
                {view === 2 ? <path d="M32 29V71" fill="none" opacity=".4"/> : view === 0 ? <ellipse cx="32" cy="14" rx="7" ry="8" opacity=".15"/> : null}
              </g>
            </svg>
            </div>
            <div className="min-w-0">
              <p className="mb-1 text-body-sm text-usnee-text2">Условная схема, не медицинская.</p>
              <div role="group" aria-label="Вид условного персонажа" className="grid grid-cols-2 gap-1">
                {views.map((name, i) => <button key={name} type="button" className={style(view === i) + ' !px-1 text-center'} aria-pressed={view === i} onClick={() => setView(i)}>{name}</button>)}
              </div>
              <button type="button" className="mt-1 min-h-11 w-full touch-manipulation rounded-lg px-1 text-body-sm font-semibold text-usnee-text2 focus-visible:ring-2 focus-visible:ring-usnee-focus" aria-pressed={zoom} onClick={() => setZoom(value => !value)}>{zoom ? 'Обычный вид' : 'Приблизить'}</button>
            </div>
          </div>
        </>
      )}
    </Surface>
  );
}
