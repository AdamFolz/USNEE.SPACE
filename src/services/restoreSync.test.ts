import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerEntryRecord } from '../contracts/sync';
import type { ConsumptionEntry } from '../types';
import { restoreFromServer, type ServerBatchRecord, type ServerMovementRecord } from './restoreSync';
import { prepareFirstSync } from './firstSync';
import { closeDB, deleteEntry, getDB, getEntries, getEntryById, getEntrySync, getOutboxOperations } from '../utils/db';

const config = { apiBaseUrl: 'http://sync.test', initData: 'init' };

function serverRecord(entryId: string, overrides: Partial<ServerEntryRecord> = {}): ServerEntryRecord {
  return {
    entryId, revision: 2, deleted: false, updatedAt: '2026-12-01T00:00:00.000Z',
    payload: {
      entryId, substanceId: 'meph', methodId: 'inject',
      amount: { value: 1, unit: 'мл' }, occurredAt: '2026-11-30T10:00:00.000Z', alone: true, notes: 'н'
    },
    ...overrides
  };
}

function serverBatch(batchId: string, overrides: Partial<ServerBatchRecord> = {}): ServerBatchRecord {
  return {
    batchId, revision: 3, deleted: false,
    createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    // remaining в payload нарочно чужое — остаток обязан считаться из ledger, не из поля.
    payload: { batchId, substanceId: 'meph', name: '№7', totalWeight: 400, weightUnit: 'мг', solutionVolume: 20, volumeUnit: 'мл', concentration: 20, active: true, remaining: 333 },
    ...overrides
  };
}

function serverMovement(movementId: string, batchId: string, deltaMassMg: number, overrides: Partial<ServerMovementRecord> = {}): ServerMovementRecord {
  return {
    movementId, batchId, entryId: null, operationId: `op-${movementId}`, kind: 'consume',
    deltaMassMg, deltaVolumeMl: null, revision: 1, createdAt: '2026-11-05T00:00:00.000Z',
    ...overrides
  };
}

const localEntry: ConsumptionEntry = {
  id: 'e1', substanceId: 'meph', methodId: 'inject', timestamp: 1, dose: 5, doseUnit: 'мл',
  methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1
};

interface ServerData {
  entries?: ServerEntryRecord[];
  batches?: ServerBatchRecord[];
  batchMovements?: ServerMovementRecord[];
}

