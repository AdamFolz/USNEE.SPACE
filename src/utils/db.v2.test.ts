import { openDB } from 'idb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Batch } from '../types';
import { acknowledgeOutboxOperation, closeDB, createEntryTransaction, deleteEntry, discardBlockedOutboxOperations, failOutboxOperation, getBatchMovements, getDB, getDueOutboxOperations, getEntries, getEntrySync, getOutboxOperations, resumeBlockedOutboxOperation, reverseEntryTransaction, updateEntryDetailsTransaction } from './db';
import { prepareRecordCommand } from '../services/recordPersistence';

const batch: Batch = { id: 'b1', substanceId: 'meph', name: '№014', totalWeight: 400, weightUnit: 'мг', solutionVolume: 20, volumeUnit: 'мл', concentration: 20, createdAt: 1, active: true, remaining: 260 };

async function reset() {
  closeDB();
  await new Promise<void>((resolve, reject) => {
    // Retry: a pending transaction from the previous test can briefly hold the
    // connection open; an immediate deleteDatabase then gets stuck "blocked".
    const tryDelete = (attempt: number): void => {
      const request = indexedDB.deleteDatabase('usnee-db');
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => { if (attempt >= 20) reject(new Error('blocked')); else setTimeout(() => tryDelete(attempt + 1), 25); };
    };
    tryDelete(0);
  });
}

beforeEach(reset);
afterEach(() => closeDB());

