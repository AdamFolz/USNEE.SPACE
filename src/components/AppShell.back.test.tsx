import { StrictMode, useEffect, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HashRouter, Link, MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { requestAppBack, registerTelegramBackHandler } from '../integrations/telegram';
import { AppShell } from './AppShell';

function RoutesProbe() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState(false);
  useEffect(() => dialog ? registerTelegramBackHandler(() => setDialog(false)) : undefined, [dialog]);
  return <><output data-testid="page">{pathname}{search}</output>
    <Link to="/profile">Открыть профиль</Link><Link to="/settings">Настроить</Link>
    <button onClick={() => navigate(1)}>Вперёд</button><Link to="/accounts">Копии</Link><button onClick={() => setDialog(true)}>Окно</button>
    {dialog && <aside role="dialog">Пример</aside>}</>;
}

function boot(at = '/') {
  return render(<StrictMode><MemoryRouter initialEntries={[at]}>
    <AppShell><RoutesProbe /></AppShell>
  </MemoryRouter></StrictMode>);
}

function back() { fireEvent.click(screen.getByRole('button', { name: 'Назад' })); }
function expectPage(path: string) { expect(screen.getByTestId('page').textContent).toBe(path); }
afterEach(() => { delete window.Telegram; });

it.each(['keyboard', 'click'] as const)('skip link focuses the main content without changing HashRouter history: %s', async mode => {
  const oldURL = window.location.href;
  window.history.replaceState(null, '', '#/profile?source=fixture');
  const page = render(<HashRouter><AppShell><RoutesProbe /></AppShell></HashRouter>);
  try {
    const user = userEvent.setup();
    const skip = screen.getByRole('link', { name: 'К основному содержимому' });
    const main = screen.getByRole('main');
    const before = window.location.href;
    const historyLength = window.history.length;
    expectPage('/profile?source=fixture');
    if (mode === 'keyboard') {
      await user.tab();
      expect(skip).toHaveFocus();
      await user.keyboard('{Enter}');
    } else await user.click(skip);
    expect(main).toHaveFocus();
    expect(window.location.href).toBe(before);
    expect(window.history.length).toBe(historyLength);
    expectPage('/profile?source=fixture');
    if (mode === 'keyboard') {
      await user.tab();
      expect(screen.getByRole('button', { name: 'Назад' })).toHaveFocus();
    }
  } finally {
    page.unmount();
    window.history.replaceState(null, '', oldURL);
  }
});

it('goes back to the exact previous screen, not an arbitrary parent or home', () => {
  boot('/history?filter=example');
  fireEvent.click(screen.getByText('Открыть профиль'));
  fireEvent.click(screen.getByText('Копии'));
  back(); expectPage('/profile');
  back(); expectPage('/history?filter=example');
  back(); expectPage('/');
  expect(screen.queryByRole('button', { name: 'Назад' })).toBeNull();
});

it('retains the internal predecessor after going forward and never visits an unknown previous page', () => {
  boot('/history?filter=example');
  fireEvent.click(screen.getByText('Открыть профиль'));
  fireEvent.click(screen.getByText('Копии'));
  back(); expectPage('/profile');
  fireEvent.click(screen.getByText('Вперёд')); expectPage('/accounts');
  back(); expectPage('/profile');
});

it.each([
  ['/accounts', '/settings'], ['/settings', '/profile'], ['/add/bulk', '/add'],
  ['/sites?route=all', '/add'], ['/sites', '/settings'], ['/progress', '/']
])('safe fallback from a direct entry: %s to %s', (direct, fallback) => {
  boot(direct); back(); expectPage(fallback);
  if (fallback !== '/') { back(); expect(screen.getByTestId('page').textContent).not.toBe(direct); }
});

it('native back closes only the overlay; the next tap returns once; no listeners remain at home', () => {
  const listeners = new Set<() => void>();
  const button = {
    show: vi.fn(), hide: vi.fn(), onClick: (fn: () => void) => { listeners.add(fn); },
    offClick: (fn: () => void) => { listeners.delete(fn); }
  };
  window.Telegram = { WebApp: { BackButton: button } };
  const page = boot();
  fireEvent.click(screen.getByText('Открыть профиль'));
  fireEvent.click(screen.getByText('Настроить'));
  expect(listeners.size).toBe(1);
  fireEvent.click(screen.getByText('Окно'));
  act(() => [...listeners].forEach(fn => fn()));
  expect(screen.queryByRole('dialog')).toBeNull(); expectPage('/settings');
  act(() => [...listeners].forEach(fn => fn())); expectPage('/profile');
  back(); expectPage('/');
  expect(listeners.size).toBe(0); expect(button.hide).toHaveBeenCalled();
  fireEvent.click(screen.getByText('Настроить')); page.unmount(); expect(listeners.size).toBe(0);
});

it('keeps the emergency dialog in the dock without a duplicate global exit control', () => {
  boot('/history');
  const sos = screen.getByRole('button', { name: /SOS/ });
  expect(screen.getByRole('navigation').contains(sos)).toBe(true);
  expect(screen.queryByRole('button', { name: /Паника/ })).toBeNull();
  fireEvent.click(sos);
  expect(screen.getByRole('dialog', { name: 'SOS' })).toBeTruthy();
  act(() => requestAppBack());
  expect(screen.queryByRole('dialog')).toBeNull();
  expectPage('/history');
  back(); expectPage('/');
});

// The return button must move with content, not cover the page while scrolling.
it('keeps the in-app back control in the normal scroll flow', () => {
  boot('/profile');
  const backButton = screen.getByRole('button', { name: 'Назад' });
  expect(backButton.parentElement).not.toHaveClass('sticky');
  expect(backButton.parentElement).not.toHaveClass('fixed');
  expect(screen.getByRole('main')).toContainElement(backButton);
});

it('starts each different route at the top instead of retaining the scroll of another screen', () => {
  boot('/history');
  const main = screen.getByRole('main');
  main.scrollTop = 300;
  fireEvent.click(screen.getByText('Открыть профиль'));
  expectPage('/profile');
  expect(main.scrollTop).toBe(0);
});
