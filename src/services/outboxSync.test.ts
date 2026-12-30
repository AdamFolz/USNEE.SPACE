import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntrySyncRecord } from '../contracts/persistence';
import type { OutboxOperation } from '../contracts/sync';
import type { ConsumptionEntry } from '../types';
import {
  closeDB,
  getDB,
  getDueOutboxOperations,
  getEntrySync,
  getOutboxOperations
} from '../utils/db';
import { AUTH_ERROR_CODES, flushEntryOutbox, statusFromAcknowledgement } from './outboxSync';

// БЕЗ vi.mock('../utils/db'): транспорт проверяется через настоящую IndexedDB
// (fake-indexeddb из setup.ts). Мок обходил реальный контракт хранилища:
// keyPath outbox=operationId / entrySync=entityId, состав транзакций,
// состояние outbox/entrySync и divergedAt.

const config = { apiBaseUrl: 'https://api.example.test', initData: 'signed-data' };
const SERVER_TIME = '2026-08-06T00:00:01.000Z';

function authConfig(authDate: number) {
  return {
    apiBaseUrl: config.apiBaseUrl,
    initData: `user=%7B%22id%22%3A1%7D&auth_date=${authDate}&hash=stub`
  };
}

function rejectAuth(errorCode: string): Response {
  return jsonResponse({
    operationId: 'op-1', entityId: 'entry-1', status: 'rejected',
    errorCode, serverTime: SERVER_TIME
  }, 401);
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function ackBody(overrides: Record<string, unknown> = {}) {
  return {
    operationId: 'op-1', entityId: 'entry-1', status: 'accepted',
    revision: 1, serverTime: SERVER_TIME, ...overrides
  };
}

async function seed(options: {
  operationId?: string;
  entityId?: string;
  entityType?: OutboxOperation['entityType'];
  kind?: OutboxOperation['kind'];
  createdAt?: string;
  attempts?: number;
  sync?: Partial<EntrySyncRecord> | null;
} = {}): Promise<void> {
  const operationId = options.operationId ?? 'op-1';
  const entityId = options.entityId ?? 'entry-1';
  const operation: OutboxOperation = {
    operationId, entityId, entityType: options.entityType ?? 'entry',
    kind: options.kind ?? 'create', baseRevision: 0, payload: { value: 1 },
    createdAt: options.createdAt ?? '2026-08-06T00:00:00.000Z',
    attempts: options.attempts ?? 0
  };
  const database = await getDB();
  await database.put('outbox', operation);
  if (options.sync !== null) {
    const sync: EntrySyncRecord = {
      entityId, operationId, state: 'pending', revision: 0,
      lastSyncedAt: '2026-08-01T00:00:00.000Z', ...options.sync
    };
    await database.put('entrySync', sync);
  }
}

async function getOperation(operationId: string): Promise<OutboxOperation | undefined> {
  return (await getDB()).get('outbox', operationId);
}

// Сброс через clear сторов, а не deleteDatabase: в threads-пуле файл делит
// fake-indexeddb с соседями, чьи соединения закрыты только их closeDB —
// delete зависает на blocked (тот же приём, что в restoreSync.test.ts).
async function reset(): Promise<void> {
  const database = await getDB();
  const tx = database.transaction(['entries', 'outbox', 'batchMovements', 'entrySync'], 'readwrite');
  await Promise.all([
    tx.objectStore('entries').clear(),
    tx.objectStore('outbox').clear(),
    tx.objectStore('batchMovements').clear(),
    tx.objectStore('entrySync').clear()
  ]);
  await tx.done;
}

beforeEach(reset);
afterEach(() => {
  vi.restoreAllMocks();
  closeDB();
});

describe('entry outbox transport — real IndexedDB contract', () => {
  it('disabled: без конфига outbox не трогается и сеть не дёргается', async () => {
    await seed({ sync: { divergedAt: '2026-08-05T00:00:00.000Z', revision: 2, state: 'local-only' } });
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    expect(await flushEntryOutbox({ config: null, online: true })).toEqual({ status: 'disabled', processed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getOperation('op-1')).toMatchObject({ attempts: 0 });
    expect(await getEntrySync('entry-1')).toMatchObject({
      state: 'local-only', revision: 2, divergedAt: '2026-08-05T00:00:00.000Z'
    });
  });

  it('offline: оффлайн — до чтения очереди и сети не доходит', async () => {
    await seed();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    expect(await flushEntryOutbox({ config, online: false })).toEqual({ status: 'offline', processed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getOutboxOperations()).toHaveLength(1);
  });

  it('accepted: операция уходит из outbox, entrySync → synced, divergedAt снимается', async () => {
    await seed({ sync: { revision: 2, state: 'local-only', divergedAt: '2026-08-05T00:00:00.000Z' } });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(ackBody()));
    expect(await flushEntryOutbox({ config, online: true })).toEqual({ status: 'complete', processed: 1 });
    expect(fetchMock).toHaveBeenCalledWith('https://api.example.test/api/sync/operations',
      expect.objectContaining({ method: 'POST', body: expect.stringContaining('"operationId":"op-1"') }));
    // keyPath outbox = operationId: запись удалена по ключу операции
    expect(await getOperation('op-1')).toBeUndefined();
    expect(await getEntrySync('entry-1')).toMatchObject({
      state: 'synced', revision: 1, lastSyncedAt: SERVER_TIME, errorCode: undefined
    });
    // Инвариант: успешный ack снимает осознанное расхождение
    expect((await getEntrySync('entry-1'))?.divergedAt).toBeUndefined();
    expect(await getDueOutboxOperations('2026-12-31T00:00:00.000Z')).toEqual([]);
  });

  it('duplicate: тот же исход, что у accepted', async () => {
    await seed({ sync: { revision: 2, divergedAt: '2026-08-05T00:00:00.000Z' } });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(ackBody({ status: 'duplicate', revision: 3 })));
    expect(await flushEntryOutbox({ config, online: true })).toEqual({ status: 'complete', processed: 1 });
    expect(await getOperation('op-1')).toBeUndefined();
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'synced', revision: 3 });
    expect((await getEntrySync('entry-1'))?.divergedAt).toBeUndefined();
  });

  it('network-fail: авторетрай — attempts++, окно backoff, blocked НЕ ставится', async () => {
    await seed();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('NETWORK_ERROR'));
    expect(await flushEntryOutbox({ config, online: true }))
      .toEqual({ status: 'paused', processed: 0, errorCode: 'NETWORK_ERROR' });
    const operation = await getOperation('op-1');
    expect(operation).toMatchObject({ attempts: 1, lastErrorCode: 'NETWORK_ERROR' });
    expect(operation?.blocked).toBeUndefined();
    expect(operation?.nextAttemptAt).toBeDefined();
    expect(Date.parse(operation!.nextAttemptAt!)).toBeGreaterThan(Date.now() + 1000);
    expect(await getEntrySync('entry-1')).toMatchObject({
      state: 'failed', errorCode: 'NETWORK_ERROR', lastSyncedAt: '2026-08-01T00:00:00.000Z'
    });
    // Сетка backoff реальная: в окне — не берём, по истечении — снова в очереди
    expect(await getDueOutboxOperations(new Date(Date.now() + 1000).toISOString())).toEqual([]);
    expect((await getDueOutboxOperations(new Date(Date.now() + 5 * 60_000).toISOString()))
      .map((op) => op.operationId)).toContain('op-1');
  });

  it('HTTP 5xx: код HTTP_500 в retry-окне, операция не потеряна', async () => {
    await seed();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('gateway boom', { status: 500 }));
    expect(await flushEntryOutbox({ config, online: true }))
      .toEqual({ status: 'paused', processed: 0, errorCode: 'HTTP_500' });
    expect((await getOperation('op-1'))?.blocked).toBeUndefined();
    expect(await getOperation('op-1')).toMatchObject({ attempts: 1, lastErrorCode: 'HTTP_500' });
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'failed', errorCode: 'HTTP_500' });
  });

  it('401 EXPIRED_INIT_DATA: blocked с исходным кодом, без авторетрая и без повторной отправки', async () => {
    await seed();
    const eventSpy = vi.spyOn(window, 'dispatchEvent');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(rejectAuth('EXPIRED_INIT_DATA'));
    expect(await flushEntryOutbox({ config: authConfig(1000), online: true })).toEqual({
      status: 'paused', processed: 0, errorCode: 'EXPIRED_INIT_DATA'
    });
    expect(eventSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: 'usnee:sync-auth-expired',
      detail: { errorCode: 'EXPIRED_INIT_DATA' }
    }));
    const operation = await getOperation('op-1');
    expect(operation).toMatchObject({ attempts: 0, lastErrorCode: 'EXPIRED_INIT_DATA' });
    expect(operation?.blocked).toMatchObject({ errorCode: 'EXPIRED_INIT_DATA', authDate: 1000 });
    expect(operation?.nextAttemptAt).toBeUndefined();
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'failed', errorCode: 'EXPIRED_INIT_DATA' });
    expect(await getDueOutboxOperations('2026-12-31T00:00:00.000Z')).toEqual([]);
  });

  it('INVALID_SERVER_RESPONSE: чужой operationId — не ack, операция жива', async () => {
    await seed();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(ackBody({ operationId: 'wrong' })));
    expect(await flushEntryOutbox({ config, online: true }))
      .toEqual({ status: 'paused', processed: 0, errorCode: 'INVALID_SERVER_RESPONSE' });
    expect(await getOperation('op-1')).toMatchObject({ attempts: 1, lastErrorCode: 'INVALID_SERVER_RESPONSE' });
    expect((await getOperation('op-1'))?.blocked).toBeUndefined();
    // Claim успел перевести в syncing; fail-ветка вернула в failed, не в synced
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'failed', errorCode: 'INVALID_SERVER_RESPONSE' });
  });

  it('INVALID_SERVER_RESPONSE: ok + не-JSON тело — тоже не ack', async () => {
    await seed();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>login page</html>', { status: 200 }));
    expect(await flushEntryOutbox({ config, online: true })).toMatchObject({
      status: 'paused',
      errorCode: 'INVALID_SERVER_RESPONSE'
    });
    expect(await getOperation('op-1')).toMatchObject({ attempts: 1 });
  });

  it('conflict: outbox → blocked (без auto-retry), entrySync → conflicted, divergedAt остаётся', async () => {
    await seed({ sync: { revision: 2, divergedAt: '2026-08-05T00:00:00.000Z' } });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(
      ackBody({ status: 'conflict', revision: 3, errorCode: 'REVISION_CONFLICT' })));
    expect(await flushEntryOutbox({ config, online: true }))
      .toEqual({ status: 'paused', processed: 1, errorCode: 'REVISION_CONFLICT' });
    const operation = await getOperation('op-1');
    expect(operation?.blocked).toMatchObject({ errorCode: 'REVISION_CONFLICT' });
    expect(operation?.blocked?.blockedAt).toEqual(expect.any(String));
    expect(operation?.nextAttemptAt).toBeUndefined();
    expect(operation?.lastErrorCode).toBe('REVISION_CONFLICT');
    const sync = await getEntrySync('entry-1');
    expect(sync).toMatchObject({ state: 'conflicted', revision: 3, errorCode: 'REVISION_CONFLICT' });
    expect(sync?.divergedAt).toBe('2026-08-05T00:00:00.000Z'); // снимается только успешным ack
    // blocked не участвует в авторетраях — даже с запасом по времени
    expect(await getDueOutboxOperations('2026-12-31T00:00:00.000Z')).toEqual([]);
  });

  it('rejected: outbox → blocked, entrySync → blocked, divergedAt остаётся', async () => {
    await seed({ sync: { revision: 2, divergedAt: '2026-08-05T00:00:00.000Z' } });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(
      ackBody({ status: 'rejected', revision: 3, errorCode: 'VALIDATION_FAILED' })));
    expect(await flushEntryOutbox({ config, online: true }))
      .toEqual({ status: 'paused', processed: 1, errorCode: 'VALIDATION_FAILED' });
    expect((await getOperation('op-1'))?.blocked).toMatchObject({ errorCode: 'VALIDATION_FAILED' });
    const sync = await getEntrySync('entry-1');
    expect(sync).toMatchObject({ state: 'blocked', revision: 3, errorCode: 'VALIDATION_FAILED' });
    expect(sync?.divergedAt).toBe('2026-08-05T00:00:00.000Z');
    expect(await getDueOutboxOperations('2026-12-31T00:00:00.000Z')).toEqual([]);
  });

  it.each(['STALE_REVISION', 'OWNERSHIP', 'MALFORMED_OPERATION', 'ALREADY_EXISTS', 'DELETED', 'NOT_FOUND'])(
    'терминальный код %s: blocked с этим кодом (UI по нему скрывает «Повторить»), в очередь не возвращается',
    async (errorCode) => {
      await seed();
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(
        ackBody({ status: 'rejected', revision: 3, errorCode })));
      expect(await flushEntryOutbox({ config, online: true }))
        .toEqual({ status: 'paused', processed: 1, errorCode });
      expect((await getOperation('op-1'))?.blocked).toMatchObject({ errorCode });
      expect(await getEntrySync('entry-1')).toMatchObject({ state: 'blocked', errorCode });
      expect(await getDueOutboxOperations('2026-12-31T00:00:00.000Z')).toEqual([]);
    });

  it('идемпотентность: Idempotency-Key = operationId; по сущности идёт только голова очереди', async () => {
    await seed({ operationId: 'op-1', entityId: 'entry-1', kind: 'create', createdAt: '2026-08-06T00:00:00.000Z' });
    await seed({ operationId: 'op-2', entityId: 'entry-1', kind: 'update', createdAt: '2026-08-06T01:00:00.000Z' });
    await seed({ operationId: 'op-3', entityId: 'entry-2', createdAt: '2026-08-06T00:30:00.000Z' });
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const sent = JSON.parse(String(init?.body)) as OutboxOperation;
      return jsonResponse(ackBody({
        operationId: sent.operationId, entityId: sent.entityId, status: 'accepted', revision: 1
      }));
    });
    expect(await flushEntryOutbox({ config, online: true })).toEqual({ status: 'complete', processed: 2 });
    const keys = fetchMock.mock.calls.map(([, init]) => (init?.headers as Record<string, string>)['Idempotency-Key']);
    expect(keys).toEqual(['op-1', 'op-3']); // op-2 — не голова по entry-1, ждёт своего create
    expect(await getOperation('op-1')).toBeUndefined();
    expect(await getOperation('op-3')).toBeUndefined();
    expect(await getOperation('op-2')).toMatchObject({ operationId: 'op-2', attempts: 0 });
    // entrySync keyPath = entityId: у op-2 свой владелец строки синка, он не тронут
    expect(await getEntrySync('entry-2')).toMatchObject({ state: 'synced', revision: 1 });
  });

  it('чужие entityType через entry-flush не едут', async () => {
    await seed({ entityType: 'batch', sync: null });
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    expect(await flushEntryOutbox({ config, online: true })).toEqual({ status: 'complete', processed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getOperation('op-1')).toBeDefined();
  });

  it('limit: берётся только голова списка, остаток живёт в outbox', async () => {
    await seed({ operationId: 'op-1', entityId: 'entry-1', createdAt: '2026-08-06T00:00:00.000Z' });
    await seed({ operationId: 'op-2', entityId: 'entry-2', createdAt: '2026-08-06T00:01:00.000Z' });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const sent = JSON.parse(String(init?.body)) as OutboxOperation;
      return jsonResponse(ackBody({ operationId: sent.operationId, entityId: sent.entityId }));
    });
    expect(await flushEntryOutbox({ config, online: true, limit: 1 })).toEqual({ status: 'complete', processed: 1 });
    expect(await getOperation('op-1')).toBeUndefined();
    expect(await getOperation('op-2')).toBeDefined();
  });

  it('abort до первой итерации: SYNC_ABORTED, claim не выполнен, хранилище нетронуто', async () => {
    await seed();
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    const controller = new AbortController();
    controller.abort();
    expect(await flushEntryOutbox({ config, online: true, signal: controller.signal }))
      .toEqual({ status: 'paused', processed: 0, errorCode: 'SYNC_ABORTED' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await getOperation('op-1')).toMatchObject({ attempts: 0 });
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'pending' }); // не syncing — claim не трогал DB
  });

  it('abort в середине fetch: AbortError как retry-ошибка, ack нет', async () => {
    await seed();
    let markFetchStarted: () => void = () => {};
    const fetchStarted = new Promise<void>((resolve) => { markFetchStarted = resolve; });
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      markFetchStarted();
      return new Promise((_resolve, reject) => {
        const signal = init?.signal;
        // abort мог прилететь до подписки — тогдаreject сразу, как живой fetch
        if (!signal || signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    });
    const controller = new AbortController();
    const promise = flushEntryOutbox({ config, online: true, signal: controller.signal });
    await fetchStarted; // flush гарантированно дошёл до fetch и ждёт
    controller.abort();
    expect(await promise).toEqual({ status: 'paused', processed: 0, errorCode: 'AbortError' });
    expect(await getOperation('op-1')).toMatchObject({ attempts: 1, lastErrorCode: 'AbortError' });
    expect((await getOperation('op-1'))?.blocked).toBeUndefined();
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'failed', errorCode: 'AbortError' });
  });
});