describe('IndexedDB v2 persistence', () => {
  it('creates all v2 stores and indexes', async () => {
    const db = await getDB();
    expect([...db.objectStoreNames]).toEqual(expect.arrayContaining(['entries', 'batches', 'outbox', 'batchMovements', 'entrySync']));
    const tx = db.transaction(['outbox', 'batchMovements', 'entrySync']);
    expect([...tx.objectStore('outbox').indexNames]).toContain('by-entity-id');
    expect([...tx.objectStore('batchMovements').indexNames]).toContain('by-operation-id');
  });

  it('upgrades v1 without losing legacy entries and batches', async () => {
    const legacy = await openDB('usnee-db', 1, { upgrade(db) { const entries = db.createObjectStore('entries', { keyPath: 'id' }); entries.createIndex('by-timestamp', 'timestamp'); entries.createIndex('by-substance', 'substanceId'); db.createObjectStore('batches', { keyPath: 'id' }); for (const name of ['sleep','mood','food','water','nors']) db.createObjectStore(name, { keyPath: 'id' }); } });
    await legacy.put('entries', { id: 'legacy', substanceId: 'meph', methodId: 'inject', timestamp: 1, dose: 1, doseUnit: 'мл', methodDetails: {}, alone: true, createdAt: 1, updatedAt: 1 });
    await legacy.put('batches', batch); legacy.close();
    const db = await getDB();
    expect(await db.get('entries', 'legacy')).toBeTruthy();
    expect(await db.get('batches', 'b1')).toEqual(batch);
    expect(db.objectStoreNames.contains('outbox')).toBe(true);
  });

  it('atomically writes entry, movement, batch projection, outbox and sync metadata', async () => {
    const db = await getDB(); await db.put('batches', batch);
    const command = prepareRecordCommand({ substanceId: 'meph', substanceName: 'Мефедрон', methodId: 'inject', methodName: 'Инъекция', amountInput: '1', amountUnit: 'мл', occurredAt: Date.now(), alone: true, batchId: 'b1' }, batch, { entryId: 'e1', operationId: 'o1', movementId: 'm1' });
    expect(await createEntryTransaction(command)).toBe('created');
    expect((await getEntries()).map((item) => item.id)).toContain('e1');
    expect((await getOutboxOperations()).map((item) => item.operationId)).toContain('o1');
    expect((await getEntrySync('e1'))?.state).toBe('pending');
    expect((await getBatchMovements('b1'))[0].deltaMassMg).toBe(-20);
    expect((await db.get('batches', 'b1'))?.remaining).toBe(240);
    expect(await createEntryTransaction(command)).toBe('duplicate');
  });

  it('rolls back when batch balance changed', async () => {
    const db = await getDB(); await db.put('batches', batch);
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'inject', amountInput: '1', amountUnit: 'мл', occurredAt: Date.now(), alone: true, batchId: 'b1' }, batch, { entryId: 'e1', operationId: 'o1', movementId: 'm1' });
    await db.put('batches', { ...batch, remaining: 200 });
    await expect(createEntryTransaction(command)).rejects.toThrow('BATCH_CHANGED');
    expect(await db.get('entries', 'e1')).toBeUndefined();
    expect(await db.get('outbox', 'o1')).toBeUndefined();
  });

  it('atomically updates safe entry details and queues an update', async () => {
    const db = await getDB();
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    const updated = await updateEntryDetailsTransaction('e1', 1000, '  note  ');
    expect(updated.timestamp).toBe(1000);
    expect(updated.notes).toBe('note');
    expect((await db.get('entrySync', 'e1'))?.state).toBe('pending');
    expect((await db.get('entrySync', 'e1'))?.createOperationId).toBe('o1');
    expect((await db.getAll('outbox')).some((operation) => operation.kind === 'update')).toBe(true);
  });

  it('creates idempotent reversal and restores batch projection', async () => {
    const db = await getDB(); await db.put('batches', batch);
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'inject', amountInput: '1', amountUnit: 'мл', occurredAt: Date.now(), alone: true, batchId: 'b1' }, batch, { entryId: 'e1', operationId: 'o1', movementId: 'm1' });
    await createEntryTransaction(command);
    const reverse = { entryId: 'e1', reverseOperation: { operationId: 'r1', entityId: 'e1', entityType: 'entry' as const, kind: 'reverse' as const, baseRevision: 0, payload: {}, createdAt: new Date().toISOString(), attempts: 0 }, reverseMovement: { ...command.movement!, id: 'rm1', operationId: 'r1', kind: 'reverse' as const, reversesMovementId: 'm1', deltaMassMg: 20, deltaVolumeMl: 1 } };
    expect(await reverseEntryTransaction(reverse)).toBe('reversed');
    expect((await db.get('batches', 'b1'))?.remaining).toBe(260);
    expect((await db.get('entries', 'e1'))?.reversedAt).toEqual(expect.any(Number));
    expect((await getEntries()).find((entry) => entry.id === 'e1')).toBeUndefined();
    expect(await reverseEntryTransaction(reverse)).toBe('duplicate');
  });

  it('acknowledges accepted operations and removes them from outbox', async () => {
    const db = await getDB();
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    await acknowledgeOutboxOperation({ operationId: 'o1', entityId: 'e1', status: 'accepted', revision: 1, serverTime: '2026-08-06T00:00:00.000Z' });
    expect(await db.get('outbox', 'o1')).toBeUndefined();
    expect(await getEntrySync('e1')).toMatchObject({ state: 'synced', revision: 1, lastSyncedAt: '2026-08-06T00:00:00.000Z' });
  });

  it('retains rejected operations and blocks later operations for the same entry', async () => {
    const db = await getDB();
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    await updateEntryDetailsTransaction('e1', 1000, 'note');
    await acknowledgeOutboxOperation({ operationId: 'o1', entityId: 'e1', status: 'rejected', serverTime: '2026-08-06T00:00:00.000Z', errorCode: 'VALIDATION' });
    expect(await db.get('outbox', 'o1')).toMatchObject({ lastErrorCode: 'VALIDATION', blocked: { errorCode: 'VALIDATION' }, nextAttemptAt: undefined });
    // state на entrySync остаётся 'pending' (queued следующая операция), blocked-флаг живёт на outbox-операции и держит очередь головы сущности.
    expect(await getEntrySync('e1')).toMatchObject({ state: 'pending' });
    expect(await getDueOutboxOperations('2026-08-07T00:00:00.000Z')).toEqual([]);
  });

  it('queues delete as an outbox operation in the same transaction', async () => {
    const db = await getDB();
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    await acknowledgeOutboxOperation({ operationId: 'o1', entityId: 'e1', status: 'accepted', revision: 3, serverTime: '2026-08-06T00:00:00.000Z' });
    await deleteEntry('e1');
    expect(await db.get('entries', 'e1')).toBeUndefined();
    const ops = await getOutboxOperations();
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ entityId: 'e1', entityType: 'entry', kind: 'delete', baseRevision: 3 });
    expect(await getEntrySync('e1')).toMatchObject({ state: 'pending', revision: 3 });
    expect(await getDueOutboxOperations(new Date().toISOString())).toHaveLength(1);
  });

  it('resumeBlockedOutboxOperation returns the operation to the due queue', async () => {
    const db = await getDB();
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    await updateEntryDetailsTransaction('e1', 1000);
    await acknowledgeOutboxOperation({ operationId: 'o1', entityId: 'e1', status: 'conflict', revision: 7, serverTime: '2026-08-06T00:00:00.000Z', errorCode: 'STALE_REVISION' });
    expect(await getDueOutboxOperations(new Date().toISOString())).toEqual([]);
    expect(await resumeBlockedOutboxOperation('o1')).toBe(true);
    expect(await db.get('outbox', 'o1')).toMatchObject({ blocked: undefined });
    expect(await getDueOutboxOperations(new Date().toISOString())).toHaveLength(1);
    expect(await getEntrySync('e1')).toMatchObject({ state: 'pending' });
  });

  it('discardBlockedOutboxOperations drops the ops and marks the entry local-only', async () => {
    const db = await getDB();
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    await updateEntryDetailsTransaction('e1', 1000);
    await acknowledgeOutboxOperation({ operationId: 'o1', entityId: 'e1', status: 'rejected', serverTime: '2026-08-06T00:00:00.000Z', errorCode: 'OWNERSHIP' });
    await discardBlockedOutboxOperations('entry', 'e1');
    expect(await getOutboxOperations()).toEqual([]);
    expect(await db.get('entries', 'e1')).toBeTruthy();
    expect(await getEntrySync('e1')).toMatchObject({ state: 'local-only', errorCode: undefined });
  });

  it('discardBlockedOutboxOperations ставит divergedAt при серверной копии', async () => {
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    // Серверная копия есть (первая операция принята с ревизией 5).
    await acknowledgeOutboxOperation({ operationId: 'o1', entityId: 'e1', status: 'accepted', revision: 5, serverTime: '2026-08-06T00:00:00.000Z' });
    // Следующая правка отклонена сервером — операция блокируется.
    await updateEntryDetailsTransaction('e1', Date.now() - 1000);
    const blocked = (await getOutboxOperations())[0];
    await acknowledgeOutboxOperation({ operationId: blocked.operationId, entityId: 'e1', status: 'rejected', serverTime: '2026-08-06T00:01:00.000Z', errorCode: 'OWNERSHIP' });
    await discardBlockedOutboxOperations('entry', 'e1');
    expect(await getOutboxOperations()).toEqual([]);
    expect(await getEntrySync('e1')).toMatchObject({ state: 'local-only', errorCode: undefined });
    // Сервер хранит revision 5, локально ушла вперёд и не дошла — расхождение зафиксировано.
    expect((await getEntrySync('e1'))?.divergedAt).toBeTruthy();
  });

  it('backs off failed operations without deleting local data', async () => {
    const db = await getDB();
    const command = prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10', amountUnit: 'мг', occurredAt: Date.now(), alone: true }, null, { entryId: 'e1', operationId: 'o1' });
    await createEntryTransaction(command);
    await failOutboxOperation('o1', 'NETWORK_ERROR', '2026-08-07T00:00:00.000Z');
    expect(await db.get('entries', 'e1')).toBeTruthy();
    expect(await db.get('outbox', 'o1')).toMatchObject({ attempts: 1, lastErrorCode: 'NETWORK_ERROR' });
    expect(await getEntrySync('e1')).toMatchObject({ state: 'failed', errorCode: 'NETWORK_ERROR' });
  });
});

