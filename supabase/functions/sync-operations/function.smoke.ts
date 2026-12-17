// Deno smoke: real migration in an ephemeral database, mocked HTTP transport.
// deno run --allow-env --allow-read supabase/functions/sync-operations/function.smoke.ts
import { PGlite } from 'npm:@electric-sql/pglite@0.6.3';
const sql = new PGlite();
await sql.exec('create role anon; create role authenticated; create role service_role;');
for (const name of ['0001_sync_schema', '0002_init_data_replay', '0003_atomic_sync']) {
  await sql.exec((await Deno.readTextFile(new URL(`../../migrations/${name}.sql`, import.meta.url))).replace(/^\uFEFF/, ""));
}
Deno.env.set('USNEE_FUNCTION_TEST', '1');
Deno.env.set('SUPABASE_URL', 'http://local.test');
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'service-role-key');
const TOKEN = '8200782943:TEST-token_local-only';
Deno.env.set('TELEGRAM_BOT_TOKEN', TOKEN);

const { route } = await import('./index.ts');

// --- мини-PostgREST ---------------------------------------------------------
type Row = Record<string, any>;
const TABLE_NAMES = ['sync_operations', 'entries', 'batches', 'batch_movements', 'profiles', 'init_data_hashes'] as const;
let tables: Record<string, Row[]> = {} as Record<string, Row[]>;
let missingTables = new Set<string>();

async function resetTables() {
  await sql.exec("truncate sync_operations, entries, batches, batch_movements, profiles");
  tables = {};
  for (const name of TABLE_NAMES) tables[name] = [];
  missingTables = new Set();
}
await resetTables();

const valueAt = (row: Row, column: string): unknown => {
  if (column.includes('->>')) {
    const [jsonColumn, key] = column.split('->>');
    return (row[jsonColumn] as Record<string, unknown> | undefined)?.[key];
  }
  return row[column];
};

