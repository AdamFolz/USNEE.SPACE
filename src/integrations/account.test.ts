import { afterEach, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete window.Telegram;
  localStorage.clear();
});

async function session(telegramId?: string) {
  vi.resetModules();
  vi.stubEnv('VITE_API_BASE_URL', 'https://server.test');
  window.Telegram = { WebApp: { initData: 'signed-launch-' + telegramId } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ telegramId })));
  const account = await import('./account');
  if (telegramId) await account.openTelegramAccount();
  account.lockAccount();
  const storage = await import('../utils/db');
  return { account, storage, db: await storage.getDB() };
}

it('keeps A, B and legacy data separate across login, wipe and re-entry', async () => {
  indexedDB = new IDBFactory();
  for (const id of [undefined, '11', '22']) {
    const { account, db, storage } = await session(id);
    expect(await db.count('outbox')).toBe(0);
    expect(account.accountId()).toBe(id);
    if (!id) expect(account.accountTransport()).toBeNull();
    localStorage.setItem(account.accountKey('usnee-app-store'), id ?? 'legacy');
    await db.put('outbox', { operationId: id ?? 'legacy' } as never);
    if (id === '22') await storage.resetUserData();
    storage.closeDB();
  }
  for (const id of ['11', undefined]) {
    const { account, db, storage } = await session(id);
    expect(await db.getAllKeys('outbox')).toEqual([id ?? 'legacy']);
    expect(localStorage.getItem(account.accountKey('usnee-app-store'))).toBe(id ?? 'legacy');
    storage.closeDB();
  }
});

it('stops transport on account change and never rebinds an open database', async () => {
  const { account, storage } = await session('11');
  expect(account.accountTransport()?.initData).toBe('signed-launch-11');
  window.Telegram = { WebApp: { initData: 'another-launch' } };
  expect(account.accountTransport()).toBeNull();
  await expect(account.openTelegramAccount()).rejects.toThrow();
  storage.closeDB();
});

it('rejects the generic health response from an older server', async () => {
  vi.resetModules();
  vi.stubEnv('VITE_API_BASE_URL', 'https://server.test');
  window.Telegram = { WebApp: { initData: 'unverified' } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'ok' })));
  const account = await import('./account');
  await expect(account.openTelegramAccount()).rejects.toThrow();
  expect(account.accountTransport()).toBeNull();
});
