import { getTelegramWebApp } from './telegram';

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
let identity: { id: string; launch: string } | null = null;
let started = false;

export function accountId() {
  return identity?.id;
}

export function accountKey(key: string) {
  return identity ? `tg:${identity.id}:${key}` : key;
}

export function ownsStorageKey(key: string) {
  return key.startsWith(accountKey('usnee-')) || (!identity && key.startsWith('ph_'));
}

export function telegramLaunch() {
  return getTelegramWebApp()?.initData?.trim() ?? '';
}

// Bind before importing any store. A change of Telegram account requires a new app instance.
export async function openTelegramAccount() {
  if (started || identity) throw new Error('Already initialized');
  const launch = telegramLaunch();
  if (!launch || !apiBaseUrl) throw new Error('Telegram login unavailable');
  const res = await fetch(apiBaseUrl + '/api/account', {
    headers: { 'X-Telegram-Init-Data': launch },
    cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (res.status === 401) throw new Error('Invalid Telegram session');
  if (!res.ok) throw new Error('Account server unavailable');
  const id = (await res.json())?.telegramId;
  if (typeof id !== 'string' || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))
    || telegramLaunch() !== launch || started || identity) throw new Error('Invalid Telegram account');
  identity = { id, launch };
}

export function lockAccount() {
  started = true;
}

export function accountTransport() {
  if (!identity || identity.launch !== telegramLaunch()) return null;
  return { apiBaseUrl, initData: identity.launch };
}