// Маршрут-чувствительная заглушка: restore тяжет три коллекции одним Promise.all.
function stubFetch(data: ServerData): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (url: string) => {
    const path = String(url).split('?')[0];
    if (path.endsWith('/api/sync/entries')) return { ok: true, json: async () => ({ entries: data.entries ?? [] }) };
    if (path.endsWith('/api/sync/batches')) return { ok: true, json: async () => ({ batches: data.batches ?? [] }) };
    if (path.endsWith('/api/sync/batch-movements')) return { ok: true, json: async () => ({ batchMovements: data.batchMovements ?? [] }) };
    return { ok: false, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const urlsFor = (fetchMock: ReturnType<typeof vi.fn>, route: string) =>
  fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes(route));

// Сброс через clear сторов, а не deleteDatabase: в threads-пуле файл делит fake-indexeddb
// с предыдущими тестами, чьё соединение закрыто только их модульным closeDB — delete висит наblocked.
async function reset(): Promise<void> {
  const database = await getDB();
  const tx = database.transaction(['entries', 'outbox', 'batches', 'entrySync', 'batchMovements', 'injectionSites'], 'readwrite');
  await Promise.all([
    tx.objectStore('entries').clear(), tx.objectStore('outbox').clear(),
    tx.objectStore('batches').clear(), tx.objectStore('entrySync').clear(),
    tx.objectStore('batchMovements').clear(), tx.objectStore('injectionSites').clear()
  ]);
  await tx.done;
}

beforeEach(reset);
afterEach(() => { vi.unstubAllGlobals(); closeDB(); });

describe('restoreFromServer — мерж-дополнение (ADR 0004)', () => {
  it('заполняет отсутствующие: entries + entrySync synced с серверным revision', async () => {
    stubFetch({ entries: [serverRecord('s1')] });
    expect(await restoreFromServer({ config })).toEqual(
      { status: 'ok', restored: 1, restoredBatches: 0, restoredMovements: 0, skipped: 0, invalid: 0 }
    );
    expect((await getEntries()).map((e) => e.id)).toContain('s1');
    const sync = await getEntrySync('s1');
    expect(sync).toMatchObject({ state: 'synced', revision: 2, operationId: 's1' });
    expect((await getEntryById('s1'))?.timestamp).toBe(Date.parse('2026-11-30T10:00:00.000Z'));
  });

  it('исторический siteId и подпись сохраняются независимо от наличия точки', async () => {
    const database = await getDB();
    await database.put('injectionSites', { id: 's-known', zoneId: 'upper-arms', label: 'плечо', createdAt: 1, updatedAt: 1 });
    stubFetch({
      entries: [
        serverRecord('k1', { payload: { ...serverRecord('k1').payload, methodId: 'inject', siteId: 's-known', injectionSite: 'плечо', injectionRoute: 'в/м (внутримышечно)' } }),
        serverRecord('k2', { payload: { ...serverRecord('k2').payload, siteId: 's-missing', injectionSite: 'SYNTH-LABEL' } }),
        serverRecord('k3', { payload: { ...serverRecord('k3').payload, siteId: 's-id-only' } }),
        serverRecord('k4', { payload: { ...serverRecord('k4').payload, siteId: ' ', injectionSite: 'LEGACY-LABEL' } })
      ]
    });
    expect((await restoreFromServer({ config })).restored).toBe(4);
    expect((await getEntryById('k1'))?.siteId).toBe('s-known');
    expect((await getEntryById('k1'))?.injectionSite).toBe('плечо');
    expect((await getEntryById('k1'))?.methodDetails).toEqual({ site: 'плечо', route: 'в/м (внутримышечно)' });
    expect((await getEntryById('k2'))?.siteId).toBe('s-missing');
    expect((await getEntryById('k2'))?.injectionSite).toBe('SYNTH-LABEL');
    expect((await getEntryById('k3'))?.siteId).toBe('s-id-only');
    expect((await getEntryById('k3'))?.injectionSite).toBeUndefined();
    expect((await getEntryById('k4'))?.siteId).toBeUndefined();
    expect((await getEntryById('k4'))?.injectionSite).toBe('LEGACY-LABEL');
    expect((await database.getAll('injectionSites')).map((site) => site.id)).toEqual(['s-known']);
    expect((await restoreFromServer({ config })).restored).toBe(0);
    expect((await getEntries())).toHaveLength(4);
  });

  it('не перезаписывает существующую локальную запись', async () => {
    await (await getDB()).put('entries', localEntry);
    stubFetch({ entries: [serverRecord('e1')] });
    expect(await restoreFromServer({ config })).toEqual(
      { status: 'ok', restored: 0, restoredBatches: 0, restoredMovements: 0, skipped: 1, invalid: 0 }
    );
    expect((await getEntryById('e1'))?.dose).toBe(5);
  });

  it('не воскресает tombstone и сущности с живым outbox', async () => {
    await (await getDB()).put('entries', { ...localEntry, id: 'e2' });
    await deleteEntry('e2'); // entries: физически нет, outbox: pending delete
    expect((await getOutboxOperations()).length).toBe(1);
    stubFetch({ entries: [serverRecord('e2'), serverRecord('d1', { deleted: true })] });
    expect(await restoreFromServer({ config })).toEqual(
      { status: 'ok', restored: 0, restoredBatches: 0, restoredMovements: 0, skipped: 2, invalid: 0 }
    );
    expect(await getEntryById('e2')).toBeUndefined();
  });

  it('битый payload пропускается, транспортная ошибка не пишет ничего', async () => {
    stubFetch({ entries: [serverRecord('bad', { payload: { entryId: 'bad' } })] });
    expect(await restoreFromServer({ config })).toEqual(
      { status: 'ok', restored: 0, restoredBatches: 0, restoredMovements: 0, skipped: 0, invalid: 1 }
    );
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, json: async () => ({}) })));
    expect(await restoreFromServer({ config })).toEqual({ status: 'error', restored: 0 });
    expect(await getEntries()).toEqual([]);
  });

  it('без конфига транспорта — disabled, fetch не дёргается', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect(await restoreFromServer({ config: null })).toEqual({ status: 'disabled', restored: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('обходит выдачу по offset/limit до короткой страницы', async () => {
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (String(url).includes('/api/sync/entries')
        ? { entries: String(url).includes('offset=2') ? [serverRecord('c3')] : [serverRecord('c1'), serverRecord('c2')] }
        : { batches: [], batchMovements: [] })
    }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await restoreFromServer({ config, pageSize: 2 })).toEqual(
      { status: 'ok', restored: 3, restoredBatches: 0, restoredMovements: 0, skipped: 0, invalid: 0 }
    );
    expect(urlsFor(fetchMock, '/api/sync/entries')).toEqual([
      'http://sync.test/api/sync/entries?offset=0&limit=2',
      'http://sync.test/api/sync/entries?offset=2&limit=2'
    ]);
  });

  it('rolls back first-sync metadata if consent is revoked during an outbox write', async () => {
    await (await getDB()).put('entries', { id: 'abort-fixture', substanceId: 'fixture', methodId: 'fixture', timestamp: 1, dose: 1, doseUnit: 'fixture', methodDetails: {}, alone: false, createdAt: 1, updatedAt: 1 });
    stubFetch({ entries: [] });
    const controller = new AbortController();
    const original = IDBObjectStore.prototype.add;
    let attempted = false;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function(this: IDBObjectStore, ...args: Parameters<IDBObjectStore['add']>) {
      const request = original.apply(this, args);
      if (this.name === 'outbox') { attempted = true; controller.abort(); }
      return request;
    });
    let outcome = 'resolved';
    try { await prepareFirstSync(config, controller.signal); }
    catch (error) { outcome = (error as Error).name; }
    finally { spy.mockRestore(); }
    expect(attempted).toBe(true);
    expect(controller.signal.aborted).toBe(true);
    expect(await getOutboxOperations()).toEqual([]);
    expect(outcome).toBe('AbortError');
    expect(await getEntrySync('abort-fixture')).toBeUndefined();
    expect(await getEntryById('abort-fixture')).toBeDefined();
  });

  it('crosses the real default 500-row boundary without re-queuing the last existing fixture', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => {
      const id = `fixture-${i}`;
      return serverRecord(id, { payload: { entryId: id, substanceId: 'fixture', methodId: 'fixture', amount: { value: 1, unit: 'fixture' }, occurredAt: '2026-11-30T10:00:00Z' } });
    });
    await (await getDB()).put('entries', { id: 'fixture-500', substanceId: 'fixture', methodId: 'fixture', timestamp: 1, dose: 1, doseUnit: 'fixture', methodDetails: {}, alone: false, createdAt: 1, updatedAt: 1, notes: 'local-fixture' });
    const fetchMock = vi.fn(async (url: string) => {
      const request = new URL(url);
      const offset = Number(request.searchParams.get('offset'));
      const limit = Number(request.searchParams.get('limit'));
      return { ok: true, json: async () => request.pathname.endsWith('/entries')
        ? { entries: rows.slice(offset, offset + limit) } : { batches: [], batchMovements: [] } };
    });
    vi.stubGlobal('fetch', fetchMock);
    await prepareFirstSync(config, new AbortController().signal);
    expect(await getOutboxOperations()).toEqual([]);
    expect(await restoreFromServer({ config })).toMatchObject({ status: 'ok', restored: 500, skipped: 1 });
    expect(await restoreFromServer({ config })).toMatchObject({ status: 'ok', restored: 0, skipped: 501 });
    expect(await getEntries()).toHaveLength(501);
    expect((await getEntryById('fixture-500'))?.notes).toBe('local-fixture');
    expect(await getOutboxOperations()).toEqual([]);
    expect(urlsFor(fetchMock, '/api/sync/entries').map((url) => new URL(url).searchParams.get('offset'))).toEqual(['0', '500', '0', '500', '0', '500']);
  });

  it('сбой посередине транзакции — откат целиком, база пустая', async () => {
    stubFetch({
      entries: [serverRecord('x1'), { ...serverRecord('x1'), revision: 3 }], // add дубля → ConstraintError
      batches: [serverBatch('b1')],
      batchMovements: [serverMovement('m1', 'b1', -10)]
    });
    expect(await restoreFromServer({ config })).toEqual({ status: 'error', restored: 0 });
    expect(await getEntries()).toEqual([]);
    expect((await (await getDB()).getAll('batches'))).toEqual([]);
    expect((await (await getDB()).getAll('batchMovements'))).toEqual([]);
  });

  it('batchId отсутствующей партии обнуляется, в entrySync — batchLostAt', async () => {
    stubFetch({
      entries: [
        serverRecord('p1', { payload: { ...serverRecord('p1').payload, batchId: 'b-missing' } }),
        serverRecord('p2', { payload: { ...serverRecord('p2').payload, batchId: 'b1' } })
      ]
    });
    const database = await getDB();
    await database.put('batches', { id: 'b1', substanceId: 'meph', name: '№1', totalWeight: 400, weightUnit: 'мг', solutionVolume: 20, volumeUnit: 'мл', concentration: 20, createdAt: 1, active: true, remaining: 200 });
    expect((await restoreFromServer({ config })).restored).toBe(2);
    expect((await getEntryById('p1'))?.batchId).toBeUndefined();
    expect((await getEntrySync('p1'))?.batchLostAt).toBeTruthy();
    expect((await getEntryById('p2'))?.batchId).toBe('b1');
    expect((await getEntrySync('p2'))?.batchLostAt).toBeUndefined();
  });
});

