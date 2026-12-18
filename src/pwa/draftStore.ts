import { accountKey } from '../integrations/account';
// Черновики форм — sessionStorage (дорожка L2, 03.12.2026).
//
// Обновление PWA откладывается, пока у формы есть несохранённый черновик; чтобы
// отложенная перезагрузка всё же не съела ввод (Telegram WebView убивает страницу
// когда вздумается), формы пишут черновик сюда. sessionStorage переживает reload
// в той же вкладке/WebView-сессии — этого достаточно для отложенного обновления.
//
// Ключ: DRAFT_PREFIX + id формы. hasUnsavedDraft() в updateGate читает префикс —
// сам факт наличия непустого ключа = «форму сейчас лучше не перезагружать».

const DRAFT_PREFIX = 'usnee-draft:';
// Черновику старше суток доверять нельзя: пользователь вернулся в другой день.
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

interface DraftEnvelope {
  ts: number;
  data: unknown;
}

function storage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null; // приватный режим — черновиков просто не будет
  }
}

export function saveFormDraft(id: string, data: unknown): void {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(accountKey(DRAFT_PREFIX) + id, JSON.stringify({ ts: Date.now(), data } satisfies DraftEnvelope));
  } catch {
    /* квота — не критично, обновимся без черновика */
  }
}

export function loadFormDraft<T>(id: string): T | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(accountKey(DRAFT_PREFIX) + id);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DraftEnvelope;
    if (!parsed || typeof parsed.ts !== 'number' || Date.now() - parsed.ts > DRAFT_TTL_MS) {
      store.removeItem(accountKey(DRAFT_PREFIX) + id);
      return null;
    }
    return parsed.data as T;
  } catch {
    store.removeItem(accountKey(DRAFT_PREFIX) + id);
    return null;
  }
}

export function clearFormDraft(id: string): void {
  storage()?.removeItem(accountKey(DRAFT_PREFIX) + id);
}

/** Есть ли хоть один живой черновик — по нему гейтится перезагрузка. */
export function hasDraftEntries(): boolean {
  const store = storage();
  if (!store) return false;
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (!key || !key.startsWith(accountKey(DRAFT_PREFIX)) || !store.getItem(key)) continue;
    try {
      const parsed = JSON.parse(store.getItem(key) as string) as DraftEnvelope;
      if (parsed && typeof parsed.ts === 'number' && Date.now() - parsed.ts <= DRAFT_TTL_MS) return true;
    } catch {
      /* мусор — не черновик */
    }
  }
  return false;
}