describe('statusFromAcknowledgement', () => {
  const existing: EntrySyncRecord = {
    entityId: 'entry-1',
    operationId: 'op-0',
    state: 'syncing',
    revision: 2,
    lastSyncedAt: '2026-08-01T00:00:00.000Z'
  };
  const ackBase = { operationId: 'op-1', entityId: 'entry-1', serverTime: SERVER_TIME, revision: 3 };

  it('maps conflict to conflicted and keeps previous sync time', () => {
    const next = statusFromAcknowledgement({ ...ackBase, status: 'conflict', errorCode: 'REVISION_CONFLICT' }, existing);
    expect(next.state).toBe('conflicted');
    expect(next.revision).toBe(3);
    expect(next.lastSyncedAt).toBe('2026-08-01T00:00:00.000Z');
    expect(next.errorCode).toBe('REVISION_CONFLICT');
  });

  it('maps rejected to failed and keeps previous sync time', () => {
    const next = statusFromAcknowledgement({ ...ackBase, status: 'rejected', errorCode: 'VALIDATION_FAILED' }, existing);
    expect(next.state).toBe('failed');
    expect(next.lastSyncedAt).toBe('2026-08-01T00:00:00.000Z');
    expect(next.errorCode).toBe('VALIDATION_FAILED');
  });

  it('maps duplicate and accepted to synced with fresh sync time', () => {
    for (const status of ['duplicate', 'accepted'] as const) {
      const next = statusFromAcknowledgement({ ...ackBase, status }, existing);
      expect(next.state).toBe('synced');
      expect(next.lastSyncedAt).toBe(SERVER_TIME);
      expect(next.errorCode).toBeUndefined();
    }
  });
});

