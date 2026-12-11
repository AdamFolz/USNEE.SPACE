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
  state = { ...state, available: true, snoozedUntil: 0 };
  emit();
}

export function snoozeUpdate(ms: number): void {
  state = { ...state, snoozedUntil: Date.now() + ms };
  emit();
}

export function clearUpdate(): void {
  state = { available: false, snoozedUntil: 0 };
  emit();
}
