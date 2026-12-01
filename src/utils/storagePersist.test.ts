import { afterEach, describe, expect, it, vi } from 'vitest';
import { describeWriteError, isLikelyIOS, requestStoragePersistence } from './storagePersist';

// Файловый уровень: стаб navigator не должен переживать тест — иначе в общем
// однопоточном воркере subsequent файлы видят navigator без нужных полей (флейк onLine).
afterEach(() => vi.unstubAllGlobals());

describe('describeWriteError', () => {
  it('QuotaExceededError → человекочитаемый текст с подсказкой удалить снапшоты', () => {
    const error = Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    const text = describeWriteError(error);
    expect(text).toMatch(/переполнено/i);
    expect(text).toMatch(/копии аккаунтов/i);
  });

  it('прочая ошибка → нейтральный текст, без технического мусора', () => {
    expect(describeWriteError(new Error('wtf-internal'))).toMatch(/Не удалось сохранить/);
    expect(describeWriteError(undefined)).toMatch(/Не удалось сохранить/);
  });
});

describe('requestStoragePersistence', () => {
  it('grant → kind: granted, отказ → kind: denied (флаг ляжет в настройки)', async () => {
    vi.stubGlobal('navigator', { storage: { persist: async () => true } });
    await expect(requestStoragePersistence()).resolves.toEqual({ kind: 'granted' });

    vi.stubGlobal('navigator', { storage: { persist: async () => false } });
    await expect(requestStoragePersistence()).resolves.toEqual({ kind: 'denied' });
  });

  it('нет navigator.storage.persist → unsupported', async () => {
    vi.stubGlobal('navigator', {});
    await expect(requestStoragePersistence()).resolves.toEqual({ kind: 'unsupported' });
  });

  it('persist() бросил → считается отказом, а не падением', async () => {
    vi.stubGlobal('navigator', { storage: { persist: async () => { throw new Error('SecurityError'); } } });
    await expect(requestStoragePersistence()).resolves.toEqual({ kind: 'denied' });
  });
});

describe('isLikelyIOS', () => {
  it('iPhone в UA → true; настольный Chrome → false; iPadOS 13+ маскируется под Mac с тачем', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' });
    expect(isLikelyIOS()).toBe(true);
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120' });
    expect(isLikelyIOS()).toBe(false);
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 });
    expect(isLikelyIOS()).toBe(true);
  });
});
