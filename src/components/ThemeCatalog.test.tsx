import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { initTheme, ThemeCatalog } from './ThemeCatalog';

const key = 'usnee:theme';
const theme = () => document.documentElement.dataset.theme;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem(key);
  delete document.documentElement.dataset.theme;
});

it('applies the preview only after confirmation and restores it on startup', () => {
  initTheme();
  const view = render(<ThemeCatalog />);
  expect(theme()).toBe('rabbit');
  click('Аврора');
  expect(theme()).toBe('aurora');
  expect(localStorage.getItem(key)).toBeNull();
  click('Применить');
  expect(localStorage.getItem(key)).toBe('aurora');
  view.unmount();
  expect(theme()).toBe('aurora');
  delete document.documentElement.dataset.theme;
  initTheme();
  expect(theme()).toBe('aurora');
});

it('cancels the preview without overwriting the saved theme', () => {
  localStorage.setItem(key, 'classic');
  initTheme();
  render(<ThemeCatalog />);
  click('Rabbit');
  expect(theme()).toBe('rabbit');
  click('Отмена');
  expect(theme()).toBe('classic');
  expect(localStorage.getItem(key)).toBe('classic');
  expect(screen.queryByRole('button', { name: 'Применить' })).toBeNull();
});

it('reverts a pending preview on leaving settings to the last confirmed choice', () => {
  initTheme();
  const view = render(<ThemeCatalog />);
  click('Классика');
  click('Применить');
  click('Аврора');
  expect(theme()).toBe('aurora');
  view.unmount();
  expect(theme()).toBe('classic');
  expect(localStorage.getItem(key)).toBe('classic');
});

it('rejects unknown theme names at startup', () => {
  localStorage.setItem(key, 'unknown');
  initTheme();
  expect(theme()).toBe('rabbit');
});

it('keeps the selection for the session and warns when storage is denied', () => {
  const denied = () => { throw new DOMException('Denied', 'SecurityError'); };
  vi.stubGlobal('localStorage', { getItem: denied, setItem: denied });
  initTheme();
  expect(theme()).toBe('rabbit');
  const view = render(<ThemeCatalog />);
  click('Аврора');
  click('Применить');
  expect(screen.getByRole('status')).toHaveTextContent('Не удалось сохранить тему');
  view.unmount();
  expect(theme()).toBe('aurora');
  initTheme();
  expect(theme()).toBe('rabbit');
});

it('offers both Press accents as opt-in and preserves the chosen variant on reload', () => {
  localStorage.setItem(key, 'classic');
  initTheme();
  const view = render(<ThemeCatalog />);
  click('Оттиск · янтарь');
  expect(theme()).toBe('press-amber');
  expect(localStorage.getItem(key)).toBe('classic');
  click('Оттиск · серебро');
  click('Применить');
  expect(localStorage.getItem(key)).toBe('press-silver');
  view.unmount();
  initTheme();
  expect(theme()).toBe('press-silver');
});