function installFakePostgrest() {
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof Request ? input.url : input.toString());
    const table = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
    const method = String(init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers ?? {});
    if (table === 'apply_sync_operation' && method === 'POST') {
      const { p_owner, p_op } = JSON.parse(String(init.body));
      const result = await sql.query<{ack: Row}>('select apply_sync_operation($1,$2) ack', [p_owner, JSON.stringify(p_op)]);
      for (const name of TABLE_NAMES) {
        if (name !== 'init_data_hashes') tables[name] = (await sql.query<Row>(`select * from ${name}`)).rows.map(row =>
          ({ ...row, user_id: Number(row.user_id), received_at: row.received_at?.toISOString() }));
      }
      return reply(200, result.rows[0].ack, headers);
    }
    if (!tables[table] || missingTables.has(table)) {
      return reply(404, { code: '42P01', message: `relation "public.${table}" does not exist`, details: null, hint: null }, headers);
    }

    const filters: Array<{ op: string; column: string; raw: string }> = [];
    for (const [key, raw] of url.searchParams) {
      if (key === 'select' || key === 'order' || key === 'limit' || key === 'offset') continue;
      const dot = raw.indexOf('.');
      if (dot > 0) filters.push({ op: raw.slice(0, dot), column: key, raw: raw.slice(dot + 1) });
    }
    let rows = tables[table].filter((row) => filters.every(({ op, column, raw }) => {
      const value = valueAt(row, column);
      if (op === 'eq') return String(value) === raw;
      if (op === 'gt' || op === 'gte' || op === 'lt') {
        // Числовые колонки и timestamps (ISO) сравниваются по своему типу.
        const numeric = Number(value) as number;
        if (Number.isFinite(numeric) && Number.isFinite(Number(raw))) {
          return op === 'gt' ? numeric > Number(raw) : op === 'gte' ? numeric >= Number(raw) : numeric < Number(raw);
        }
        const left = String(value ?? '');
        return op === 'gt' ? left > raw : op === 'gte' ? left >= raw : left < raw;
      }
      if (op === 'in') return raw.replace(/^\(|\)$/g, '').split(',').map((part) => part.replace(/^"|"$/g, '')).includes(String(value));
      return true;
    }));

    const order = url.searchParams.get('order');
    if (order) {
      const clauses = order.split(',').map((clause) => clause.split('.'));
      rows = rows.slice().sort((left, right) => {
        for (const [column, direction] of clauses) {
          const a = valueAt(left, column);
          const b = valueAt(right, column);
          if (a === b) continue;
          const order_ = String(a ?? '') < String(b ?? '') ? -1 : 1;
          return direction === 'desc' ? -order_ : order_;
        }
        return 0;
      });
    }

    const total = rows.length;
    // postgrest-js отдаёт окно URL-параметрами offset/limit (заголовком Range — только head-запросы).
    let from = Number(url.searchParams.get('offset') ?? 0) || 0;
    let to = url.searchParams.has('limit') ? from + (Number(url.searchParams.get('limit')) || 1) - 1 : total - 1;
    const headerRange = headers.get('range');
    if (headerRange) {
      const [rawFrom, rawTo] = headerRange.replace('items=', '').split('-');
      from = Number(rawFrom || 0);
      to = rawTo === undefined || rawTo === '' ? total - 1 : Number(rawTo);
    }
    const page = rows.slice(from, to + 1);

    const select = url.searchParams.get('select') ?? '';
    const projection = select && select !== '*'
      ? page.map((row) => Object.fromEntries(select.split(',').map((name) => [name.trim(), valueAt(row, name.trim())])))
      : page;

    const wantsObject = (headers.get('accept') ?? '').includes('vnd.pgrst.object');

    if (method === 'HEAD') {
      return reply(200, null, headers, { 'content-range': `${from}-${Math.max(to, 0)}/${total}` });
    }
    if (method === 'POST') {
      const body = projectionFromBody(init.body);
      for (const row of body) {
        if (table === 'sync_operations' && tables.sync_operations.some((item) => item.operation_id === row.operation_id)) {
          return reply(409, { code: '23505', message: 'duplicate key value violates unique constraint "sync_operations_pkey"' }, headers);
        }
        if (table === 'batch_movements' && !tables.sync_operations.some((item) => item.operation_id === row.operation_id)) {
          return reply(400, { code: '23503', message: 'insert violates FK sync_operations (operation_id)' }, headers);
        }
        tables[table].push({ ...defaultsFor(table), ...row });
      }
      return reply(201, null, headers);
    }
    if (method === 'PATCH') {
      const patch = projectionFromBody(init.body)[0] ?? {};
      for (const row of page) Object.assign(row, patch);
      return reply(204, null, headers);
    }
    if (method === 'DELETE') {
      tables[table] = tables[table].filter((row) => !page.includes(row));
      return reply(204, null, headers);
    }

    if (wantsObject) {
      if (page.length !== 1) return reply(406, { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, headers);
      return reply(200, projection[0], headers);
    }
    return reply(200, projection, headers, { 'content-range': `${from}-${Math.max(to, 0)}/${total}` });
  }) as typeof fetch;
}

function projectionFromBody(body: BodyInit | null | undefined): Row[] {
  const parsed = body ? JSON.parse(String(body)) : [];
  return Array.isArray(parsed) ? parsed : [parsed];
}

// Дефолты колонок как в 0001_sync_schema.sql (у batch_movements updated_at нет).
function defaultsFor(table: string): Row {
  const now = new Date().toISOString();
  if (table === 'sync_operations') return { received_at: now, status: 'accepted' };
  if (table === 'batch_movements') return { created_at: now };
  if (table === 'profiles') return { updated_at: now };
  if (table === 'init_data_hashes') return { first_seen_at: now, last_seen_at: now };
  return { created_at: now, updated_at: now, deleted: false };
}