describe('journal corrections', () => {
  const facts = { amount: '2,5', unit: 'г', substance: 'custom', name: 'Тест' };
  const make = () => prepareRecordCommand({ substanceId: 'meph', methodId: 'oral', amountInput: '10',
    amountUnit: 'мг', occurredAt: 1234789, alone: true, siteId: 'old', notes: '  original  ' });
  it('updates one ID and one outbox operation, preserving metadata and rejecting stale retries', async () => {
    const command = make();
    await createEntryTransaction(command);
    const { id, timestamp, updatedAt, createdAt, notes } = command.entry;
    const save = () => updateEntryDetailsTransaction(id, timestamp, notes, { facts, expectedUpdatedAt: updatedAt });
    await save();
    await expect(save()).rejects.toThrow('EDIT_STALE');
    expect(await getEntries()).toEqual([expect.objectContaining({id, timestamp, createdAt, siteId:'old',
      notes, dose:2.5, doseUnit:'г', substanceId:'custom', substanceName:'Тест'})]);
    expect((await getOutboxOperations()).filter(o=>o.kind==='update')).toEqual([expect.objectContaining({
      entityId:id,payload:expect.objectContaining({amount:{value:2.5,unit:'г',calculatedMassMg:2500},substanceName:'Тест'})
    })]);
  });
  it('rejects invalid input without touching the entry or queue', async () => {
    const command = make();
    await createEntryTransaction(command);
    const { id, timestamp, updatedAt } = command.entry;
    await expect(updateEntryDetailsTransaction(id,timestamp,'new',{facts:{...facts,amount:'1,2.4'},expectedUpdatedAt:updatedAt})).rejects.toThrow('EDIT_AMOUNT');
    expect(await getEntries()).toEqual([command.entry]);
    expect(await getOutboxOperations()).toHaveLength(1);
  });
});

