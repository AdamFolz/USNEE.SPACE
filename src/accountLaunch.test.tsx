import ReactDOM, { type Root } from 'react-dom/client';
import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('./components/Onboarding', () => ({ Onboarding: () => <div>test: diary</div> }));
vi.mock('./components/ThemeCatalog', () => ({ initTheme: vi.fn() }));
vi.mock('./index.css', () => ({}));
vi.mock('./pwa/setupUpdates', () => ({ setupPwaUpdates: vi.fn() }));

let mounted: Root | undefined;
async function unmount() {
  if (mounted) await act(async () => { mounted!.unmount(); mounted = undefined; });
}
beforeEach(() => {
  const create = ReactDOM.createRoot;
  vi.spyOn(ReactDOM, 'createRoot').mockImplementation((...args) => (mounted = create(...args)));
  indexedDB = new IDBFactory();
  localStorage.clear();
  vi.stubEnv('VITE_API_BASE_URL', 'https://server.test');
  vi.stubGlobal('requestAnimationFrame', vi.fn());
});
afterEach(async () => {
  await unmount();
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  delete window.Telegram;
});

async function launch(initData: string, id = '11', status = 200, pending?: Promise<Response>) {
  await unmount();
  vi.resetModules();
  document.body.innerHTML = '<div id="root"></div><div id="boot-fallback"></div>';
  window.Telegram = { WebApp: { initData } };
  const fetcher = vi.fn(async () => pending ?? Response.json({ telegramId: id }, { status }));
  vi.stubGlobal('fetch', fetcher);
  await act(async () => { await import('./main'); });
  return fetcher;
}

async function choose() {
  await userEvent.click(screen.getByRole('button', { name: /Войти через Telegram/ }));
  await screen.findByText('test: diary', {}, { timeout: 4000 });
}
const settingsKey = 'tg:11:usnee-app-store';

it('waits for the fresh account reply before opening any database, showing a diary, or transferring journal data', async () => {
  await launch('first-launch'); await choose();
  const dbOpen = vi.spyOn(indexedDB, 'open');
  let release!: (r: Response) => void;
  const pending = new Promise<Response>(resolve => { release = resolve; });
  const api = await launch('fresh-cold-launch', '11', 200, pending);
  expect(screen.getByRole('status')).toBeInTheDocument();
  expect(screen.queryByText('test: diary')).toBeNull();
  expect(dbOpen).not.toHaveBeenCalled();
  const account = await import('./integrations/account');
  expect(account.accountId()).toBeUndefined();
  expect(account.accountTransport()).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith('https://server.test/api/account', expect.objectContaining({
    headers: { 'X-Telegram-Init-Data': 'fresh-cold-launch' },
  }));
  await act(async () => { release(Response.json({ telegramId: '11' })); });
  await screen.findByText('test: diary');
  expect(new Set(dbOpen.mock.calls.map(args => args[0]))).toEqual(new Set(['tg:11:usnee-db']));
  const db = await (await import('./utils/db')).getDB();
  expect(await db.count('entries')).toBe(0);
  expect(await db.count('outbox')).toBe(0);
  expect(api).toHaveBeenCalledTimes(1);
});

it('asks once if the marker is gone despite a retained account store, then resumes on the following cold start', async () => {
  await launch('legacy-launch'); await choose();
  const before = localStorage.getItem(settingsKey);
  expect(before).not.toBeNull();
  localStorage.removeItem('usnee-telegram-preference-v1');
  const afterLoss = await launch('marker-missing');
  expect(afterLoss).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: /Войти через Telegram/ })).toBeInTheDocument();
  expect(localStorage.getItem(settingsKey)).toBe(before);
  await choose();
  const cold = await launch('next-cold-launch');
  await screen.findByText('test: diary');
  expect(cold).toHaveBeenCalledTimes(1);
  expect((await import('./integrations/account')).accountId()).toBe('11');
});

