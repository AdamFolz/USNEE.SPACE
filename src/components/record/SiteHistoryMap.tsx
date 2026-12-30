import { useMapModel } from './mapPreference';
import { ZoneFigure } from './ZoneFigure';
import { useState } from 'react';
import type { SiteBoard } from '../../domain/injectionSites';
import type { SiteZoneId } from '../../types';

const regions: Partial<Record<SiteZoneId, string>> = {
  'upper-arms': 'M34 42L25 68 M86 42L95 68',
  elbows: 'M25 69L24 74 M95 69L96 74',
  forearms: 'M24 76L14 103 M96 76L106 103',
  hands: 'M13 105L10 115 M107 105L110 115',
  thighs: 'M46 109L45 150 M74 109L75 150',
  legs: 'M46 109L45 150L42 202 M74 109L75 150L78 202',
  glutes: 'M44 101Q60 107 76 101'
};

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
  return (
    <div className="space-y-2">
      <p className="text-body-sm text-usnee-text2">На схеме подсвечены только прошлые отметки. По ним нельзя судить о восстановлении тканей.</p>
      <div className={model ? 'space-y-3' : 'grid grid-cols-[36%_1fr] items-center gap-3'}>
        {model ? <ZoneFigure model={model} allowed={totals.map(z=>z.id)}
          selected={picked===selected?picked:null} onSelect={select}/> : (
        <svg viewBox="0 0 120 222" aria-hidden="true" className="mx-auto w-full max-w-32">
          <g fill="var(--color-surface-3)" stroke="var(--color-border-strong)" strokeLinejoin="round">
            <ellipse cx="60" cy="17" rx="13" ry="16"/>
            <path d="M53 30L52 34Q30 34 27 44L18 73L6 104L4 118Q12 123 17 111L21 103L32 78L39 59L42 80L35 107L37 153L36 204L29 213Q29 218 48 215L54 157L60 118L66 157L72 215Q91 218 91 213L84 204L83 153L85 107L78 80L81 59L88 78L99 103L103 111Q108 123 116 118L114 104L102 73L93 44Q90 34 68 34L67 30"/>
          </g>
          {totals.map(({ id, count }) => count && regions[id] ? (
            <path key={id} d={regions[id]} fill="none" stroke="var(--color-brand-accent)"
              strokeWidth="10" strokeLinecap="round" opacity={selected === id ? 1 : .45} />
          ) : null)}
        </svg>)}
        <div className="grid gap-1" role="tablist" aria-label="Зоны места" aria-orientation="vertical">
          {totals.map(({ id, label, count }) => (
            <button type="button" key={id} role="tab" aria-selected={selected === id}
              onClick={() => select(id)}
              className={`flex min-h-11 items-center justify-between gap-1 rounded-lg border px-2 text-left text-body-sm ${selected === id ? 'border-usnee-accent bg-usnee-accent/15 text-usnee-accent2' : 'border-usnee-border text-usnee-text2'}`}>
              {label}<span aria-hidden="true" className="tabular-nums">{count}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
