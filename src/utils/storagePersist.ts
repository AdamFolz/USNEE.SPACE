/**
 * Управление персистентностью хранилища (navigator.storage.persist)
 * и человекочитаемые ошибки записи (QuotaExceededError и родня).
 */
import { trackEvent } from '../integrations/analytics';

export type StoragePersistOutcome =
  | { kind: 'granted' }
  | { kind: 'denied' }
  | { kind: 'unsupported' };

/** Определяем iOS/Safari: там persist() чаще всего молча отклоняют — сразу предлагаем экспорт. */
export function isLikelyIOS(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const iPadOS13Plus = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  return /iPad|iPhone|iPod/.test(ua) || iPadOS13Plus;
}

/**
 * Просим постоянное хранилище. Вызывать один раз — при завершении онбординга,
 * когда пользователь реально решил остаться и данные скоро появятся.
 */
export async function requestStoragePersistence(): Promise<StoragePersistOutcome> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return { kind: 'unsupported' };
  }
  try {
    const granted = await navigator.storage.persist();
    trackEvent(granted ? 'storage_persist_granted' : 'storage_persist_denied');
    return { kind: granted ? 'granted' : 'denied' };
  } catch {
    return { kind: 'denied' };
  }
}

/** Человекочитаемый текст для ошибки записи в IndexedDB. */
export function describeWriteError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') {
    return 'Хранилище браузера переполнено. Освободи место: удали старые копии аккаунтов в разделе «Аккаунты» или очисти данные других сайтов.';
  }
  if (name === 'InvalidStateError') {
    return 'База закрылась в процессе записи. Закрой другие вкладки приложения и попробуй ещё раз.';
  }
  return 'Не удалось сохранить: браузер не дал доступ к базе. Данные не записаны — попробуй закрыть другие вкладки приложения.';
}