it('requires explicit legacy entry, then freshly verifies the remembered account without restoring revoked sync consent', async () => {
  const first = await launch('first-signed-launch');
  expect(first).not.toHaveBeenCalled();
  await choose();
  const { useAppStore } = await import('./stores/appStore');
  expect(useAppStore.getState().settings.syncConsent).toBe(true);
  await act(async () => { useAppStore.getState().updateSettings({ syncConsent: false }); });
  const second = await launch('different-fresh-launch');
  expect(await screen.findByText('test: diary')).toBeInTheDocument();
  expect(second).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledWith('https://server.test/api/account', expect.objectContaining({
    headers: { 'X-Telegram-Init-Data': 'different-fresh-launch' },
  }));
  expect(JSON.parse(localStorage.getItem(settingsKey)!).state.settings.syncConsent).toBe(false);
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)!;
    expect(key + localStorage.getItem(key)).not.toMatch(/first-signed-launch|different-fresh-launch/);
  }
  localStorage.removeItem(settingsKey); // a remembered choice is not consent
  await launch('third-signed-launch');
  await screen.findByText('test: diary', {}, { timeout: 4000 });
  expect((await import('./stores/appStore')).useAppStore.getState().settings.syncConsent).toBeUndefined();
});

it('does not open B or bind its partition until chosen, even when a server-verified launch for A was remembered', async () => {
  await launch('launch-a'); await choose();
  const b = await launch('launch-b', '22');
  expect(b).toHaveBeenCalledTimes(1);
  const account = await import('./integrations/account');
  expect(account.accountId()).toBeUndefined();
  expect(account.accountTransport()).toBeNull();
  expect(screen.queryByText('test: diary')).not.toBeInTheDocument();
  await choose();
  expect(account.accountId()).toBe('22');
  expect(b).toHaveBeenCalledTimes(2);
});

it.each([401, 503])('failed fresh authorization (%i) never opens a diary without a choice', async status => {
  await launch('launch-a'); await choose();
  await launch('next-launch', '11', status);
  expect(await screen.findByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText('test: diary')).not.toBeInTheDocument();
  expect((await import('./integrations/account')).accountTransport()).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: /Открыть локально/ }));
  expect(await screen.findByText('test: diary')).toBeInTheDocument();
  expect((await import('./integrations/account')).accountId()).toBeUndefined();
});

it('requires a choice when storage is disabled and never treats it as first-time sync consent', async () => {
  await launch('launch-a'); await choose();
  const saved = JSON.stringify({ state: { settings: { syncConsent: false } }, version: 0 });
  localStorage.setItem(settingsKey, saved);
  const blocked = () => { throw new DOMException('storage denied', 'SecurityError'); };
  vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });
  const call = await launch('no-storage');
  expect(call).not.toHaveBeenCalled();
  await choose();
  expect((await import('./stores/appStore')).useAppStore.getState().settings.syncConsent).not.toBe(true);
});

it('keeps plain web local but never silently falls back when a remembered Telegram launch is missing', async () => {
  await launch('');
  expect(await screen.findByText('test: diary')).toBeInTheDocument();
  await launch('launch-a'); await choose();
  const call = await launch('');
  expect(call).not.toHaveBeenCalled();
  expect(screen.queryByText('test: diary')).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: /Открыть локально/ }));
  expect(await screen.findByText('test: diary')).toBeInTheDocument();
});
it('a readable stale marker cannot open a diary automatically when storage became read-only', async () => {
  await launch('launch-a'); await choose();
  localStorage.removeItem(settingsKey);
  const storage = localStorage;
  vi.stubGlobal('localStorage', {
    getItem: storage.getItem.bind(storage), removeItem: storage.removeItem.bind(storage),
    setItem: () => { throw new DOMException('storage full', 'QuotaExceededError'); },
  });
  const call = await launch('read-only');
  expect(call).not.toHaveBeenCalled();
  expect((await import('./integrations/account')).accountId()).toBeUndefined();
  await choose();
  expect((await import('./stores/appStore')).useAppStore.getState().settings.syncConsent).toBeUndefined();
});