it('does not silently alter the ledger of an entry linked to a batch', async () => {
  const db=await getDB();
  await db.put('batches',batch);
  const c=prepareRecordCommand({substanceId:'meph',methodId:'inject',amountInput:'1',amountUnit:'мл',
    occurredAt:1234567,alone:true,batchId:batch.id},batch);
  await createEntryTransaction(c);
  const before=await db.get('batches',batch.id);
  const change={facts:{amount:'2',unit:'мл',substance:'meph',name:''},expectedUpdatedAt:c.entry.updatedAt};
  await expect(updateEntryDetailsTransaction(c.entry.id,1234567,'note',change)).rejects.toThrow('EDIT_BATCH');
  expect(await db.get('batches',batch.id)).toEqual(before);
  expect(await getEntries()).toEqual([c.entry]);
  expect(await getOutboxOperations()).toHaveLength(1);
  const movements = await getBatchMovements(batch.id);
  const unchangedFacts = {...change.facts, amount: String(c.entry.dose)};
  const update = () => updateEntryDetailsTransaction(c.entry.id, 1234568, 'corrected', {
    facts: unchangedFacts, expectedUpdatedAt: c.entry.updatedAt
  });
  expect(await update()).toMatchObject({id: c.entry.id, batchId: batch.id, notes: 'corrected'});
  await expect(update()).rejects.toThrow('EDIT_STALE');
  expect(await db.get('batches', batch.id)).toEqual(before);
  expect(await getBatchMovements(batch.id)).toEqual(movements);
  expect(await getEntries()).toHaveLength(1);
  expect(await getOutboxOperations()).toHaveLength(2);
});

describe('linked journal metadata integrity', () => {
  const facts = { amount: '1', unit: 'шт', substance: 'demo', name: '' };
  const entry = { id: 'linked-demo', substanceId: 'demo', methodId: 'demo', timestamp: 1000,
    dose: 1, doseUnit: 'шт', methodDetails: {}, alone: true, createdAt: 1000, updatedAt: 1000,
    notes: 'original note' };
  const history = { entityId: entry.id, operationId: 'old-op', createOperationId: 'original-op',
    state: 'local-only' as const, revision: 4, lastSyncedAt: '2026-01-01T00:00:00.000Z',
    batchLostAt: '2026-01-02T00:00:00.000Z', divergedAt: '2026-01-03T00:00:00.000Z' };

  it('retains the lost-link and divergence markers across a safe edit and acknowledgement', async () => {
    const db = await getDB();
    await db.put('entries', entry);
    await db.put('entrySync', history);
    const updated = await updateEntryDetailsTransaction(entry.id, 2000, 'new note', {facts, expectedUpdatedAt: 1000});
    expect(updated).toMatchObject({id: entry.id, createdAt: 1000, timestamp: 2000});
    expect(await getEntrySync(entry.id)).toMatchObject({...history, state: 'pending', operationId: expect.any(String)});
    const [operation] = await getOutboxOperations();
    await acknowledgeOutboxOperation({operationId: operation.operationId, entityId: entry.id,
      status: 'accepted', revision: 5, serverTime: '2026-01-04T00:00:00.000Z'});
    expect(await getEntrySync(entry.id)).toMatchObject({batchLostAt: history.batchLostAt, revision: 5, divergedAt: undefined});
    expect(await getEntries()).toHaveLength(1);
  });

  it('rejects alterations to recorded facts when the original link is unavailable', async () => {
    const db = await getDB();
    await db.put('entries', entry);
    await db.put('entrySync', history);
    await expect(updateEntryDetailsTransaction(entry.id, 2000, 'new note', {
      facts: {...facts, amount: '3'}, expectedUpdatedAt: 1000
    })).rejects.toThrow('EDIT_BATCH');
    expect(await db.get('entries', entry.id)).toEqual(entry);
    expect(await getEntrySync(entry.id)).toEqual(history);
    expect(await getOutboxOperations()).toEqual([]);
    expect(await db.getAll('batchMovements')).toEqual([]);
  });

  it('clears notes in the serialized operation and preserves omitted notes on a time-only edit', async () => {
    const db = await getDB();
    await db.put('entries', entry);
    await db.put('entrySync', history);
    const timestampOnly = await updateEntryDetailsTransaction(entry.id, 2000);
    expect(timestampOnly.notes).toBe(entry.notes);
    const cleared = await updateEntryDetailsTransaction(entry.id, 3000, '  ');
    expect(cleared.notes).toBeUndefined();
    const ops = (await getOutboxOperations()).sort((a,b) => a.createdAt.localeCompare(b.createdAt));
    expect(JSON.parse(JSON.stringify(ops[0].payload))).toHaveProperty('notes', entry.notes);
    expect(JSON.parse(JSON.stringify(ops[1].payload))).toHaveProperty('notes', '');
  });
});
