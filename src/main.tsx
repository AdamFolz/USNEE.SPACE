import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { setupPwaUpdates } from './pwa/setupUpdates';
import './index.css';

const root = document.getElementById('root')!;
ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <ErrorBoundary>
      <HashRouter>
        <App />
      </HashRouter>
    </ErrorBoundary>
  </React.StrictMode>
);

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