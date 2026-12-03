import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-ignore plain .mjs dev server, no types
import { startMockSyncServer } from '../../server/mock-sync.mjs';

interface MockInstance {
  server: { close: () => void };
  port: number;
  state: {
    entries: Map<string, unknown>;
    batches: Map<string, MockBatchRow>;
    movements: Map<string, unknown>;
    profiles: Map<string, unknown>;
  };
}

interface MockBatchRow {
  batchId: string; revision: number; deleted: boolean;
  createdAt: string; updatedAt: string; payload: Record<string, unknown>;
}

interface Operation {
  operationId: string;
  entityId: string;
  entityType: string;
  kind: string;
  payload: Record<string, unknown>;
  createdAt?: string;
}

let base = '';
let instance: MockInstance;

const operation = (id = 'op-1'): Operation => ({ operationId: id, entityId: 'entity-1', entityType: 'entry', kind: 'create', payload: {} });

async function post(path: string, body: Operation, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': 'init-data', 'Idempotency-Key': body.operationId, ...headers },
    body: JSON.stringify(body)
  });
}

beforeAll(async () => {
  instance = (await startMockSyncServer(0)) as MockInstance;
  base = `http://127.0.0.1:${instance.port}`;
});

afterAll(() => {
  instance.server.close();
});

describe('mock sync server', () => {
  it('accepts an operation with initData and answers with an acknowledgement', async () => {
    const response = await post('/api/sync/operations', operation('op-a'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe('accepted');
    expect(body.revision).toBe(1);
    expect(body.operationId).toBe('op-a');
    expect(typeof body.serverTime).toBe('string');
  });

  it('is idempotent by operation id', async () => {
    const first = await (await post('/api/sync/operations', operation('op-b'))).json();
    const second = await (await post('/api/sync/operations', operation('op-b'))).json();
    expect(second.status).toBe('duplicate');
    expect(second.revision).toBe(first.revision);
  });

  it('rejects a request without initData', async () => {
    const response = await fetch(base + '/api/sync/operations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(operation('op-c'))
    });
    expect(response.status).toBe(401);
  });

  it('serves the forced conflict branch', async () => {
    const response = await post('/api/sync/operations?force=conflict', operation('op-d'));
    const body = await response.json();
    expect(body.status).toBe('conflict');
    expect(body.errorCode).toBe('REVISION_MISMATCH');
  });

  it('serves the forced rejected branch', async () => {
    const body = await (await post('/api/sync/operations?force=rejected', operation('op-e'))).json();
    expect(body.status).toBe('rejected');
  });

  it('reports health', async () => {
    const body = await (await fetch(base + '/api/health')).json();
    expect(body.ok).toBe(true);
  });
});

// Семантика маршрута GET /api/sync/entries — зеркало Edge Function (404/401/порядок/окно).
// Свой инстанс: порядок и offset проверяются на предсказуемой коллекции.
describe('mock sync GET /api/sync/entries (контракт восстановления)', () => {
  let instance: MockInstance;
  let url = '';
  const get = (path: string, initData?: string) =>
    fetch(url + path, { headers: initData ? { 'X-Telegram-Init-Data': initData } : {} });
  // post() модульный — шлёт на base первого describe; здесь нужен свой инстанс.
  const seed = (op: Operation) => fetch(url + '/api/sync/operations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': 'init-data', 'Idempotency-Key': op.operationId },
    body: JSON.stringify(op)
  });
  const createOp = (id: string, occurredAt: string): Operation => ({
    operationId: id, entityId: 'e-' + id, entityType: 'entry', kind: 'create',
    payload: { entryId: 'e-' + id, substanceId: 'meph', methodId: 'oral', amount: { value: 1, unit: 'мг' }, occurredAt, alone: true }
  });

  beforeAll(async () => {
    instance = (await startMockSyncServer(0)) as MockInstance;
    url = `http://127.0.0.1:${instance.port}`;
    await seed(createOp('late', '2026-11-02T00:00:00.000Z'));
    await seed(createOp('early', '2026-11-01T00:00:00.000Z'));
  });
  afterAll(() => instance.server.close());

  it('404 ROUTE_NOT_FOUND на неизвестный путь', async () => {
    const response = await get('/api/sync/typo');
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe('ROUTE_NOT_FOUND');
  });

  it('401 MISSING_INIT_DATA без initData', async () => {
    const response = await get('/api/sync/entries');
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe('MISSING_INIT_DATA');
  });

  it('401 BAD_SIGNATURE на подделанный initData', async () => {
    const response = await get('/api/sync/entries', 'hash=deadbeef');
    expect(response.status).toBe(401);
    expect((await response.json()).error).toBe('BAD_SIGNATURE');
  });

  it('отдаёт по occurredAt со стабильным вторичным ключом и окном offset/limit', async () => {
    const full = await (await get('/api/sync/entries', 'dev-init-data')).json();
    expect(full.entries.map((e: { entryId: string }) => e.entryId)).toEqual(['e-early', 'e-late']);
    const window = await (await get('/api/sync/entries?offset=1&limit=1', 'dev-init-data')).json();
    expect(window.entries.map((e: { entryId: string }) => e.entryId)).toEqual(['e-late']);
  });

  it('пинг на корне отвечает активностью', async () => {
    const body = await (await get('/')).json();
    expect(body.status).toBe('ok');
    expect(typeof body.operations).toBe('number');
  });
});

