// Edge Function sync-operations — ЕДИНСТВЕННЫЙ файл для вставки в дашборд Supabase.
//
// Примирение 03.12.2026 (п.1 фазы 1). База — живой код дашборда, запечатанный в deployed.ts.
// Доказательство, что живёт именно он (прогон 03.12.2026, отчёт дорожки L1):
//   GET на ЛЮБОМ пути (/, /operations, /api/sync/entries, /api/sync/typo) → 200 {"status":"ok","operations":5}
//   PUT/DELETE → 405 {"error":"METHOD_NOT_ALLOWED"}; POST без initData → 401 {"error":"BAD_SIGNATURE"};
//   OPTIONS → 200 «ok» с ACAO *. То есть GET /api/sync/entries на проде пинговался и поля `entries`
//   не отдавал → восстановление с сервера не работало (docs/handoff/current.md:19).
//
// Оставлено как в проде: npm-спецификатор импорта, широкий GET-пинг (будит базу, без auth — кормит
// keepalive), 405 для не GET/POST, ошибки вне ack-маршрутов как {error:CODE}, generic-роутинг сущностей
// entry/batch/batch-movement/profile, коды AuthError (MISSING_INIT_DATA/BAD_SIGNATURE/
// EXPIRED_INIT_DATA/NO_USER/MISSING_BOT_TOKEN).
// Добавлено поверх (без этого клиент ломается — src/services/outboxSync.ts, src/utils/db.ts):
//   - GET-маршруты данных /api/sync/{entries,batches,batch-movements,profiles} для восстановления (ADR 0004);
//   - ack-форма (operationId + entityId + serverTime) в КАЖДОМ ответе POST /api/sync/operations,
//     включая ошибки: без неё isAcknowledgement() бракует ответ и операция не закрывается;
//   - терминальные коды как HTTP 200 (ALREADY_EXISTS/DELETED/NOT_FOUND/STALE_REVISION/OWNERSHIP/
//     MALFORMED_OPERATION): 4xx клиент считает сетевой ошибкой и ретраит вечно, а blocked/divergedAt
//     в клиенте ставятся только на 200 rejected|conflict (AGENTS.md «Синк»);
//   - нормализация update-payload {timestamp, notes} → occurredAt/notes (src/utils/db.ts:325) и слияние
//     со старым payload: живая версия затирала запись целиком, после update восстановление не проходило
//     isConsumptionEntry;
//   - constant-time сравнение HMAC, TTL 3600 (было 86400), стор использованных initData-hash
//     (supabase/migrations/0002_init_data_replay.sql) и rate-limit по user_id.
//
// Колонки: supabase/migrations/0001_sync_schema.sql. Спека initData: src/server/initData.ts.
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Telegram-Init-Data, Idempotency-Key',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const db = () =>
  createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

// supabase-js без типизированной схемы отдаёт data как union с ошибкой — приводим на границе.
type Row = Record<string, any>;
type DbError = { code?: string; message: string } | null;

async function maybeOne(query: unknown): Promise<{ row: Row | null; error: DbError }> {
  const result = (await query) as { data?: unknown; error?: DbError };
  const data = result.data;
  const row = data && typeof data === 'object' && !Array.isArray(data) ? data as Row : null;
  return { row, error: result.error ?? null };
}

async function many(query: unknown): Promise<{ rows: Row[]; error: DbError }> {
  const result = (await query) as { data?: unknown; error?: DbError };
  return { rows: Array.isArray(result.data) ? result.data as Row[] : [], error: result.error ?? null };
}

async function countOf(query: unknown): Promise<{ count: number | null; error: DbError }> {
  const result = (await query) as { count?: number | null; error?: DbError };
  return { count: result.count ?? null, error: result.error ?? null };
}

async function run(query: unknown): Promise<{ error: DbError }> {
  const result = (await query) as { error?: DbError };
  return { error: result.error ?? null };
}

