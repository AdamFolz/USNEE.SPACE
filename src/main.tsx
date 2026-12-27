import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { accountId, canPersistTelegramChoice, lockAccount, preferredTelegramId, resumeTelegramAccount, telegramLaunch } from './integrations/account';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setupPwaUpdates } from './pwa/setupUpdates';
import { AccountGate } from './components/AccountGate';
import './index.css';
import { initTheme } from './components/ThemeCatalog';

initTheme();

const root = document.getElementById('root')!;
const renderer = ReactDOM.createRoot(root);

async function start(telegramSync = false, initialSyncConsent = false) {
  lockAccount();
  try {
    const { default: App } = await import('./App');
    renderer.render(
      <React.StrictMode>
        <ErrorBoundary><HashRouter><App telegramSync={telegramSync} initialSyncConsent={initialSyncConsent} /></HashRouter></ErrorBoundary>
      </React.StrictMode>
    );
  } catch {
    renderer.render(<button onClick={() => location.reload()}>Не удалось открыть приложение. Повторить</button>);
  }
}

const enterByChoice = (telegram: boolean) => start(telegram,
  telegram && accountId() === preferredTelegramId() && canPersistTelegramChoice());
function choose(initialError?: 'session' | 'network') {
  renderer.render(<AccountGate start={enterByChoice} initialError={initialError} />);
}

async function launch() {
  const preferred = preferredTelegramId();
  if (!telegramLaunch()) return preferred ? choose('session') : start();
  window.Telegram?.WebApp?.ready?.();
  if (!preferred || !canPersistTelegramChoice()) return choose();
  renderer.render(<main role="status" className="app-shell grid place-items-center text-usnee-text">Проверяем вход…</main>);
  try {
    if (await resumeTelegramAccount(preferred)) return start(true);
    choose(); // Another verified account: do not open its partition without a choice.
  } catch (reason) {
    choose(reason instanceof Error && reason.message === 'Invalid Telegram session' ? 'session' : 'network');
  }
}
void launch();

// Гасим boot-заглушку из index.html только после реального монтирования.
// Если приложение не отрисуется за 7 с, таймер в index.html покажет её снова.
const hideBootFallback = () => {
  const fallback = document.getElementById('boot-fallback');
  if (fallback && root.childElementCount > 0) {
    fallback.style.display = 'none';
    return;
  }
  requestAnimationFrame(hideBootFallback);
};
requestAnimationFrame(hideBootFallback);

// PWA: prompt-обновление (баннер вместо авторелоада). Монтируется отдельным
// root, вне App.tsx — чужая дорожка не трогается, баннер виден и под PIN.
setupPwaUpdates();
