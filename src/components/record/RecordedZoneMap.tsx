import { ZoneFigure } from './ZoneFigure';
import { useMapModel } from './mapPreference';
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
  const [show, setShow] = useState(true);
  const model = useMapModel() ?? 'solid';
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
        <span className="text-body-sm tabular-nums text-usnee-text2">{effective ? (counts.get(effective) ?? 0)+' из '+total : formatCountRu(total, RECORD_FORMS)}</span>
      </div>
      {!hasKnownZone ? (
        <>
          <p role="status" className="text-body-md text-usnee-text2">{total ? 'Зона не определена ни в одной записи.' : 'В журнале пока нет записей.'}</p>
          {effective && <button type="button" className={style(false)} onClick={() => onSelect(null)}>Сбросить фильтр</button>}
        </>
      ) : (
        <>
          <button type="button" className={style(show) + ' w-full'} aria-expanded={show} onClick={()=>setShow(!show)}>
            {show ? 'Скрыть схему' : 'Показать схему'}
          </button>
          {show && <ZoneFigure model={model}
            allowed={recorded.flatMap(([id])=>id==='unknown'?[]:[id])}
            selected={effective==='unknown'?null:effective}
            onSelect={id=>onSelect(id===effective?null:id)}/>}
          <p className="text-caption text-usnee-text2">Свечение показывает только выбранную зону.</p>
          <div role="group" aria-label="Фильтр записанных зон" className="grid grid-cols-2 gap-1.5">
            <button type="button" className={style(!effective) + ' flex items-center justify-between gap-2 text-left col-span-2'} aria-pressed={!effective} onClick={() => onSelect(null)}>
              Все записи <span className="tabular-nums">{total}</span>
            </button>
            {recorded.map(([id, count]) => (
              <button type="button" key={id} className={style(effective === id) + ' flex items-center justify-between gap-2 text-left'} aria-pressed={effective === id} onClick={() => onSelect(id===effective?null:id)}>
                <span className="min-w-0 break-words">{id === 'unknown' ? 'Без определённой зоны' : siteZoneLabel(id)}</span>
                <span className="shrink-0 tabular-nums">{count}<span className="sr-only">{formatCountRu(count, RECORD_FORMS).split(' ')[1]}</span></span>
              </button>
            ))}
          </div>
          <p role="status" className="sr-only">{effective ? `Выбрано: ${formatCountRu(counts.get(effective) ?? 0, RECORD_FORMS)}` : `Показаны все ${formatCountRu(total, RECORD_FORMS)}`}</p>
        </>
      )}
    </Surface>
  );
}