describe('auth pause cycle — 401 → blocked → свежий initData → успешная синхронизация', () => {
  it('та же сессия не разблокирует, более новая — разблокирует и отправляет операцию', async () => {
    await seed();
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValue(jsonResponse(ackBody()))
      .mockResolvedValueOnce(rejectAuth('EXPIRED_INIT_DATA'));

    expect(await flushEntryOutbox({ config: authConfig(1000), online: true }))
      .toMatchObject({ status: 'paused', errorCode: 'EXPIRED_INIT_DATA' });
    expect(await getDueOutboxOperations('2026-12-31T00:00:00.000Z')).toEqual([]);

    // Та же сессия: ни сети, ни разблокировки.
    fetchMock.mockClear();
    expect(await flushEntryOutbox({ config: authConfig(1000), online: true }))
      .toEqual({ status: 'complete', processed: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await getOperation('op-1'))?.blocked).toMatchObject({ errorCode: 'EXPIRED_INIT_DATA', authDate: 1000 });

    // Свежая сессия: операция возвращается в очередь и подтверждается сервером.
    expect(await flushEntryOutbox({ config: authConfig(2000), online: true }))
      .toEqual({ status: 'complete', processed: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await getOperation('op-1')).toBeUndefined();
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'synced', revision: 1 });
  });

  it.each(AUTH_ERROR_CODES)('%s сохраняет исходный код в blocked', async (errorCode) => {
    await seed();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(rejectAuth(errorCode));

    expect(await flushEntryOutbox({ config: authConfig(1000), online: true }))
      .toEqual({ status: 'paused', processed: 0, errorCode });
    expect((await getOperation('op-1'))?.blocked).toMatchObject({ errorCode, authDate: 1000 });
    expect(await getEntrySync('entry-1')).toMatchObject({ state: 'failed', errorCode });
  });

  it('не разблокирует другие типы blocked и не считает свежим тот же auth_date', async () => {
    await seed();
    const database = await getDB();
    const foreign: OutboxOperation = {
      operationId: 'op-foreign', entityId: 'entry-foreign', entityType: 'entry', kind: 'update',
      baseRevision: 1, payload: {}, createdAt: '2026-08-06T00:00:00.000Z', attempts: 0,
      blocked: { blockedAt: '2026-08-06T00:00:00.000Z', errorCode: 'OWNERSHIP', authDate: 1000 }
    };
    await database.put('outbox', foreign);

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(rejectAuth('BAD_SIGNATURE'))
      .mockResolvedValue(jsonResponse(ackBody()));

    await flushEntryOutbox({ config: authConfig(1000), online: true });
    expect((await getOperation('op-1'))?.blocked?.errorCode).toBe('BAD_SIGNATURE');
    expect((await getOperation('op-foreign'))?.blocked?.errorCode).toBe('OWNERSHIP');

    // Ровно тот же auth_date — свежести нет, обе операции остаются заблокированными.
    await flushEntryOutbox({ config: authConfig(1000), online: true });
    expect((await getOperation('op-1'))?.blocked?.errorCode).toBe('BAD_SIGNATURE');
    expect((await getOperation('op-foreign'))?.blocked?.errorCode).toBe('OWNERSHIP');

    // Более новая сессия снимает только auth-блокировку.
    await flushEntryOutbox({ config: authConfig(2000), online: true });
    expect((await getOperation('op-foreign'))?.blocked?.errorCode).toBe('OWNERSHIP');
    expect(await getOperation('op-1')).toBeUndefined();
  });

  it('401 с посторонним кодом остаётся авторетраем, а не auth-блокировкой', async () => {
    await seed();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(rejectAuth('VALIDATION_FAILED'));

    expect(await flushEntryOutbox({ config: authConfig(1000), online: true }))
      .toMatchObject({ status: 'paused', errorCode: 'VALIDATION_FAILED' });
    const operation = await getOperation('op-1');
    expect(operation?.blocked).toBeUndefined();
    expect(operation).toMatchObject({ attempts: 1, lastErrorCode: 'VALIDATION_FAILED' });
    expect(operation?.nextAttemptAt).toBeDefined();
  });
});

