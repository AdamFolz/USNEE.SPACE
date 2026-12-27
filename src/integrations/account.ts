import { getTelegramWebApp } from './telegram';

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL ?? '').trim().replace(/\/+$/, '');
let identity: { id: string; launch: string } | null = null;
let started = false;
const preferenceKey = 'usnee-telegram-preference-v1';

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
}

// Routing hint only. The server still verifies this launch before any account store is opened.
export function preferredTelegramId(): string | null {
  try {
    const id = localStorage.getItem(preferenceKey);
    return validId(id) ? id : null;
  } catch { return null; }
}

// A full/readonly WebView may still return an old marker. Never overwrite it to probe storage.
export function canPersistTelegramChoice() {
  const probe = 'usnee:telegram-storage-probe';
  try {
    localStorage.setItem(probe, '1');
    const writable = localStorage.getItem(probe) === '1';
    localStorage.removeItem(probe);
    return writable;
  } catch { return false; }
}

export function accountId() {
  return identity?.id;
}

export function accountKey(key: string) {
  return identity ? `tg:${identity.id}:${key}` : key;
}

export function ownsStorageKey(key: string) {
  if (key === preferenceKey) return !!identity && preferredTelegramId() === identity.id;
  return key.startsWith(accountKey('usnee-')) || (!identity && key.startsWith('ph_'));
}

export function telegramLaunch() {
  return getTelegramWebApp()?.initData?.trim() ?? '';
}

// Bind before importing any store. A change of Telegram account requires a new app instance.
async function bindTelegramAccount(expectedId?: string) {
  if (started || identity) throw new Error('Already initialized');
  const launch = telegramLaunch();
  if (!launch) throw new Error('Invalid Telegram session');
  if (!apiBaseUrl) throw new Error('Telegram login unavailable');
  const res = await fetch(apiBaseUrl + '/api/account', {
    headers: { 'X-Telegram-Init-Data': launch },
    cache: 'no-store', credentials: 'omit', redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (res.status === 401) throw new Error('Invalid Telegram session');
  if (!res.ok) throw new Error('Account server unavailable');
  const id = (await res.json())?.telegramId;
  if (!validId(id) || telegramLaunch() !== launch || started || identity) throw new Error('Invalid Telegram account');
  if (expectedId !== undefined && (id !== expectedId || preferredTelegramId() !== id || !canPersistTelegramChoice())) return false;
  identity = { id, launch };
  return true;
}

export async function openTelegramAccount() {
  await bindTelegramAccount();
  try { localStorage.setItem(preferenceKey, accountId()!); } catch { /* explicit entry still works in memory */ }
}

export function resumeTelegramAccount(expectedId: string) {
  return bindTelegramAccount(expectedId);
}

export function lockAccount() {
  started = true;
}

export function accountTransport() {
  if (!identity || identity.launch !== telegramLaunch()) return null;
  return { apiBaseUrl, initData: identity.launch };
}