// Партии и движения: мок обязан совпадать с Edge Function (okна offset/limit, кап 500,
// порядок created_at+pk, tombstone у batches, append-only у batch-movements).
describe('mock sync GET /api/sync/batches + /api/sync/batch-movements (зеркало функции)', () => {
  let instance: MockInstance;
  let url = '';
  const get = (path: string, initData?: string) =>
    fetch(url + path, { headers: initData ? { 'X-Telegram-Init-Data': initData } : {} });
  const seed = (op: Operation) => fetch(url + '/api/sync/operations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Telegram-Init-Data': 'init-data', 'Idempotency-Key': op.operationId },
    body: JSON.stringify(op)
  });
  const batchOp = (id: string, createdAt: string, kind = 'create'): Operation => ({
    operationId: `op-b-${kind}-${id}`, entityId: id, entityType: 'batch', kind,
    payload: { batchId: id, substanceId: 'meph', name: id, totalWeight: 100, solutionVolume: 5, concentration: 20 },
    createdAt
  });
  const movementOp = (id: string, batchId: string, createdAt: string, deltaMassMg: number, operationSuffix = 'create'): Operation => ({
    operationId: `op-mv-${operationSuffix}-${id}`, entityId: id, entityType: 'batch-movement', kind: 'create',
    payload: { batchId, entryId: `e-${id}`, kind: 'consume', deltaMassMg, deltaVolumeMl: deltaMassMg / 20 },
    createdAt
  });

  beforeAll(async () => {
    instance = (await startMockSyncServer(0)) as MockInstance;
    url = `http://127.0.0.1:${instance.port}`;
    await seed(batchOp('b-late', '2026-10-02T00:00:00.000Z'));
    await seed(batchOp('b-early', '2026-10-01T00:00:00.000Z'));
    await seed(batchOp('b-gone', '2026-10-01T12:00:00.000Z'));
    await seed(batchOp('b-gone', '2026-10-01T12:00:00.000Z', 'delete'));
    await seed(movementOp('m-2', 'b-early', '2026-11-02T00:00:00.000Z', -20));
    await seed(movementOp('m-1', 'b-early', '2026-11-01T00:00:00.000Z', -10));
  });
  afterAll(() => instance.server.close());

  it('401 MISSING_INIT_DATA без initData (оба маршрута)', async () => {
    for (const path of ['/api/sync/batches', '/api/sync/batch-movements']) {
      expect((await get(path)).status).toBe(401);
    }
  });

  it('batches: порядок created_at+batchId, tombstone остаётся в выдаче с deleted:true', async () => {
    const body = await (await get('/api/sync/batches', 'dev-init-data')).json();
    expect(body.batches.map((b: MockBatchRow) => b.batchId)).toEqual(['b-early', 'b-gone', 'b-late']);
    const gone = body.batches.find((b: MockBatchRow) => b.batchId === 'b-gone');
    expect(gone.deleted).toBe(true);
    expect(gone.createdAt).toBe('2026-10-01T12:00:00.000Z');
  });

  it('update партии заменяет payload без merge — нормализация только у entry (как в функции)', async () => {
    await seed({ ...batchOp('b-early', '2026-10-01T00:00:00.000Z', 'update'), payload: { name: 'renamed' } });
    const body = await (await get('/api/sync/batches', 'dev-init-data')).json();
    const early = body.batches.find((b: MockBatchRow) => b.batchId === 'b-early');
    expect(early.payload).toEqual({ name: 'renamed' });
    expect(early.deleted).toBe(false);
  });

  it('окно offset/limit и кап 500 — как handleDump', async () => {
    for (let i = 0; i < 600; i += 1) {
      instance.state.batches.set(`big-${i}`, {
        batchId: `big-${i}`, revision: 1, deleted: false,
        createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 0, i)).toISOString(),
        updatedAt: '2026-01-01T00:00:00.000Z', payload: { batchId: `big-${i}` }
      });
    }
    const full = await (await get('/api/sync/batches', 'dev-init-data')).json();
    expect(full.batches.length).toBe(500); // кап без limit
    const clamped = await (await get('/api/sync/batches?limit=99999', 'dev-init-data')).json();
    expect(clamped.batches.length).toBe(500);
    // big-* идут первыми (createdAt 2026-01-01 < октября), за ними — три засеянные партии.
    const window = await (await get('/api/sync/batches?offset=600&limit=1', 'dev-init-data')).json();
    expect(window.batches.map((b: MockBatchRow) => b.batchId)).toEqual(['b-early']);
    const tail = await (await get('/api/sync/batches?offset=601&limit=10', 'dev-init-data')).json();
    expect(tail.batches.map((b: MockBatchRow) => b.batchId)).toEqual(['b-gone', 'b-late']);
  });

  it('batch-movements: append-only форма (без deleted/updatedAt), порядок createdAt+movementId', async () => {
    const body = await (await get('/api/sync/batch-movements', 'dev-init-data')).json();
    expect(body.batchMovements.map((m: { movementId: string }) => m.movementId)).toEqual(['m-1', 'm-2']);
    const m1 = body.batchMovements[0];
    expect(Object.keys(m1).sort()).toEqual(['batchId', 'createdAt', 'deltaMassMg', 'deltaVolumeMl', 'entryId', 'kind', 'movementId', 'operationId', 'revision']);
    expect(m1).toMatchObject({ batchId: 'b-early', entryId: 'e-m-1', kind: 'consume', deltaMassMg: -10, revision: 1 });
  });

  it('повторный create движения → conflict ALREADY_EXISTS (PK movement_id)', async () => {
    const response = await seed(movementOp('m-1', 'b-early', '2026-11-01T00:00:00.000Z', -10, 'dup'));
    const body = await response.json();
    expect(body.status).toBe('conflict');
    expect(body.errorCode).toBe('ALREADY_EXISTS');
    const after = await (await get('/api/sync/batch-movements', 'dev-init-data')).json();
    expect(after.batchMovements.length).toBe(2);
  });

  it('проекция разделена: партии и движения не попадают в выдачу entries', async () => {
    const body = await (await get('/api/sync/entries', 'dev-init-data')).json();
    const ids = body.entries.map((e: { entryId: string }) => e.entryId);
    expect(ids).not.toContain('b-early');
    expect(ids).not.toContain('m-1');
  });
});
