import { ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { SosButton } from './SosButton';
import { ArrowLeft, UserRound } from 'lucide-react';
import { AppBackContext, useRouteReturn } from '../hooks/useAppBack';
import { BottomNav } from './BottomNav';
import { cx } from './ui';
import { ToastProvider } from './ui/Toast';
import { registerTelegramBackHandler, requestAppBack } from '../integrations/telegram';

export interface AppShellProps {
  children: ReactNode;
}

export function AppShell({ children }: AppShellProps) {
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const returnToPrevious = useRouteReturn();
  const canGoBack = location.pathname !== '/';
  const immersive = location.pathname === '/add';
  const routeKey = location.pathname;

  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const prior = main.style.scrollBehavior;
    main.style.scrollBehavior = 'auto';
    main.scrollTop = 0;
    main.style.scrollBehavior = prior;
  }, [routeKey]);

  useEffect(() => {
    if (canGoBack) return registerTelegramBackHandler(returnToPrevious, 'route');
  }, [canGoBack, returnToPrevious]);

  return (
    <AppBackContext.Provider value={returnToPrevious}><ToastProvider>
      <div className="app-shell paper-grain relative flex min-h-0 flex-col overflow-hidden bg-usnee-bg text-usnee-text">
        <a
          href="#main-content"
          onClick={(event) => {
            // HashRouter owns the hash; a native fragment jump would change routes.
            event.preventDefault();
            mainRef.current?.focus();
          }}
          className="fixed left-4 top-4 z-[120] -translate-y-24 rounded-md bg-usnee-brand px-4 py-3 font-semibold text-white transition-transform focus:translate-y-0"
        >
          К основному содержимому
        </a>
        <header className="mx-auto flex w-full max-w-lg shrink-0 items-center gap-2 pl-[calc(1rem+var(--safe-area-left))] pr-[calc(1rem+var(--safe-area-right))] pt-1">
          {canGoBack && <button type="button" onClick={requestAppBack} className="inline-flex min-h-11 items-center gap-2 rounded-md text-body-sm font-semibold">
            <ArrowLeft aria-hidden="true" size={18} />Назад
          </button>}
          <div className="ml-auto flex items-center gap-2">
            {routeKey !== '/profile' && <Link to="/profile" aria-label="Профиль" className="grid h-11 w-11 place-items-center rounded-full bg-usnee-surface">
              <UserRound size={20} aria-hidden="true" />
            </Link>}
            <SosButton />
          </div>
        </header>
        <main
          id="main-content"
          data-press-route={routeKey}
          ref={mainRef}
          tabIndex={-1}
          className={cx(
            'app-scroll relative z-[1] min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-[calc(1rem+var(--safe-area-left))] pr-[calc(1rem+var(--safe-area-right))] pt-4 focus-visible:outline-offset-[-3px]',
            immersive
              ? 'flex flex-col pb-[calc(1rem+var(--content-safe-area-bottom))]'
              : 'pb-4'
          )}
        >
          <div key={routeKey} className={cx('mx-auto w-full max-w-lg animate-route-in', immersive && 'flex min-h-0 flex-1 flex-col')}>{children}</div>
        </main>
        {!immersive && <BottomNav />}
      </div>
    </ToastProvider></AppBackContext.Provider>
  );
}