import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { lockAccount, openTelegramAccount, telegramLaunch } from './integrations/account';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setupPwaUpdates } from './pwa/setupUpdates';
import './index.css';

const root = document.getElementById('root')!;
const renderer = ReactDOM.createRoot(root);

async function start() {
  lockAccount();
  try {
    const { default: App } = await import('./App');
    renderer.render(
      <React.StrictMode>
        <ErrorBoundary><HashRouter><App /></HashRouter></ErrorBoundary>
      </React.StrictMode>
    );
  } catch {
    renderer.render(<button onClick={() => location.reload()}>Не удалось открыть приложение. Повторить</button>);
  }
}

function AccountGate() {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);
  const login = async () => {
    setBusy(true);
    try {
      await openTelegramAccount();
      await start();
    } catch {
      setError(true);
      setBusy(false);
    }
  };
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-5 p-6 text-usnee-text">
      <h1 className="display text-title-xl">USNEE</h1>
      <p>Открой дневник своего аккаунта Telegram. Для входа сервер проверит данные запуска. Синхронизация записей включается отдельно в настройках.</p>
      <button className="min-h-12 rounded-xl bg-usnee-brand p-3 font-bold text-black" disabled={busy} onClick={login}>
        {busy ? 'Проверяем вход…' : 'Войти через Telegram'}
      </button>
      {error && <p role="alert">Вход не подтверждён. Проверь интернет и открой приложение заново из Telegram.</p>}
      <p className="text-body-sm text-usnee-text2">Записи из прежней версии остались в локальном дневнике. Для переноса используй экспорт и импорт в настройках.</p>
      <button className="min-h-12 rounded-xl border border-usnee-border p-3" disabled={busy} onClick={() => void start()}>
        Открыть локальный дневник без синхронизации
      </button>
    </main>
  );
}

if (telegramLaunch()) {
  window.Telegram?.WebApp?.ready?.();
  renderer.render(<AccountGate />);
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