function reply(status: number, body: unknown, headers: Headers, extra: Record<string, string> = {}) {
  const isObject = (headers.get('accept') ?? '').includes('vnd.pgrst.object');
  const payload = body === null ? null : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: { 'content-type': isObject ? 'application/vnd.pgrst.object+json' : 'application/json', ...extra },
  });
}

installFakePostgrest();

// --- helpers -----------------------------------------------------------------
const encoder = new TextEncoder();
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function sign(pairs: Array<[string, string]>, token = TOKEN): Promise<string> {
  const checkString = pairs.slice()
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`).join('\n');
  const key = await crypto.subtle.importKey('raw', encoder.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const secret = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(token)));
  const secretKey = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', secretKey, encoder.encode(checkString))));
}

async function initData(userId = 4242, ageSeconds = 0, token = TOKEN): Promise<string> {
  const pairs: Array<[string, string]> = [
    ['auth_date', String(Math.floor(Date.now() / 1000) - ageSeconds)],
    ['query_id', 'AAHlocal'],
    ['user', JSON.stringify({ id: userId, first_name: 'Тест' })],
  ];
  pairs.push(['hash', await sign(pairs, token)]);
  const params = new URLSearchParams();
  for (const [key, value] of pairs) params.append(key, value);
  return params.toString();
}

const request = (path: string, options: { method?: string; initData?: string | null; body?: unknown; prefix?: string } = {}) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.initData !== null) headers['X-Telegram-Init-Data'] = options.initData ?? '';
  // Путь как в дашборде: функция живёт под /functions/v1/<name>, маршрут — после него.
  // prefix подменяется в тестах: прод 17.12.2026 отдавал путь с 'sync-operations', но без '/functions/v1'.
  return route(new Request(`https://ref.supabase.co${options.prefix ?? '/functions/v1/sync-operations'}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  }));
};

const operation = (id: string, overrides: Record<string, unknown> = {}): Row => ({
  operationId: id, entityId: (overrides.entityId as string) ?? `e-${id}`, entityType: 'entry', kind: 'create',
  baseRevision: 0, payload: { entryId: (overrides.entityId as string) ?? `e-${id}`, substanceId: 'meph', methodId: 'inject', amount: { value: 1, unit: 'мл' }, occurredAt: '2026-12-01T10:00:00.000Z', alone: true },
  createdAt: '2026-12-01T10:00:01.000Z', attempts: 0, ...overrides,
});

let failures = 0;
function check(name: string, condition: boolean, detail = '') {
  if (condition) return console.log(`  ok  ${name}`);
  failures += 1;
  console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
}

async function response(path: string, options?: Parameters<typeof request>[1]) {
  const res = await request(path, options);
  const text = await res.text();
  let body: Row = {};
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  return { status: res.status, body };
}