type EntitySpec = {
  table: string;
  pk: string;
  select: string;
  /** Колонка deleted есть не везде (у batch_movements и profiles её нет). */
  softDelete: boolean;
  /** Колонка updated_at есть не везде (у batch_movements только created_at). */
  hasUpdatedAt: boolean;
  /** Ключ в ответе GET. */
  collection: string;
  /** Путь GET-маршрута данных. */
  route: string;
  orderBy: Array<[string, boolean]>;
  map: (row: Row) => Record<string, unknown>;
};

// Generic-роутинг сущностей — из живой версии (deployed.ts TABLES), расширен схемой отдачи.
const TABLES: Record<string, EntitySpec> = {
  entry: {
    table: 'entries', pk: 'entry_id', softDelete: true, hasUpdatedAt: true,
    collection: 'entries', route: '/api/sync/entries',
    select: 'entry_id, user_id, revision, deleted, payload, updated_at',
    orderBy: [['payload->>occurredAt', true], ['entry_id', true]],
    map: (row) => ({
      entryId: row.entry_id, revision: row.revision, deleted: row.deleted === true,
      updatedAt: row.updated_at, payload: row.payload,
    }),
  },
  batch: {
    table: 'batches', pk: 'batch_id', softDelete: true, hasUpdatedAt: true,
    collection: 'batches', route: '/api/sync/batches',
    select: 'batch_id, user_id, revision, deleted, payload, created_at, updated_at',
    orderBy: [['created_at', true], ['batch_id', true]],
    map: (row) => ({
      batchId: row.batch_id, revision: row.revision, deleted: row.deleted === true,
      createdAt: row.created_at, updatedAt: row.updated_at, payload: row.payload,
    }),
  },
  // Append-only ledger: payload/deleted/updated_at колонок нет, всё разборными колонками.
  'batch-movement': {
    table: 'batch_movements', pk: 'movement_id', softDelete: false, hasUpdatedAt: false,
    collection: 'batchMovements', route: '/api/sync/batch-movements',
    select: 'movement_id, user_id, batch_id, entry_id, operation_id, kind, delta_mass_mg, delta_volume_ml, revision, created_at',
    orderBy: [['created_at', true], ['movement_id', true]],
    map: (row) => ({
      movementId: row.movement_id, batchId: row.batch_id, entryId: row.entry_id ?? null,
      operationId: row.operation_id, kind: row.kind, deltaMassMg: row.delta_mass_mg,
      deltaVolumeMl: row.delta_volume_ml, revision: row.revision, createdAt: row.created_at,
    }),
  },
  profile: {
    table: 'profiles', pk: 'user_id', softDelete: false, hasUpdatedAt: true,
    collection: 'profiles', route: '/api/sync/profiles',
    select: 'user_id, revision, payload, updated_at',
    orderBy: [['user_id', true]],
    map: (row) => ({ userId: row.user_id, revision: row.revision, updatedAt: row.updated_at, payload: row.payload }),
  },
};
const KINDS = ['create', 'update', 'delete', 'reverse'];

// --- аутентификация по initData: порт src/server/initData.ts (canonical), наружу только userId ---
const encoder = new TextEncoder();
const INIT_DATA_TTL_SECONDS = 3600; // п.8 фазы 1: было 86400 (риск расписан в отчёте L1)
const FUTURE_SKEW_SECONDS = 60;
const RATE_LIMIT_PER_SECOND = 20; // контракт: не более 50 ops/сек на пользователя (API-CONTRACT.md)

class AuthError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.name = 'AuthError';
    this.code = code;
  }
}

async function hmacSha256(key: Uint8Array<ArrayBuffer>, message: string): Promise<Uint8Array<ArrayBuffer>> {
  const material = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', material, encoder.encode(message)));
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
}

type Authorized = { userId: number; initDataHash: string; authDate: number };

