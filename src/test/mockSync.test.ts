import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-ignore plain .mjs dev server, no types
import { startMockSyncServer } from '../../server/mock-sync.mjs';

interface MockInstance {
  server: { close: () => void };
  port: number;
}

interface Operation {
  operationId: string;
  entityId: string;
  entityType: string;
  kind: string;
  payload: Record<string, unknown>;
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