it('advances the revision from create through two offline edits and deletion', async () => {
  const { addEntry, updateEntryDetailsTransaction, deleteEntry } = await import('../utils/db');
  await seed({ createdAt: '2026-01-01T00:00:00.000Z' });
  await addEntry({ id: 'entry-1', timestamp: 1 } as ConsumptionEntry);
  await updateEntryDetailsTransaction('entry-1', 2, 'first');
  await updateEntryDetailsTransaction('entry-1', 3, 'second');
  await deleteEntry('entry-1');

  const sent: OutboxOperation[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const operation = JSON.parse(String(init?.body)) as OutboxOperation;
    sent.push(operation);
    return jsonResponse(ackBody({ operationId: operation.operationId, revision: sent.length }));
  });
  for (let count = 0; count < 4; count++) {
    expect(await flushEntryOutbox({ config, online: true })).toMatchObject({ status: 'complete', processed: 1 });
  }
  expect(sent.map(op => [op.kind, op.baseRevision])).toEqual([
    ['create', 0], ['update', 1], ['update', 2], ['delete', 3]
  ]);
  expect(sent.slice(1, 3).map(op => op.payload)).toEqual([
    expect.objectContaining({ notes: 'first' }), expect.objectContaining({ notes: 'second' })
  ]);
  expect(await getOutboxOperations()).toEqual([]);
  expect(await getEntrySync('entry-1')).toMatchObject({ state: 'synced', revision: 4 });
});

