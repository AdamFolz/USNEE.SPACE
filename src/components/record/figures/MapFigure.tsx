import { useId, useRef, useState } from 'react';
import type { SiteZoneId } from '../../../types';
import { wave, civilian, officer } from './geometry';
import Wave from './Wave.webp';
import Civilian from './Civilian.webp';
import Officer from './Officer.webp';
import './MapFigure.css';

const figures = { wave: [Wave, wave], civilian: [Civilian, civilian], officer: [Officer, officer] } as const;
const labels: Partial<Record<SiteZoneId,string>> = {
  'upper-arms':'Плечо', thighs:'Бедро', glutes:'Ягодица', forearms:'Предплечье',
  elbows:'Локтевой сгиб', hands:'Кисть', legs:'Нога'
};
type Focus = { id:SiteZoneId; right:boolean; key:string; x:number; y:number };
export function MapFigure({ model, allowed, selected, onSelect, form=false }: {
  model:keyof typeof figures; allowed:SiteZoneId[]; selected:SiteZoneId|null;
  onSelect:(zone:SiteZoneId)=>void; form?:boolean
}) {
  const prefix='map'+useId().replace(/[^a-zA-Z0-9]/g,'');
  const [image,geometry]=figures[model];
  const [focus,setFocus]=useState<Focus|null>(null);
  const [failed,setFailed]=useState(false);
  const start=useRef<{x:number;y:number;pointer:number}|null>(null);
  const zones=allowed.filter(id=>geometry[id]).sort((a,b)=>geometry[a]![0][1]-geometry[b]![0][1]);
  const active=form && focus?.id===selected && selected && zones.includes(selected) ? focus : null;
  const paths=zones.flatMap(id=>geometry[id]!.flatMap(([axis,y,d,rear],index)=>
    [false,true].map(right=>({
      id, axis,y,d,rear,right,key:prefix+id+index+Number(right), sign:right===rear?1:-1
    }))));
  if (!zones.length) return null;
  if (failed) return <p role="status">Схема недоступна. Выбери область в списке.</p>;
  function pick(p:typeof paths[number], target:SVGPathElement) {
    if(form) {
      const box=target.getBBox();
      setFocus({id:p.id,right:p.right,key:p.key,x:p.axis+p.sign*(box.x+box.width/2),y:p.y+box.y+box.height/2});
    }
    onSelect(p.id);
  }
  const scale=active?2.45:form?.66:1;
  return <div data-model={model} className="usnee-figure">
    <svg aria-hidden="true" viewBox="0 0 540 720" onPointerCancel={()=>{start.current=null}}>
      <defs><filter id={prefix+'blur'} x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="3"/></filter></defs>
      <g className="camera" style={{transform:`translate(270px,360px) scale(${scale}) translate(-${active?.x??270}px,-${active?.y??340}px)`}}>
        <image width="540" height="720" href={image} onError={()=>setFailed(true)}/>
        {paths.map(p=>{
          const lit=form?active?.key===p.key:selected===p.id;
          const lines=form && ['elbows','forearms','hands','legs'].includes(p.id);
          return <g key={p.key} transform={`translate(${p.axis} ${p.y}) scale(${p.sign} 1)`}>
            <clipPath id={p.key}><path d={p.d}/></clipPath>
            <g className="glow" data-aura={p.id} clipPath={'url(#'+p.key+')'} opacity={lit?1:0}>
              <path d={p.d} stroke="currentColor" strokeWidth="9" fill="currentColor" fillOpacity={lines?.1:.27} filter={'url(#'+prefix+'blur)'}/>
              {lines && lit && <path className="flow" d="M0 0Q95 24 72 87 M5 1Q100 30 77 88 M22 0Q40 75 24 175 M30 0Q48 75 32 175 M50 0Q78 35 73 70 M60 0Q80 35 79 70" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="22 5 7 3"/>}
            </g>
            <path id={p.key+'hit'} data-hit={p.id} d={p.d} fill="transparent" className="cursor-pointer"
              onPointerDown={e=>{start.current={x:e.clientX,y:e.clientY,pointer:e.pointerId}}}
              onPointerUp={e=>{
                const down=start.current;
                start.current=null;
                if(down?.pointer===e.pointerId && Math.hypot(e.clientX-down.x,e.clientY-down.y)<9 &&
                  document.elementFromPoint(e.clientX,e.clientY)===e.currentTarget) pick(p,e.currentTarget);
              }}/>
          </g>;
        })}
      </g>
    </svg>
    {form && [false,true].map(right=><div key={String(right)} className="rail" style={right?{right:0}:{left:0}}>
      <span>{right?'ПРАВАЯ':'ЛЕВАЯ'}</span>
      {zones.map(id=>{
        const rear=id==='glutes'||(model==='wave'&&right&&id==='upper-arms');
        const p=paths.find(item=>item.right===right&&item.id===id&&item.rear===rear)!;
        return <button key={id} type="button" aria-label={labels[id]+(right?' справа':' слева')}
          aria-pressed={active?.id===id&&active.right===right}
          onClick={()=>{
            const target=document.getElementById(p.key+'hit');
            if(active?.id===id&&active.right===right) setFocus(null);
            else if(target instanceof SVGPathElement) pick(p,target);
          }}>{id==='forearms'?<>Предпле&shy;чье</>:labels[id]}</button>;
      })}
    </div>)}
  </div>;
}