/** Проверка подписи выполняется всегда — в том числе когда стор реплеев недоступен. */
async function authorize(raw: string): Promise<Authorized> {
  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN') ?? '';
  if (!botToken) throw new AuthError('MISSING_BOT_TOKEN');
  if (!raw) throw new AuthError('MISSING_INIT_DATA');

  const pairs: Array<[string, string]> = [];
  let receivedHash: string | null = null;
  for (const [key, value] of new URLSearchParams(raw)) {
    if (key === 'hash' && receivedHash === null) { receivedHash = value; continue; }
    pairs.push([key, value]);
  }
  const dataCheckString = pairs
    .slice()
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = await hmacSha256(encoder.encode('WebAppData'), botToken);
  const expected = await hmacSha256(secret, dataCheckString);
  const received = receivedHash === null ? null : fromHex(receivedHash);
  // Как в живой версии: hash отсутствует или не совпал — один и тот же код BAD_SIGNATURE.
  if (!received || !constantTimeEqual(expected, received)) throw new AuthError('BAD_SIGNATURE');

  const rawAuthDate = pairs.find(([key]) => key === 'auth_date')?.[1];
  const authDate = rawAuthDate === undefined ? Number.NaN : Number(rawAuthDate);
  if (!Number.isFinite(authDate)) throw new AuthError('EXPIRED_INIT_DATA');
  const age = Math.floor(Date.now() / 1000) - authDate;
  if (age < -FUTURE_SKEW_SECONDS || age > INIT_DATA_TTL_SECONDS) throw new AuthError('EXPIRED_INIT_DATA');

  let id: unknown;
  try {
    id = (JSON.parse(pairs.find(([key]) => key === 'user')?.[1] ?? '{}') as { id?: unknown }).id;
  } catch {
    id = undefined;
  }
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) throw new AuthError('NO_USER');
  return { userId: id, initDataHash: await sha256Hex(raw), authDate };
}

/**
 * Стор использованных initData-hash (п.8 фазы 1, 0002_init_data_replay.sql).
 * Telegram отдаёт одну и ту же строку initData на все запросы сессии, поэтому правило
 * «один hash = один запрос» убило бы синк на второй же операции. Режется только явный реплей:
 * hash из БОЛЕЕ СТАРОЙ сессии, который сервер видит впервые, хотя по этому пользователю уже
 * засчитана сессия свежее. Свой переиспользованный hash стор знает → пропуск.
 * Таблицы ещё нет (миграцию не применили) → проверка реплеев отключается с логом, подпись — нет.
 */
async function replayRejection(database: ReturnType<typeof db>, auth: Authorized): Promise<string | null> {
  const known = await maybeOne(database
    .from('init_data_hashes').select('init_data_hash').eq('init_data_hash', auth.initDataHash).maybeSingle());
  if (known.error) {
    console.warn('sync-operations:replay store unavailable', known.error.code, known.error.message);
    return null; // подпись уже проверена — деградируем только в части реплеев
  }
  if (known.row) return null;

  const newest = await maybeOne(database
    .from('init_data_hashes').select('auth_date').eq('user_id', auth.userId)
    .order('auth_date', { ascending: false }).limit(1).maybeSingle());
  if (newest.error) {
    console.warn('sync-operations:replay store unavailable', newest.error.code, newest.error.message);
    return null;
  }
  if (newest.row && Number(newest.row.auth_date) > auth.authDate) return 'REPLAY_DETECTED';

  const inserted = await run(database.from('init_data_hashes').insert({
    init_data_hash: auth.initDataHash, user_id: auth.userId, auth_date: auth.authDate,
  }));
  if (inserted.error) console.warn('sync-operations:replay store write skipped', inserted.error.code, inserted.error.message);
  return null;
}

// --- маршруты ---