it('retains the corrected ID and amount across offline, create ack and update ack', async () => {
  const {createEntryTransaction,updateEntryDetailsTransaction,getEntries}=await import('../utils/db');
  const {prepareRecordCommand}=await import('./recordPersistence');
  const command=prepareRecordCommand({substanceId:'meph',methodId:'oral',amountInput:'1',amountUnit:'мг',
    occurredAt:1234567,alone:true},null,{entryId:'entry-1',operationId:'op-1'});
  await createEntryTransaction(command);
  await updateEntryDetailsTransaction('entry-1',1234567,'сохранено',{
    expectedUpdatedAt:command.entry.updatedAt,facts:{amount:'2,5',unit:'г',substance:'custom',name:'Тест'}
  });
  const sent:OutboxOperation[]=[];
  vi.spyOn(globalThis,'fetch').mockImplementation(async (_,init)=>{
    const op=JSON.parse(String(init?.body));
    sent.push(op);
    return jsonResponse(ackBody({operationId:op.operationId,revision:sent.length}));
  });
  await flushEntryOutbox({config,online:false});
  expect(sent).toHaveLength(0);
  for(let i=0;i<3;i++)await flushEntryOutbox({config,online:true});
  expect(sent.map(o=>o.kind)).toEqual(['create','update']);
  expect(sent[1]).toMatchObject({baseRevision:1,entityId:'entry-1',payload:{
    amount:{unit:'г',value:2.5},substanceName:'Тест',timestamp:new Date(1234567).toISOString()
  }});
  expect(await getEntries()).toHaveLength(1);
  expect(await getOutboxOperations()).toHaveLength(0);
  expect(await getEntrySync('entry-1')).toMatchObject({state:'synced',revision:2});
});
