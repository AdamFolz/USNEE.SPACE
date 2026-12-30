// Баннер «Доступна новая версия» (дорожка L2, 03.12.2026).
//
// Заменяет авто-перезагрузку (skipWaiting + controllerchange reload), которая
// теряла незаполненную форму. Монтируется из setupPwaUpdates() отдельным root —
// вне App.tsx, чтобы баннер жил и на PIN-шторке, и на онбординге (App.tsx —
// чужая дорожка карты, править её нельзя).

import { useEffect, useState } from 'react';
import { applyUpdateNow, getUpdateState, snoozeUpdate, subscribeUpdate } from './updateGate';
import { hasUnsavedFormWork } from './formBusy';

const LATER_SNOOZE_MS = 30 * 60 * 1000; // «Позже» — напомнить через полчаса
const DRAFT_POLL_MS = 15 * 1000; // проверка, что форма освободилась

export function UpdateBanner() {
  const [available, setAvailable] = useState(() => getUpdateState().available);
  const [hiddenUntil, setHiddenUntil] = useState(() => getUpdateState().snoozedUntil);
  const [blockedByDraft, setBlockedByDraft] = useState(false);

  useEffect(() => {
    const refresh = () => {
      const s = getUpdateState();
      setAvailable(s.available);
      setHiddenUntil(s.snoozedUntil);
    };
    const unsubscribe = subscribeUpdate(refresh);
    refresh();
    return unsubscribe;
  }, []);

  // «Позже» протухло — баннер снова виден.
  useEffect(() => {
    if (!available || hiddenUntil <= Date.now()) return;
    const timer = setTimeout(() => setHiddenUntil(0), hiddenUntil - Date.now() + 100);
    return () => clearTimeout(timer);
  }, [available, hiddenUntil]);

  // После «нельзя, есть черновик» — следим, когда форма освободится.
  useEffect(() => {
    if (!blockedByDraft) return;
    const timer = setInterval(() => {
      if (!hasUnsavedFormWork()) setBlockedByDraft(false);
    }, DRAFT_POLL_MS);
    return () => clearInterval(timer);
  }, [blockedByDraft]);

  if (!available || hiddenUntil > Date.now()) return null;

  const onUpdate = () => {
    // Живой черновик формы — перезагрузку не делаем, предлагаем позже.
    if (hasUnsavedFormWork()) {
      setBlockedByDraft(true);
      return;
    }
    void applyUpdateNow();
  };

  return (
    <div
      role="status"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[9000] flex justify-center p-3"
    >
      <div className="pointer-events-auto w-full max-w-md rounded-card border border-usnee-border bg-usnee-surface p-4 shadow-hero">
        <p className="text-body-md font-semibold text-usnee-text">Доступна новая версия</p>
        {blockedByDraft && (
          <p className="mt-1 text-body-sm text-usnee-text2">
            У тебя незавершённая запись. Можешь вернуться к ней и обновиться позже.
          </p>
        )}
        <div className="mt-3 flex gap-2">
          {!blockedByDraft && (
            <button
              type="button"
              onClick={onUpdate}
              className="big-tap flex-1 rounded-lg bg-usnee-brand px-4 text-body-sm font-bold text-white transition-transform active:scale-[.99]"
            >
              Обновить
            </button>
          )}
          <button
            type="button"
            onClick={() => { setBlockedByDraft(false); snoozeUpdate(LATER_SNOOZE_MS); }}
            className="big-tap rounded-lg border border-usnee-border px-4 text-body-sm text-usnee-text2"
          >
            Позже
          </button>
        </div>
      </div>
    </div>
  );
}
