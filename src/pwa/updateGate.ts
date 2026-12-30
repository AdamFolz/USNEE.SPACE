// Обновление PWA в prompt-режиме (дорожка L2, 03.12.2026).
//
// vite-plugin-pwa стоит в registerType: 'prompt': новый service worker встает в
// waiting и НЕ перехватывает страницу сам. Здесь — микростор, который дергает
// баннер UpdateBanner, и гейт «не перезагружать при живом черновике формы».

export interface UpdateState {
  /** Есть waiting worker, баннер показываем. */
  available: boolean;
  /** Пользователь отказался (или форма занята) — баннер молчит до snoozedUntil. */
  snoozedUntil: number;
}

const SNOOZE_KEY = 'usnee-pwa:update-later-until';
function readSnooze(): number {
  try {
    const until = Number(sessionStorage.getItem(SNOOZE_KEY));
    return Number.isFinite(until) && until > Date.now() ? until : 0;
  } catch { return 0; }
}
function persistSnooze(until: number) {
  try {
    if (until) sessionStorage.setItem(SNOOZE_KEY, String(until));
    else sessionStorage.removeItem(SNOOZE_KEY);
  } catch { /* The in-memory deadline still works in this document. */ }
}

let state: UpdateState = { available: false, snoozedUntil: 0 };
const listeners = new Set<() => void>();
let applier: (() => Promise<void>) | null = null;

/** Мостит «apply» в registerSW-колбэк (setupUpdates.tsx). */
export function setUpdateApplier(fn: (() => Promise<void>) | null): void {
  applier = fn;
}

/** Перезагрузить в новую версию. False — если аплайер ещё не готов. */
export async function applyUpdateNow(): Promise<boolean> {
  if (!applier) return false;
  await applier();
  return true;
}

export function getUpdateState(): UpdateState {
  return state;
}

export function subscribeUpdate(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(): void {
  for (const listener of Array.from(listeners)) listener();
}

export function markUpdateAvailable(): void {
  const current = state.snoozedUntil > Date.now() ? state.snoozedUntil : 0;
  state = { available: true, snoozedUntil: Math.max(current, readSnooze()) };
  emit();
}

export function snoozeUpdate(ms: number): void {
  const snoozedUntil = Date.now() + ms;
  persistSnooze(snoozedUntil);
  state = { ...state, snoozedUntil };
  emit();
}

export function clearUpdate(): void {
  persistSnooze(0);
  state = { available: false, snoozedUntil: 0 };
  emit();
}
