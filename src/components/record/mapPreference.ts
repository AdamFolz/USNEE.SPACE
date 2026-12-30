import {useSyncExternalStore} from 'react';
import {accountKey} from '../../integrations/account';
export const models = { wave: 'Wave', civilian: 'Civilian', officer: 'Officer', solid: 'Силуэт', outline: 'Контур' };
export type Model = keyof typeof models;
export function isModel(value: string | null): value is Model {
  return value !== null && Object.prototype.hasOwnProperty.call(models, value);
}
const key = () => accountKey('usnee-map-model-v1');
const event = 'usnee:map-model';
function read(): Model | null {
  try {
    const value = localStorage.getItem(key());
    return isModel(value) ? value : null;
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
export const useMapModel = () => useSyncExternalStore(subscribe,read,()=>null) ?? 'wave' as const;
