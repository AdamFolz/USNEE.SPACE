import { useMapModel } from './mapPreference';
import { ZoneFigure } from './ZoneFigure';
import { useState } from 'react';
import type { SiteBoard } from '../../domain/injectionSites';
import type { SiteZoneId } from '../../types';

export function SiteHistoryMap({ zones, selected, onSelect }: {
  zones: SiteBoard['zones'];
  selected: SiteZoneId;
  onSelect: (id: SiteZoneId) => void;
}) {
  const model=useMapModel();
  const [picked,setPicked]=useState<SiteZoneId|null>(null);
  const select=(id:SiteZoneId)=>{setPicked(id);onSelect(id);};
  const totals = zones.map(({ zone, sites }) => ({
    ...zone, count: sites.reduce((sum, item) => sum + item.usage.uses, 0)
  }));
  const classic = model === 'solid' || model === 'outline';
  const tabs = (items: typeof totals) => (
        <div className="grid gap-1" role="tablist" aria-label="Зоны места" aria-orientation="vertical">
          {items.map(({ id, label, count }) => (
            <button type="button" key={id} role="tab" aria-selected={selected === id}
              onClick={() => select(id)}
              className={`flex min-h-11 items-center justify-between gap-1 rounded-lg border px-2 text-left text-body-sm ${selected === id ? 'border-usnee-accent bg-usnee-accent/15 text-usnee-accent2' : 'border-usnee-border text-usnee-text2'}`}>
              {label}<span aria-hidden="true" className="tabular-nums">{count}</span>
            </button>
          ))}
        </div>
  );
  if (!classic) return <div className="space-y-2">
    <p className="text-caption text-usnee-text2">Выбери область для записи. Подсветка не указывает место введения.</p>
    <ZoneFigure form model={model} allowed={totals.map(z=>z.id)}
      selected={picked===selected?picked:null} onSelect={select}/>
    {tabs(totals.filter(z=>z.id==='other'))}
    <details>
      <summary className="min-h-11 cursor-pointer py-3 text-body-sm">Области и число записей</summary>
      {tabs(totals.filter(z=>z.id!=='other'))}
    </details>
  </div>;
  return <div className="space-y-2">
    <p className="text-body-sm text-usnee-text2">На схеме подсвечены только прошлые отметки. По ним нельзя судить о восстановлении тканей.</p>
    <ZoneFigure model={model} allowed={totals.map(z=>z.id)}
      selected={picked===selected?picked:null} onSelect={select}/>
    {tabs(totals)}
  </div>;
}
