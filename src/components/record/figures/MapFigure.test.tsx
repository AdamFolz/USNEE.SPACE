import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { chooseModel, useMapModel } from '../mapPreference';
import { ZoneFigure } from '../ZoneFigure';
import { SITE_ZONES_BY_ROUTE } from '../../../domain/injectionSites';

afterEach(()=>{act(()=>{chooseModel(null)})});
it('defaults to Wave and shares one preference without firing record actions',()=>{
  const select=vi.fn();
  function Pair(){
    const model=useMapModel();
    return <>{[true,false].map(form=><ZoneFigure key={String(form)} model={model}
      form={form} allowed={['glutes','other']} selected={null} onSelect={select}/>)}</>;
  }
  const {container}=render(<Pair/>);
  expect(container.querySelectorAll('[data-model=wave]')).toHaveLength(2);
  for (const model of ['civilian','officer','solid','outline','wave'] as const) {
    act(()=>{chooseModel(model)});
    expect(container.querySelectorAll('[data-model='+model+']')).toHaveLength(2);
  }
  expect(select).not.toHaveBeenCalled();
});
it.each(['wave','civilian','officer'] as const)('%s preserves route IDs and never invents a mask for other',model=>{
  const draw=(route:'im'|'iv')=><ZoneFigure model={model} form allowed={[...SITE_ZONES_BY_ROUTE[route]]} selected={null} onSelect={vi.fn()}/>;
  const {container,rerender}=render(draw('im'));
  for(const route of ['im','iv'] as const){
    rerender(draw(route));
    const hits=Array.from(container.querySelectorAll('[data-hit]'),el=>el.getAttribute('data-hit'));
    expect(new Set(hits)).toEqual(new Set(SITE_ZONES_BY_ROUTE[route].filter(id=>id!=='other')));
    expect(hits.filter(id=>id==='glutes')).toHaveLength(route==='im'?2:0);
    expect(screen.getAllByRole('button')).toHaveLength(route==='im'?6:8);
  }
});