function routeOf(req: Request): { path: string; url: URL } {
  const url = new URL(req.url);
  // Префикс гейтвея не фиксируем: прод 17.12.2026 отдавал POST /xx в /operations-обработчик,
  // значит 'sync-operations' в pathname есть, а '/functions/v1' перед ним может и не быть.
  // Режем по последнему сегменту слага; если слага нет вообще — путь уже относительный.
  const segments = url.pathname.split('/');
  const slugAt = segments.lastIndexOf('sync-operations');
  const rest = slugAt >= 0 ? segments.slice(slugAt + 1) : segments;
  const path = ('/' + rest.join('/')).replace(/\/+$/, '') || '/';
  return { path, url };
}

/** Пинг keepalive: count через service_role реально касается базы, auth не требуется. */
async function ping(database: ReturnType<typeof db>): Promise<Response> {
  const result = await countOf(database
    .from('sync_operations').select('operation_id', { count: 'exact', head: true }));
  if (result.error) return json({ error: result.error.message }, 500);
  return json({ status: 'ok', operations: result.count ?? 0 });
}

async function handleDump(req: Request, url: URL, spec: EntitySpec): Promise<Response> {
  let auth: Authorized;
  try {
    auth = await authorize(req.headers.get('X-Telegram-Init-Data') ?? '');
  } catch (error) {
    if (error instanceof AuthError) return json({ error: error.code }, 401);
    throw error;
  }
  const database = db();
  const replay = await replayRejection(database, auth);
  if (replay) return json({ error: replay }, 401);

  const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0);
  const limit = Math.min(500, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '500', 10) || 500));
  let query = database.from(spec.table).select(spec.select).eq('user_id', auth.userId);
  for (const [column, ascending] of spec.orderBy) query = query.order(column, { ascending });
  const page = await many(query.range(offset, offset + limit - 1));
  if (page.error) return json({ error: page.error.message }, 500);
  return json({ [spec.collection]: page.rows.map(spec.map) });
}

type Operation = {
  operationId?: unknown; entityId?: unknown; entityType?: unknown; kind?: unknown;
  baseRevision?: unknown; payload?: unknown; createdAt?: unknown;
};