async function main() {
  // 1. Широкий GET-пинг как на проде: любой путь, без auth, 200 {status:ok, operations:N}.
  for (const path of ['/', '/operations', '/api/sync/typo']) {
    const ping = await response(path);
    check(`GET ${path} → пинг без auth`, ping.status === 200 && ping.body.status === 'ok' && typeof ping.body.operations === 'number', JSON.stringify(ping.body));
  }
  check('OPTIONS → 200', (await request('/', { method: 'OPTIONS' })).status === 200);
  const postWrongPath = await response('/api/sync/typo', { method: 'POST', initData: await initData(), body: operation('p1') });
  check('POST на неизвестный путь → 404 NOT_FOUND', postWrongPath.status === 404 && postWrongPath.body.error === 'NOT_FOUND', JSON.stringify(postWrongPath.body));
  for (const method of ['PUT', 'DELETE', 'PATCH']) {
    const res = await response('/api/sync/operations', { method, body: {} });
    check(`${method} → 405 METHOD_NOT_ALLOWED`, res.status === 405 && res.body.error === 'METHOD_NOT_ALLOWED', JSON.stringify(res.body));
  }

  // 2. POST без подписи: 401, но в ack-форме (клиент обязан увидеть operationId/entityId/serverTime).
  const account = await response('/api/account?userId=999', { initData: await initData(11) });
  check('account uses the signed Telegram id only', account.status === 200 && account.body.telegramId === '11');
  const otherAccount = await response('/api/account', { initData: await initData(22) });
  check('accounts stay distinct', otherAccount.body.telegramId === '22');
  for (const raw of [null, 'garbage', await initData(11, 4000)]) {
    const invalid = await response('/api/account', { initData: raw });
    check('account rejects missing, bad or expired data', invalid.status === 401 && !invalid.body.telegramId);
  }
  await resetTables();
  const unsigned = await response('/api/sync/operations', { method: 'POST', initData: null, body: operation('u1') });
  check('POST без initData → 401 MISSING_INIT_DATA в ack-форме',
    unsigned.status === 401 && unsigned.body.errorCode === 'MISSING_INIT_DATA' && unsigned.body.operationId === 'u1'
    && unsigned.body.entityId === 'e-u1' && typeof unsigned.body.serverTime === 'string', JSON.stringify(unsigned.body));
  const garbage = await response('/api/sync/operations', { method: 'POST', initData: 'garbage', body: operation('u2') });
  check('POST с мусорным initData → 401 BAD_SIGNATURE', garbage.status === 401 && garbage.body.errorCode === 'BAD_SIGNATURE', JSON.stringify(garbage.body));
  const wrongToken = await response('/api/sync/operations', { method: 'POST', initData: await initData(4242, 0, 'other:token'), body: operation('u3') });
  check('POST на чужом токене → 401 BAD_SIGNATURE', wrongToken.status === 401 && wrongToken.body.errorCode === 'BAD_SIGNATURE');

  // 3. TTL: 3600 (было 86400) — час с хвостом просрочен, полчаса живёт.
  const stale = await response('/api/sync/operations', { method: 'POST', initData: await initData(4242, 3601), body: operation('t1') });
  check('initData возрастом 3601 с → 401 EXPIRED_INIT_DATA', stale.status === 401 && stale.body.errorCode === 'EXPIRED_INIT_DATA', JSON.stringify(stale.body));
  const fresh = await response('/api/sync/operations', { method: 'POST', initData: await initData(4242, 1800), body: operation('t2') });
  check('initData возрастом 1800 с → accepted', fresh.status === 200 && fresh.body.status === 'accepted', JSON.stringify(fresh.body));

  // 4. create + идемпотентность + терминальные коды.
  await resetTables();
  const created = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c1') });
  check('create → accepted, revision 1, строки в entries и журнале',
    created.body.status === 'accepted' && created.body.revision === 1
    && tables.entries.length === 1 && tables.sync_operations.length === 1, JSON.stringify(created.body));
  const again = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c1') });
  check('тот же operationId → duplicate с той же revision', again.body.status === 'duplicate' && again.body.revision === 1, JSON.stringify(again.body));
  const wrongOwner = await response('/api/sync/operations', { method: 'POST', initData: await initData(22), body: operation('c1') });
  check('same operation ID cannot confirm another account', wrongOwner.body.errorCode === 'OWNERSHIP');
  const altered = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c1', { payload: {} }) });
  check('same operation ID cannot confirm a different payload', altered.body.errorCode === 'MALFORMED_OPERATION');
  let rolledBack = false;
  try {
    await sql.query('select apply_sync_operation($1,$2)', [22, JSON.stringify(operation('fault', {
      entityType: 'batch-movement', payload: { batchId: 'batch', kind: 'bad' }
    }))]);
  } catch (error) {
    rolledBack = (error as { code?: string }).code === '23514';
  }
  check('invalid movement rolls back the ledger', rolledBack &&
    !(await sql.query("select 1 from sync_operations where operation_id='fault'")).rows.length);
  const otherOp = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c2', { entityId: 'e-c1' }) });
  check('create на существующую сущность → 200 conflict ALREADY_EXISTS',
    otherOp.status === 200 && otherOp.body.status === 'conflict' && otherOp.body.errorCode === 'ALREADY_EXISTS', JSON.stringify(otherOp.body));

  // 5. update нормализует {timestamp, notes} и НЕ затирает остальные поля payload.
  const updated = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c3', {
    entityId: 'e-c1', kind: 'update', baseRevision: 1, payload: { timestamp: '2026-12-02T08:00:00.000Z', notes: 'заметка' },
  }) });
  const payload = tables.entries[0].payload as Row;
  check('update → accepted revision 2', updated.body.status === 'accepted' && updated.body.revision === 2, JSON.stringify(updated.body));
  check('update: timestamp → occurredAt, notes на месте, substanceId/amount сохранены',
    payload.occurredAt === '2026-12-02T08:00:00.000Z' && payload.notes === 'заметка' && payload.timestamp === undefined
    && payload.substanceId === 'meph' && payload.amount !== undefined, JSON.stringify(payload));
  const staleRevision = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c4', {
    entityId: 'e-c1', kind: 'update', baseRevision: 1, payload: { timestamp: '2026-12-02T09:00:00.000Z' },
  }) });
  check('update с устаревшим baseRevision → 200 conflict STALE_REVISION + серверная revision',
    staleRevision.status === 200 && staleRevision.body.status === 'conflict' && staleRevision.body.errorCode === 'STALE_REVISION'
    && staleRevision.body.revision === 2, JSON.stringify(staleRevision.body));
  const missingUpdate = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c5', {
    entityId: 'e-ghost', kind: 'update', baseRevision: 0, payload: { notes: 'x' },
  }) });
  check('update несуществующей сущности → 200 rejected NOT_FOUND',
    missingUpdate.status === 200 && missingUpdate.body.status === 'rejected' && missingUpdate.body.errorCode === 'NOT_FOUND', JSON.stringify(missingUpdate.body));

  // 6. delete → tombstone (физического стирания нет), последующий update → DELETED.
  const deleted = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c6', {
    entityId: 'e-c1', kind: 'delete', baseRevision: 2, payload: {},
  }) });
  check('delete → accepted, deleted=true, строка цела',
    deleted.body.status === 'accepted' && deleted.body.revision === 3 && tables.entries[0].deleted === true && tables.entries[0].payload !== undefined, JSON.stringify(deleted.body));
  const afterDelete = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c7', {
    entityId: 'e-c1', kind: 'update', baseRevision: 3, payload: { notes: 'y' },
  }) });
  check('update по удалённой → 200 conflict DELETED', afterDelete.status === 200 && afterDelete.body.errorCode === 'DELETED', JSON.stringify(afterDelete.body));

  // 7. OWNERSHIP и MALFORMED_OPERATION.
  const foreign = await response('/api/sync/operations', { method: 'POST', initData: await initData(999), body: operation('c8', {
    entityId: 'e-c1', kind: 'update', baseRevision: 3, payload: { notes: 'z' },
  }) });
  check('чужая сущность → 200 rejected OWNERSHIP', foreign.status === 200 && foreign.body.errorCode === 'OWNERSHIP', JSON.stringify(foreign.body));
  const malformed = await response('/api/sync/operations', { method: 'POST', initData: await initData(), body: operation('c9', { entityType: 'unknown' }) });
  check('неизвестный entityType → 200 rejected MALFORMED_OPERATION', malformed.status === 200 && malformed.body.errorCode === 'MALFORMED_OPERATION', JSON.stringify(malformed.body));

  // 8. GET данных: auth обязателен, отдают только своего пользователя, окно offset/limit.
  await resetTables();
  await response('/api/sync/operations', { method: 'POST', initData: await initData(11), body: operation('g1', { entityId: 'own-1', payload: { entryId: 'own-1', substanceId: 'meph', methodId: 'oral', amount: { value: 1, unit: 'мл' }, occurredAt: '2026-12-02T00:00:00.000Z', alone: true } }) });
  await response('/api/sync/operations', { method: 'POST', initData: await initData(11), body: operation('g2', { entityId: 'own-2', payload: { entryId: 'own-2', substanceId: 'meph', methodId: 'oral', amount: { value: 2, unit: 'мл' }, occurredAt: '2026-12-01T00:00:00.000Z', alone: true } }) });
  await response('/api/sync/operations', { method: 'POST', initData: await initData(22), body: operation('g3', { entityId: 'other-1' }) });
  const noAuthEntries = await response('/api/sync/entries');
  check('GET /api/sync/entries без initData → 401 (не пинг!)', noAuthEntries.status === 401 && noAuthEntries.body.error === 'MISSING_INIT_DATA', JSON.stringify(noAuthEntries.body));
  // Прод 17.12.2026: гейтвей отдаёт pathname с 'sync-operations', но без '/functions/v1'.
  // Раньше такой путь проваливался в широкий пинг, и восстановление с сервера получало пустоту.
  for (const prefix of ['/sync-operations', '/functions/v1/sync-operations/functions/v1/sync-operations']) {
    const bare = await response('/api/sync/entries', { prefix });
    check(`GET /api/sync/entries под префиксом ${prefix} → 401 (не пинг!)`, bare.status === 401 && bare.body.error === 'MISSING_INIT_DATA', JSON.stringify(bare.body));
  }
  const entries = await response('/api/sync/entries', { initData: await initData(11) });
  check('GET /api/sync/entries → свои записи по occurredAt',
    entries.status === 200 && Array.isArray(entries.body.entries) && entries.body.entries.map((e: Row) => e.entryId).join() === 'own-2,own-1'
    && entries.body.entries.every((e: Row) => typeof e.updatedAt === 'string'), JSON.stringify(entries.body));
  const windowed = await response('/api/sync/entries?offset=1&limit=1', { initData: await initData(11) });
  check('GET /api/sync/entries окно offset/limit',
    windowed.body.entries?.length === 1 && windowed.body.entries[0].entryId === 'own-1', JSON.stringify(windowed.body));

  // 9. Партии и движения (п.3): generic-роутинг + GET-отдача + FK-порядок журнала.
  const batch = await response('/api/sync/operations', { method: 'POST', initData: await initData(11), body: operation('b1', {
    entityId: 'batch-1', entityType: 'batch', kind: 'create', payload: { id: 'batch-1', substanceId: 'meph', name: '№1', form: 'solution', initialMassMg: 400, initialVolumeMl: 20, concentrationMgMl: 20, status: 'active', revision: 0, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' },
  }) });
  check('batch create → accepted', batch.body.status === 'accepted' && tables.batches.length === 1, JSON.stringify(batch.body));
  const movement = await response('/api/sync/operations', { method: 'POST', initData: await initData(11), body: operation('m1', {
    entityId: 'mv-1', entityType: 'batch-movement', kind: 'create', payload: { batchId: 'batch-1', entryId: 'own-2', kind: 'consume', deltaMassMg: -20, deltaVolumeMl: -1 },
  }) });
  check('batch-movement create → accepted (журнал раньше движения: FK цел)',
    movement.body.status === 'accepted' && tables.batch_movements.length === 1
    && tables.batch_movements[0].operation_id === 'm1' && Number(tables.batch_movements[0].delta_mass_mg) === -20, JSON.stringify(movement.body));
  const batches = await response('/api/sync/batches', { initData: await initData(11) });
  check('GET /api/sync/batches → payload партии', batches.body.batches?.length === 1 && batches.body.batches[0].payload.initialMassMg === 400, JSON.stringify(batches.body.batches));
  const movements = await response('/api/sync/batch-movements', { initData: await initData(11) });
  check('GET /api/sync/batch-movements → разборные колонки',
    movements.body.batchMovements?.length === 1 && movements.body.batchMovements[0].batchId === 'batch-1'
    && movements.body.batchMovements[0].kind === 'consume' && Number(movements.body.batchMovements[0].deltaMassMg) === -20, JSON.stringify(movements.body.batchMovements));
  const movementUpdate = await response('/api/sync/operations', { method: 'POST', initData: await initData(11), body: operation('m2', {
    entityId: 'mv-1', entityType: 'batch-movement', kind: 'update', baseRevision: 1, payload: { batchId: 'batch-1', kind: 'consume' },
  }) });
  check('update движения не падает на несуществующей updated_at-колонке',
    movementUpdate.body.status === 'accepted' && tables.batch_movements[0].revision === 2 && tables.batch_movements[0].updated_at === undefined, JSON.stringify(movementUpdate.body));

  // 10. Rate-limit по user_id без новой таблицы: 20 строк журнала за последнюю секунду → 429.
  const nowIso = new Date().toISOString();
  for (let i = 0; i < 20; i += 1) tables.sync_operations.push({ operation_id: `rl-${i}`, user_id: 11, entity_id: `rl-${i}`, entity_type: 'entry', kind: 'create', base_revision: 0, payload: {}, client_created_at: nowIso, received_at: nowIso, status: 'accepted', revision_out: 1 });
  const limited = await response('/api/sync/operations', { method: 'POST', initData: await initData(11), body: operation('rl-new') });
  check('rate-limit по user_id → 429 RATE_LIMITED в ack-форме',
    limited.status === 429 && limited.body.errorCode === 'RATE_LIMITED' && limited.body.operationId === 'rl-new' && typeof limited.body.serverTime === 'string', JSON.stringify(limited.body));
  const otherUser = await response('/api/sync/operations', { method: 'POST', initData: await initData(22), body: operation('rl-other') });
  check('лимит по user_id, не глобальный: чужой пользователь проходит', otherUser.body.status === 'accepted', JSON.stringify(otherUser.body));

  // 11. Стор реплеев: переиспользование одного initData разрешено, старый невиданный hash — нет.
  await resetTables();
  const firstUse = await response('/api/sync/operations', { method: 'POST', initData: await initData(77), body: operation('r1') });
  const secondUse = await response('/api/sync/operations', { method: 'POST', initData: await initData(77), body: operation('r2') });
  check('тот же initData во второй операции не считается реплеем',
    firstUse.body.status === 'accepted' && secondUse.body.status === 'accepted' && tables.init_data_hashes.length === 1, JSON.stringify(secondUse.body));
  const olderSession = await response('/api/sync/operations', { method: 'POST', initData: await initData(77, 120), body: operation('r3') });
  check('hash из более старой сессии (неизвестный стору) → 401 REPLAY_DETECTED',
    olderSession.status === 401 && olderSession.body.errorCode === 'REPLAY_DETECTED' && olderSession.body.operationId === 'r3', JSON.stringify(olderSession.body));

  // 12. Таблицы реплеев ещё нет → проверка реплеев отключается, подпись продолжает работать.
  missingTables.add('init_data_hashes');
  const noStore = await response('/api/sync/operations', { method: 'POST', initData: await initData(88), body: operation('s1') });
  check('нет таблицы стора → операции продолжают приниматься', noStore.body.status === 'accepted', JSON.stringify(noStore.body));
  const noStoreBadSignature = await response('/api/sync/operations', { method: 'POST', initData: 'hash=deadbeef&user=%7B%22id%22%3A88%7D', body: operation('s2') });
  check('нет таблицы стора → подпись всё равно проверяется', noStoreBadSignature.status === 401 && noStoreBadSignature.body.errorCode === 'BAD_SIGNATURE', JSON.stringify(noStoreBadSignature.body));
  missingTables.clear();

  if (failures > 0) throw new Error(`sync-operations smoke: ${failures} провалов`);
}

try { await main(); } finally { await sql.close(); }
console.log(`sync-operations smoke: ${failures === 0 ? 'все проверки зелёные' : `${failures} провалов`}`);
if (failures > 0) Deno.exit(1);
