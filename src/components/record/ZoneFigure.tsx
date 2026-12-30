import { MapFigure } from './figures/MapFigure';
import {useId} from 'react';
import type {SiteZoneId} from '../../types';
import {masks} from './mapMasks';
import type {Model} from './mapPreference';

export function ZoneFigure({model,allowed,selected,onSelect,form}:{
  form?:boolean; model:Model; allowed:SiteZoneId[]; selected:SiteZoneId|null; onSelect:(zone:SiteZoneId)=>void
}) {
  const uid=useId().replace(/:/g,'');
  if(model!=="solid" && model!=="outline") return <MapFigure key={model+allowed.join()} model={model} form={form} allowed={allowed} selected={selected} onSelect={onSelect}/>;
  return <div data-model={model}>
    <div className="grid grid-cols-2 text-center text-sm text-usnee-text2"><span>Спереди</span><span>Сзади</span></div>
    <svg viewBox="0 0 352 338" aria-hidden="true" className="mx-auto block w-full max-w-sm">
      <defs>
        <filter id={uid+'halo'} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3"/></filter>
        <linearGradient id={uid+'shade'}><stop stopColor="#425979"/><stop offset="1" stopColor="#182942"/></linearGradient>
      </defs>
      {(['front','rear'] as const).map((view,i)=><g key={view} data-view={view} transform={'translate('+(88+176*i)+' 0)'}>
        {[1,-1].map(side=><g key={side} transform={'scale('+side+' 1)'}>
          <g pointerEvents="none" stroke="#7991ad" strokeWidth=".85" strokeLinejoin="round">
            <path fill={model==='outline'?'#111c2c':'url(#'+uid+'shade)'} d="M0 10C12 10 17 18 16 32Q19 30 16 39L14 40Q13 46 9 49L10 56Q12 60 28 64C41 67 42 79 42 90L47 113Q54 123 55 134L63 162Q70 168 70 176L69 186Q67 192 64 193Q61 194 59 189L59 177L56 181Q52 182 54 175L56 165Q53 157 47 147Q40 134 39 120Q32 109 30 98L27 88Q27 100 23 115Q21 129 25 139Q32 156 32 178Q32 195 27 221L26 236C32 258 26 270 23 290L23 304L30 319Q31 325 17 324L10 323Q7 320 10 309L11 296Q10 279 7 261Q5 249 8 235L7 219Q2 196 2 174L0 168Z"/>
            <path fill="none" d={view==='front'?'M1 71Q14 65 28 66M10 56L3 68M26 93Q16 100 4 96M25 141Q12 146 1 167M11 224Q19 220 23 225L21 234Q16 238 13 232Z':'M9 56Q15 70 26 73Q20 93 9 99Q5 84 9 74M5 132L22 117M2 168Q14 180 32 168M8 234Q16 230 26 234'}/>
          </g>
          {allowed.map(id=>{
            const mask=masks[id];
            if (!mask || (mask.view && mask.view!==view)) return null;
            const key=uid+view+side+id;
            return <g key={id}>
              <clipPath id={key}><path d={mask.d}/></clipPath>
              <g data-aura={id} pointerEvents="none" clipPath={'url(#'+key+')'} opacity={selected===id?1:0}
                className="transition-opacity duration-200 motion-reduce:transition-none">
                <path d={mask.d} stroke="#61ffc0" strokeWidth="8" fill="#41866e" filter={'url(#'+uid+'halo)'}/>
                <path d={mask.d} stroke="#a3ffdb" strokeWidth="2" fill="none"/>
              </g>
              <path data-hit={id} d={mask.d} fill="transparent" stroke="#93abc9" strokeWidth=".65"
                pointerEvents="fill" className="cursor-pointer" onClick={()=>onSelect(id)}/>
            </g>
          })}
        </g>)}
      </g>)}
    </svg>
  </div>;
}