async function handleOperations(req: Request): Promise<Response> {
  let op: Operation | null = null;
  try { op = (await req.json()) as Operation; } catch { op = null; }
  const operationId = typeof op?.operationId === 'string' ? op.operationId : '';
  const entityId = typeof op?.entityId === 'string' ? op.entityId : '';
  // ack-форма обязательна в каждом ответе, включая 401/429/500: без operationId/entityId/serverTime
  // клиент бракует ответ (outboxSync.isAcknowledgement) и операция не закрывается никогда.
  const ack = (status: string, extra: Record<string, unknown> = {}, http = 200) =>
    json({ operationId, entityId, status, serverTime: new Date().toISOString(), ...extra }, http);

  let auth: Authorized;
  try {
    auth = await authorize(req.headers.get('X-Telegram-Init-Data') ?? '');
  } catch (error) {
    if (error instanceof AuthError) return ack('rejected', { errorCode: error.code }, 401);
    throw error;
  }
  const database = db();

  const replay = await replayRejection(database, auth);
  if (replay) return ack('rejected', { errorCode: replay }, 401);

  // Rate-limit по user_id без новой таблицы: счётчик строк журнала за последнюю секунду.
  // Дубли и отбракованные тела строку не пишут — лимит не расходуют (ответ и так готов).
  const fresh = await countOf(database.from('sync_operations')
    .select('operation_id', { count: 'exact', head: true })
    .eq('user_id', auth.userId).gt('received_at', new Date(Date.now() - 1000).toISOString()));
  if ((fresh.count ?? 0) >= RATE_LIMIT_PER_SECOND) return ack('rejected', { errorCode: 'RATE_LIMITED' }, 429);

  const spec = typeof op?.entityType === 'string' ? TABLES[op.entityType] : undefined;
  const kind = typeof op?.kind === 'string' ? op.kind : '';
  if (
    !spec || !operationId || !entityId || !KINDS.includes(kind) ||
    !Number.isInteger(op?.baseRevision) || (op?.baseRevision as number) < 0 ||
    typeof op?.payload !== 'object' || op?.payload === null ||
    (op?.createdAt !== undefined && typeof op.createdAt !== 'string')
  ) {
    return ack('rejected', { errorCode: 'MALFORMED_OPERATION' });
  }
  const baseRevision = op!.baseRevision as number;
  const payload = op!.payload as Record<string, unknown>;
  const entityType = op!.entityType as string;

  // Идемпотентность: PK sync_operations.operation_id. Записанный конфликт возвращается конфликтом,
  // а не «duplicate», иначе клиент пометит synced то, что сервер не применил.
  const seen = await maybeOne(database.from('sync_operations')
    .select('status, revision_out').eq('operation_id', operationId).maybeSingle());
  if (seen.error) return ack('rejected', { errorCode: 'DB_ERROR', detail: seen.error.message }, 500);
  if (seen.row) {
    const revisionOut = seen.row.revision_out ?? undefined;
    if (seen.row.status === 'conflict') return ack('conflict', { revision: revisionOut, errorCode: 'STALE_REVISION' });
    if (seen.row.status === 'rejected') return ack('rejected', { revision: revisionOut, errorCode: 'REJECTED' });
    return ack('duplicate', { revision: seen.row.revision_out ?? 0 });
  }

  const ledger = (status: string, revisionOut: number | null) => run(database.from('sync_operations').insert({
    operation_id: operationId, user_id: auth.userId, entity_id: entityId, entity_type: entityType,
    kind, base_revision: baseRevision, payload,
    client_created_at: op!.createdAt ?? new Date().toISOString(),
    status, revision_out: revisionOut,
  }));

  const current = await maybeOne(database.from(spec.table).select(spec.select).eq(spec.pk, entityId).maybeSingle());
  if (current.error) return ack('rejected', { errorCode: 'DB_ERROR', detail: current.error.message }, 500);
  const entity = current.row;
  if (entity && entity.user_id !== auth.userId) return ack('rejected', { errorCode: 'OWNERSHIP' });
  if (kind === 'create' && entity) return ack('conflict', { revision: entity.revision, errorCode: 'ALREADY_EXISTS' });
  if (kind === 'update' && !entity) return ack('rejected', { errorCode: 'NOT_FOUND' });

  // Серверная ревизия не может быть впереди baseRevision — как в живой версии. Строгое `!==`
  // (прежний index.ts) загоняло в тупик клиента, у которого revision обогнала сервер после restore.
  if (entity && entity.revision > baseRevision) {
    await ledger('conflict', null);
    return ack('conflict', { revision: entity.revision, errorCode: 'STALE_REVISION' });
  }
  if (entity && entity.deleted === true) return ack('conflict', { revision: entity.revision, errorCode: 'DELETED' });

  const tombstone = kind === 'delete' || kind === 'reverse';
  const revisionOut = ((entity?.revision as number | undefined) ?? baseRevision) + 1;
  // batch_movements.operation_id — FK на sync_operations: журнал раньше сущности, иначе 500
  // (в живой версии движение вставлялось до строки журнала и падало на FK).
  const ledgerFirst = !entity && entityType === 'batch-movement';
  if (ledgerFirst) {
    const first = await ledger('accepted', revisionOut);
    if (first.error) return ack('rejected', { errorCode: 'DB_ERROR', detail: first.error.message }, 500);
  }

  let writeError: DbError = null;
  if (!entity) {
    const row: Row = {
      [spec.pk]: entityType === 'profile' ? auth.userId : entityId,
      user_id: auth.userId,
      revision: revisionOut,
    };
    if (entityType === 'batch-movement') {
      row.operation_id = operationId;
      row.batch_id = payload.batchId;
      row.entry_id = payload.entryId ?? null;
      row.kind = payload.kind;
      row.delta_mass_mg = payload.deltaMassMg ?? null;
      row.delta_volume_ml = payload.deltaVolumeMl ?? null;
    } else {
      row.payload = normalizeEntryPayload(entityType, kind, payload);
      if (spec.softDelete) row.deleted = tombstone;
    }
    writeError = (await run(database.from(spec.table).insert(row))).error;
  } else {
    const patch: Row = { revision: revisionOut };
    if (spec.hasUpdatedAt) patch.updated_at = new Date().toISOString();
    if (entityType !== 'batch-movement') {
      if (spec.softDelete && tombstone) patch.deleted = true;
      else patch.payload = normalizeEntryPayload(entityType, kind, payload, entity.payload as Record<string, unknown>);
    }
    writeError = (await run(database.from(spec.table).update(patch).eq(spec.pk, entityId))).error;
  }

  if (writeError) {
    if (ledgerFirst) await run(database.from('sync_operations').delete().eq('operation_id', operationId));
    return ack('rejected', { errorCode: 'DB_ERROR', detail: writeError.message }, 500);
  }

  if (!ledgerFirst) {
    const written = await ledger('accepted', revisionOut);
    // Ошибка журнала запись не откатывает: ack остаётся accepted (иначе клиент соврёт сам себе),
    // но LEDGER_WRITE_FAILED — сигнал: идемпотентность держится только на ALREADY_EXISTS/STALE_REVISION.
    if (written.error) return ack('accepted', { revision: revisionOut, errorCode: 'LEDGER_WRITE_FAILED' });
  }
  return ack('accepted', { revision: revisionOut });
}

