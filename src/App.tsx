import { useState, useEffect } from 'react';
import { Navigate, Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import { UserSettings } from './types';
import { useAppStore } from './stores/appStore';
import { initDB } from './utils/db';
import { hashPin } from './utils/crypto';
import { Layout } from './components/Layout';
import { PinLock } from './components/PinLock';
import { Onboarding } from './components/Onboarding';
import { lazy, Suspense } from 'react';
import Home from './pages/Home';
const AddEntry = lazy(() => import('./pages/AddEntry'));
const Progress = lazy(() => import('./pages/Progress').then((module) => ({ default: module.Progress })));
import BulkAdd from './pages/BulkAdd';
import Accounts from './pages/Accounts';
import { History } from './pages/History';
import { Stats } from './pages/Stats';
import { Calendar } from './pages/Calendar';
import { Safety } from './pages/Safety';
import { Settings } from './pages/Settings';
import { Profile } from './pages/Profile';
import { Partials } from './pages/Partials';
import InjectionMap from './pages/InjectionMap';
import Learn from './pages/Learn';
import { initTelegramMiniApp, getTelegramStartParam, startParamToPath, subscribeTelegramViewport } from './integrations/telegram';
import { subscribeAnalyticsConsent, trackEvent } from './integrations/analytics';
import { useAccountRestore } from './hooks/useAccountRestore';
import { useOutboxSync } from './hooks/useOutboxSync';
import { getSyncTransportConfig } from './services/outboxSync';
import { prepareFirstSync } from './services/firstSync';

async function prepareAccountSync(signal: AbortSignal) {
  const { settings } = useAppStore.getState();
  if (signal.aborted || settings.syncConsent !== true) return false;
  if (!settings.syncReconciled) {
    const config = getSyncTransportConfig();
    if (!config) return false;
    await prepareFirstSync(config, signal);
    const state = useAppStore.getState();
    if (signal.aborted || state.settings.syncConsent !== true) return false;
    state.updateSettings({ syncReconciled: true });
  }
  return true;
}

function RoutePending({ label }: { label: string }) {
  return (
    <div className="press-route-pending" role="status" aria-label={label}>
      <span className="hidden" aria-hidden="true">{label}…</span>
    </div>
  );
}

function App({ telegramSync = false, initialSyncConsent = false }: { telegramSync?: boolean; initialSyncConsent?: boolean }) {
  const [dbReady, setDbReady] = useState(false);
  const [dbError, setDbError] = useState<string | null>(null);
  const unlocked = useAppStore((s) => s.unlocked);
  const setUnlocked = useAppStore((s) => s.setUnlocked);
  const settings = useAppStore((s) => s.settings);
  const showOnboarding = useAppStore((s) => s.showOnboarding);
  const dismissOnboarding = useAppStore((s) => s.dismissOnboarding);
  const syncEnabled = telegramSync && dbReady && settings.onboardingCompleted === true && !showOnboarding
    && settings.syncConsent === true && (!settings.pinHash || unlocked);
  useOutboxSync(syncEnabled, prepareAccountSync);
  useAccountRestore(syncEnabled && settings.syncReconciled === true);

  useEffect(() => {
    const state = useAppStore.getState();
    if (initialSyncConsent && state.settings.syncConsent === undefined) {
      state.updateSettings({ syncConsent: true });
    }
  }, [initialSyncConsent]);

  useEffect(() => subscribeAnalyticsConsent(), []);

  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const path = startParamToPath(getTelegramStartParam());
    if (path !== '/' && location.pathname === '/') navigate(path, { replace: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (dbReady && !showOnboarding && (!settings.pinHash || unlocked)) {
      trackEvent('screen_view', { name: location.pathname });
    }
  }, [location.pathname, dbReady, showOnboarding, settings.pinHash, unlocked]);

  useEffect(() => {
      const unsubscribeViewport = subscribeTelegramViewport();
      initDB().then(async () => {
        setDbReady(true);
        const st = useAppStore.getState();
        const legacyPin = (st.settings as { pin?: string }).pin;
        // Migrate legacy plaintext PIN -> PBKDF2 hash so it is never stored in cleartext.
        if (legacyPin && !st.settings.pinHash && /^\d{4}$/.test(legacyPin)) {
          try {
            const hashed = await hashPin(legacyPin);
            useAppStore.setState((s) => {
              const { pin: _legacy, ...rest } = s.settings as UserSettings & { pin?: string };
              return { settings: { ...rest, pinHash: hashed } };
            });
          } catch {
            // crypto.subtle unavailable (insecure context); leave as-is so user can re-set.
          }
        }
        if (!st.settings.onboardingCompleted) {
          useAppStore.setState({ showOnboarding: true });
        }
        const isTelegram = initTelegramMiniApp();
        trackEvent('app_open', { source: isTelegram ? 'telegram' : 'pwa' });
      }).catch((error: unknown) => {
        // IndexedDB недоступна (приватный режим, квота, повреждённая база) — показываем текст, а не вечный спиннер.
        console.error('USNEE init failed', error);
        setDbError(error instanceof Error ? error.message : 'не удалось открыть локальную базу');
      });

    return unsubscribeViewport;
  }, []);

  if (!dbReady && dbError) {
    return (
      <div className="flex h-full items-center justify-center bg-usnee-bg px-5">
        <div className="w-full max-w-md rounded-card border border-usnee-border bg-usnee-surface p-6 text-center">
          <h1 className="text-title-md">База на этом устройстве не открылась</h1>
          <p className="mt-2 text-body-sm text-usnee-text2">
            Так бывает в приватном режиме браузера или когда мало места. Данные не потеряны — приложение их не удаляет.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-5 min-h-12 w-full rounded-lg bg-usnee-brand px-4 text-body-sm font-bold text-white transition-transform active:scale-[.99]"
          >
            Попробовать снова
          </button>
          <p className="mt-3 break-words text-[11px] text-usnee-text3">Технически: {dbError}</p>
        </div>
      </div>
    );
  }

  if (!dbReady) {
    return (
      <div className="press-launch flex h-full items-center justify-center bg-usnee-bg" role="status" aria-label="Загрузка">
        <div className="press-launch-mark hidden" aria-hidden="true">
          <svg width="130" height="56" viewBox="0 0 130 56" fill="none" stroke="currentColor" focusable="false">
            <path d="M2 28Q65 -24 128 28Q65 80 2 28Z" />
            <circle cx="65" cy="28" r="23" strokeDasharray="1 3" />
            <path d="M59 21v9a6 6 0 0 0 12 0v-9" strokeWidth="3" />
          </svg>
          <b>USNEE</b>
          <span>Загрузка…</span>
        </div>
        <div aria-hidden="true" className="press-launch-spinner h-8 w-8 animate-spin rounded-full border-2 border-usnee-accent border-t-transparent" />
      </div>
    );
  }

  if (showOnboarding) {
    return <Onboarding onDone={dismissOnboarding} />;
  }

  if (settings.pinHash && !unlocked) {
    return (
      <PinLock
        pinHash={settings.pinHash}
        onUnlock={() => setUnlocked(true)}
      />
    );
  }

  return (
    <Layout>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/add/bulk" element={<BulkAdd />} />
        <Route path="/add" element={<Suspense fallback={<RoutePending label="Загрузка записи" />}><AddEntry /></Suspense>} />
        <Route path="/history" element={<History />} />
        <Route path="/stats" element={<Stats />} />
        <Route path="/progress" element={<Suspense fallback={<RoutePending label="Загрузка выписки" />}><Progress /></Suspense>} />
        <Route path="/learn" element={<Learn />} />
        <Route path="/calendar" element={<Calendar />} />
        <Route path="/safety" element={<Safety />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/partials" element={<Partials />} />
        <Route path="/sites" element={<InjectionMap />} />
        <Route path="/accounts" element={<Accounts />} />
        <Route path="*" element={<Navigate to={startParamToPath(getTelegramStartParam())} replace />} />
      </Routes>
    </Layout>
  );
}

export default App;
