// Регистрация Service Worker в prompt-режиме (дорожка L2, 03.12.2026).
//
// Только здесь импортируется virtual:pwa-register — тайпинг подключён
// vite-pwa.d.ts. В dev не исполняется: SW в разработке не регистрируем.

import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { UpdateBanner } from './UpdateBanner';
import { hasUnsavedFormWork } from './formBusy';
import { getUpdateState, markUpdateAvailable, setUpdateApplier } from './updateGate';

let mounted = false;

export function setupPwaUpdates(): void {
  if (typeof document === 'undefined') return;
  if (import.meta.env.DEV) return;

  let alreadyActivated = false;
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      markUpdateAvailable();
    },
    onNeedReload() {
      // Another tab can activate the worker; it must not discard this tab's live input.
      if (hasUnsavedFormWork() || getUpdateState().snoozedUntil > Date.now()) {
        alreadyActivated = true;
        markUpdateAvailable();
        return;
      }
      window.location.reload();
    },
    onOfflineReady() {
      // Молча: offline-ready — это про статику, а не про синк. Статусы
      // «Синхронизировано/Ждёт отправки» рисует только outbox (ui-terms.md).
    }
  });

  setUpdateApplier(async () => {
    // skipWaiting у waiting worker + перезагрузка этой вкладки.
    if (alreadyActivated) window.location.reload();
    else await updateSW(true);
  });

  if (mounted) return;
  mounted = true;
  const host = document.createElement('div');
  host.id = 'usnee-update-banner-root';
  document.body.appendChild(host);
  createRoot(host).render(<UpdateBanner />);
}