/**
 * update на entry приходит как {timestamp, notes} (src/utils/db.ts updateEntryDetailsTransaction)
 * → canonical occurredAt/notes. Слияние со старым payload обязательно: иначе из записи исчезают
 * substanceId/methodId/amount и восстановление не проходит isConsumptionEntry.
 */
function normalizeEntryPayload(
  entityType: string,
  kind: string,
  payload: Record<string, unknown>,
  previous?: Record<string, unknown>,
): Record<string, unknown> {
  if (entityType !== 'entry' || kind !== 'update') return payload;
  const merged: Record<string, unknown> = { ...(previous ?? {}), ...payload };
  if (typeof payload.timestamp === 'string') merged.occurredAt = payload.timestamp;
  delete merged.timestamp;
  if (payload.notes === undefined) delete merged.notes;
  return merged;
}

/** Наружу — один обработчик. Экспорт нужен только локальному smoke-прогону, дашборд его игнорирует. */
export async function route(req: Request): Promise<Response> {
  const { path, url } = routeOf(req);
  try {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });

    if (req.method === 'GET' && path === '/api/account') {
      // Only the signed launch data determines ownership. No diary data is read here.
      try {
        const auth = await authorize(req.headers.get('X-Telegram-Init-Data') ?? '');
        const replay = await replayRejection(db(), auth);
        if (replay) return json({ error: replay }, 401);
        const response = json({ telegramId: String(auth.userId) });
        response.headers.set('Cache-Control', 'private, no-store');
        return response;
      } catch (error) {
        if (error instanceof AuthError) return json({ error: error.code }, 401);
        throw error;
      }
    }

    if (req.method === 'GET') {
      // Маршруты данных — раньше широкого пинга. Пинг остаётся ответом на ЛЮБОЙ другой GET
      // (включая /operations, как на проде) и по-прежнему будит базу free-тарифа.
      for (const spec of Object.values(TABLES)) {
        if (path === spec.route) return await handleDump(req, url, spec);
      }
      return await ping(db());
    }

    if (req.method === 'POST') {
      if (!path.includes('operations')) return json({ error: 'NOT_FOUND' }, 404);
      return await handleOperations(req);
    }

    return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  } catch (error) {
    console.error('sync-operations:Unhandled', error);
    return json({ error: 'INTERNAL_ERROR' }, 500);
  }
}

// В smoke-прогоне сервер не поднимается: route() вызывается напрямую синтетическими Request.
// Для дашборда строка без изменений — флаг там не выставлен.
if (!Deno.env.has('USNEE_FUNCTION_TEST')) Deno.serve(route);
