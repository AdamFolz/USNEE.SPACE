import {useSyncExternalStore} from 'react';
import {accountKey} from '../../integrations/account';
export type Model = 'solid'|'outline';
const key = () => accountKey('usnee-map-model-v1');
const event = 'usnee:map-model';
function read(): Model | null {
  try {
    const value = localStorage.getItem(key());
    return value === 'solid' || value === 'outline' ? value : null;
  } catch { return null; }
}
export function chooseModel(value: Model | null) {
  try {
    if (value) localStorage.setItem(key(),value);
    else localStorage.removeItem(key());
    window.dispatchEvent(new Event(event));
    return true;
  } catch { return false; }
}
function subscribe(fn:()=>void) {
  window.addEventListener(event,fn);
  window.addEventListener('storage',fn);
  return () => { window.removeEventListener(event,fn); window.removeEventListener('storage',fn); };
}
export const useMapModel = () => useSyncExternalStore(subscribe,read,()=>null);
