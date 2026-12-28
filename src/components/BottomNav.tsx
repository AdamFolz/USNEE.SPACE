import { History, NotebookText, Plus, ScrollText, UserRound } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { cx } from './ui';
import { SosButton } from './SosButton';
import { hapticSelection } from '../integrations/telegram';

const navItems = [
  { path: '/', icon: NotebookText, label: 'Дневник', end: true },
  { path: '/history', icon: History, label: 'Журнал' },
  { path: '/add', icon: Plus, label: 'Запись', primary: true },
  { path: '/progress', icon: ScrollText, label: 'Выписка' },
  { path: '/profile', icon: UserRound, label: 'Профиль' }
] as const;

export function BottomNav() {
  return (
    <nav
      aria-label="Основная навигация"
      className="relative z-40 shrink-0 bg-usnee-bg pl-[calc(.5rem+var(--safe-area-left))] pr-[calc(.5rem+var(--safe-area-right))] pt-2 pb-[calc(.5rem+max(var(--safe-area-bottom),var(--content-safe-area-bottom)))]"
    >
      <div className="diary-tabs relative mx-auto grid min-h-[4rem] max-w-lg grid-cols-6 rounded-[1rem] border border-usnee-border bg-usnee-surface px-1 shadow-card">
        <span className="paper-grain pointer-events-none absolute inset-0 overflow-hidden rounded-[1rem]" aria-hidden="true" />
        {navItems.map((item) => {
          const Icon = item.icon;
          const isPrimary = 'primary' in item;
          return (
            <NavLink
              key={item.path}
              to={item.path}
              end={'end' in item ? item.end : undefined}
              aria-label={item.label}
              onClick={hapticSelection}
              className={({ isActive }) =>
                cx(
                  'group relative z-[1] flex min-h-12 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 transition-[color,background-color] duration-normal ease-ui focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-usnee-focus',
                  // L4: brand (#c44d4a) на brand/12-заливке даёт ~3.7:1; accent2 — 5.2-5.5:1 при том же красном тоне
                  isActive && !isPrimary && 'bg-usnee-brand/12 text-usnee-accent2',
                  isPrimary && 'text-usnee-text'
                )
              }
            >
              {isPrimary ? (
                <span className="absolute -top-4 grid h-14 w-14 place-items-center rounded-[0.875rem] border border-usnee-borderStrong bg-usnee-brand text-white shadow-hero transition-transform duration-normal ease-ui group-active:scale-95 motion-reduce:transform-none">
                  <Icon className="h-6 w-6" strokeWidth={2.2} aria-hidden="true" />
                </span>
              ) : (
                <Icon className="h-5 w-5" strokeWidth={1.9} aria-hidden="true" />
              )}
              <span
                className={cx(
                  'truncate text-[10px] font-semibold leading-none tracking-[.04em]',
                  isPrimary && 'absolute bottom-1.5'
                )}
              >
                {item.label}
              </span>
            </NavLink>
          );
        })}
        <SosButton />
      </div>
    </nav>
  );
}