describe('restoreFromServer — партии и движения (хвост п.8)', () => {
  it('тянет batches + batch-movements: остаток из ledger, ссылка entry на восстановленную партию жива', async () => {
    stubFetch({
      entries: [serverRecord('s1', { payload: { ...serverRecord('s1').payload, batchId: 'b1' } })],
      batches: [serverBatch('b1')],
      batchMovements: [serverMovement('m1', 'b1', -100), serverMovement('m2', 'b1', 40, { kind: 'reverse' })]
    });
    const result = await restoreFromServer({ config });
    expect(result).toEqual({ status: 'ok', restored: 1, restoredBatches: 1, restoredMovements: 2, skipped: 0, invalid: 0 });
    const batch = await (await getDB()).get('batches', 'b1');
    // 400 − 100 + 40 = 340; серверное payload.remaining 333 проигнорировано.
    expect(batch?.remaining).toBe(340);
    expect(batch?.name).toBe('№7');
    expect(batch?.createdAt).toBe(Date.parse('2026-11-01T00:00:00.000Z'));
    const movement = await (await getDB()).get('batchMovements', 'm1');
    expect(movement).toMatchObject({ batchId: 'b1', kind: 'consume', deltaMassMg: -100, operationId: 'op-m1' });
    expect((await getEntryById('s1'))?.batchId).toBe('b1');
    expect((await getEntrySync('s1'))?.batchLostAt).toBeUndefined();
  });

  it('окна offset/limit обходят все три маршрута, пока страница не станет короче pageSize', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const path = String(url).split('?')[0];
      const second = String(url).includes('offset=2');
      if (path.endsWith('/api/sync/entries')) return { ok: true, json: async () => ({ entries: second ? [serverRecord('c3')] : [serverRecord('c1'), serverRecord('c2')] }) };
      if (path.endsWith('/api/sync/batches')) return { ok: true, json: async () => ({ batches: second ? [serverBatch('b3')] : [serverBatch('b1'), serverBatch('b2')] }) };
      return { ok: true, json: async () => ({ batchMovements: second ? [] : [serverMovement('m1', 'b1', -5), serverMovement('m2', 'b1', -5)] }) };
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await restoreFromServer({ config, pageSize: 2 })).toEqual(
      { status: 'ok', restored: 3, restoredBatches: 3, restoredMovements: 2, skipped: 0, invalid: 0 }
    );
    for (const route of ['/api/sync/entries', '/api/sync/batches', '/api/sync/batch-movements']) {
      expect(urlsFor(fetchMock, route).map((u) => u.replace(/^.*\?/, ''))).toEqual(['offset=0&limit=2', 'offset=2&limit=2']);
    }
  });

  it('tombstone партии и партии с живой outbox-операцией не восстанавливаются, их движения — тоже', async () => {
    const database = await getDB();
    await database.put('outbox', { operationId: 'op-live', entityId: 'b-live', entityType: 'batch', kind: 'create', baseRevision: 0, payload: {}, createdAt: '2026-12-01T00:00:00.000Z', attempts: 0 });
    await database.put('batches', { id: 'b-local', substanceId: 'meph', name: 'локальная', totalWeight: 100, weightUnit: 'мг', solutionVolume: 5, volumeUnit: 'мл', concentration: 20, createdAt: 1, active: true, remaining: 90 });
    stubFetch({
      batches: [serverBatch('b-live'), serverBatch('b-dead', { deleted: true }), serverBatch('b-local')],
      batchMovements: [serverMovement('m-live', 'b-live', -10), serverMovement('m-dead', 'b-dead', -10), serverMovement('m-local', 'b-local', -10)]
    });
    const result = await restoreFromServer({ config });
    expect(result).toEqual({ status: 'ok', restored: 0, restoredBatches: 0, restoredMovements: 0, skipped: 6, invalid: 0 });
    expect((await database.getAll('batches')).map((b) => b.id)).toEqual(['b-local']);
    expect((await database.getAll('batches'))[0].remaining).toBe(90); // локальную не тронули
    expect((await database.getAll('batchMovements'))).toEqual([]);
  });

  it('битая партия и движение с висячим batchId — invalid/skip, валидные пишутся', async () => {
    stubFetch({
      batches: [serverBatch('b-bad', { payload: { batchId: 'b-bad', substanceId: 'meph', name: 'x', totalWeight: 0, concentration: 20 } }), serverBatch('b-ok')],
      batchMovements: [serverMovement('m-orphan', 'b-none', -10), serverMovement('m-kind', 'b-ok', -10, { kind: 'bogus' })]
    });
    expect(await restoreFromServer({ config })).toEqual(
      { status: 'ok', restored: 0, restoredBatches: 1, restoredMovements: 0, skipped: 1, invalid: 2 }
    );
    expect((await (await getDB()).getAll('batches')).map((b) => b.id)).toEqual(['b-ok']);
  });

  it('повторный вызов идемпотентен: дублей в batches/batchMovements/entries нет', async () => {
    stubFetch({
      entries: [serverRecord('s1', { payload: { ...serverRecord('s1').payload, batchId: 'b1' } })],
      batches: [serverBatch('b1')],
      batchMovements: [serverMovement('m1', 'b1', -100)]
    });
    const first = await restoreFromServer({ config });
    expect(first).toEqual({ status: 'ok', restored: 1, restoredBatches: 1, restoredMovements: 1, skipped: 0, invalid: 0 });
    const second = await restoreFromServer({ config });
    expect(second).toEqual({ status: 'ok', restored: 0, restoredBatches: 0, restoredMovements: 0, skipped: 3, invalid: 0 });
    const database = await getDB();
    expect((await database.getAll('batches')).length).toBe(1);
    expect((await database.getAll('batchMovements')).length).toBe(1);
    expect((await database.getAll('entries')).length).toBe(1);
    expect((await database.getAll('entrySync')).length).toBe(1);
  });
});

it('does not reintroduce a removed record with an existing sync marker', async () => {
  const db = await getDB();
  await db.put('entrySync', { entityId: 'old', operationId: 'removed', revision: 3, state: 'synced' });
  stubFetch({ entries: [serverRecord('old')] });
  expect(await restoreFromServer({ config })).toMatchObject({ restored: 0, skipped: 1 });
  expect(await getEntries()).toEqual([]);
});

it('cancelling while fetching prevents a late server response from writing', async () => {
  const controller = new AbortController();
  stubFetch({ entries: [serverRecord('late')] });
  const result = restoreFromServer({ config, signal: controller.signal });
  controller.abort();
  expect(await result).toMatchObject({ restored: 0 });
  expect(await getEntries()).toEqual([]);
});
