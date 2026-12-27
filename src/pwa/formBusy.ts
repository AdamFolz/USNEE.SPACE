// Гейт «не перезагружать, когда форма занята» (дорожка L2, 03.12.2026).
//
// Первый источник истины — draftStore: форма, подключённая к нему, пишет
// 'usnee-draft:*' на каждое изменение и снимает ключ после сохранения.
// Второй — консервативная эвристика для форм, которые к draftStore ещё не
// подключены (AddEntry/BulkAdd — чужая дорожка): если на экране ввода есть
// непустое поле, перезагрузку тоже не делаем. Худший случай — лишняя минута
// до обновления; потерянного ввода — нет.

import { hasDraftEntries } from './draftStore';

const ENTRY_ROUTE = /#\/(add|bulk)(?:\/|\?|$)/;

export function hasUnsavedFormWork(): boolean {
  if (hasDraftEntries()) return true;
  try {
    // Другие формы отмечают незаписанный ввод без сохранения его содержимого.
    if (document.querySelector('[data-usnee-unsaved="true"]')) return true;
    if (!ENTRY_ROUTE.test(window.location.hash)) return false;
    const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'textarea, input[type="text"], input[type="number"], input[type="tel"]'
    );
    for (const el of Array.from(fields)) {
      if (typeof el.value === 'string' && el.value.trim().length > 0) return true;
    }
  } catch {
    /* нет document (SSR/тест) — не блокируем */
  }
  return false;
}
