import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { lockAccount, telegramLaunch } from './integrations/account';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setupPwaUpdates } from './pwa/setupUpdates';
import { AccountGate } from './components/AccountGate';
import './index.css';
import { initTheme } from './components/ThemeCatalog';

initTheme();

const root = document.getElementById('root')!;
const renderer = ReactDOM.createRoot(root);

async function start(telegramSync = false) {
  lockAccount();
  try {
    const { default: App } = await import('./App');
    renderer.render(
      <React.StrictMode>
        <ErrorBoundary><HashRouter><App telegramSync={telegramSync} /></HashRouter></ErrorBoundary>
      </React.StrictMode>
    );
  } catch {
    renderer.render(<button onClick={() => location.reload()}>Не удалось открыть приложение. Повторить</button>);
  }
}

if (telegramLaunch()) {
  window.Telegram?.WebApp?.ready?.();
  renderer.render(<AccountGate start={start} />);
} else {
  void start();
}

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
