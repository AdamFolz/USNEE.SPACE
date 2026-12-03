import { createServer } from 'node:http';

/**
 * Локальный мок синхронизации. Нужен только для разработки: включает
 * настоящий outbox-транспорт без VPS. Никакой персистентности — всё в памяти.
 *
 * GET-маршруты данных зеркалят Edge Function (supabase/functions/sync-operations):
 * одни и те же окна offset/limit, кап 500, порядок сортировки и camelCase-формы строк.
 * Расхождение сознательное: неизвестный GET здесь — 404 ROUTE_NOT_FOUND, в живой
 * функции — широкая ветка пинга (keepalive).
 */

const SEEN = new Map();

// Порядок — как orderBy в TABLES функции: entries по occurredAt (text), остальные по created_at,
// вторичный ключ — pk. Окно/кап парсятся тем же выражением, что handleDump.
const DATA_ROUTES = [
  {
    path: '/api/sync/entries', store: 'entries', collection: 'entries',
    order: (a, b) => String(a.payload?.occurredAt ?? '').localeCompare(String(b.payload?.occurredAt ?? '')) || a.entryId.localeCompare(b.entryId)
  },
  {
    path: '/api/sync/batches', store: 'batches', collection: 'batches',
    order: (a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.batchId.localeCompare(b.batchId)
  },
  {
    path: '/api/sync/batch-movements', store: 'movements', collection: 'batchMovements',
    order: (a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.movementId.localeCompare(b.movementId)
  },
  {
    path: '/api/sync/profiles', store: 'profiles', collection: 'profiles',
    order: (a, b) => String(a.userId).localeCompare(String(b.userId))
  }
];

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, X-Telegram-Init-Data, Idempotency-Key',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
  });
  res.end(payload);
}

// Структурная «подделка» (HMAC живёт только в реальной функции): требуем hash= и user=,
// dev-заглушка допускается — как VITE_ALLOW_DEV_INITDATA в клиенте.
function authError(initData) {
  if (!initData) return 'MISSING_INIT_DATA';
  if (initData !== 'dev-init-data' && !(initData.includes('hash=') && initData.includes('user='))) return 'BAD_SIGNATURE';
  return null;
}

export function createMockSyncServer(options = {}) {
  const state = {
    revisions: new Map(), seen: SEEN, requests: [],
    entries: new Map(), batches: new Map(), movements: new Map(), profiles: new Map()
  };
  // ?force=... остаётся, плюс env FORCE для прогона UI без правки запросов.
  const force = options.force ?? (String(process.env.FORCE ?? '').trim() || null);

  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, X-Telegram-Init-Data, Idempotency-Key',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
      });
      res.end();
      return;
    }

    const url = new URL(req.url, 'http://local');

    if (req.method === 'GET' && url.pathname === '/api/health') {
      json(res, 200, { ok: true, handled: state.requests.length });
      return;
    }

    // Роутинг зеркалит Edge Function: явные пути, пинг читает «активность», 404 — ROUTE_NOT_FOUND.
    if (req.method === 'GET' && url.pathname === '/') {
      json(res, 200, { status: 'ok', operations: state.seen.size });
      return;
    }

    const route = req.method === 'GET' ? DATA_ROUTES.find((spec) => spec.path === url.pathname) : undefined;
    if (route) {
      const denied = authError(req.headers['x-telegram-init-data']);
      if (denied) { json(res, 401, { error: denied }); return; }
      const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0);
      const limit = Math.min(500, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '500', 10) || 500));
      const ordered = [...state[route.store].values()].sort(route.order);
      json(res, 200, { [route.collection]: ordered.slice(offset, offset + limit) });
      return;
    }

    if (req.method !== 'POST' || url.pathname !== '/api/sync/operations') {
      json(res, 404, { error: 'ROUTE_NOT_FOUND' });
      return;
    }

    const initData = req.headers['x-telegram-init-data'];
    const key = req.headers['idempotency-key'];
    if (!initData) {
      json(res, 401, { error: 'missing_init_data' });
      return;
    }

    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let operation;
    try {
      operation = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      json(res, 400, { error: 'invalid_json' });
      return;
    }
    if (!operation?.operationId || !operation?.entityId) {
      json(res, 400, { error: 'invalid_operation' });
      return;
    }

    state.requests.push({ operationId: operation.operationId, kind: operation.kind });
    const ack = (status, extra = {}) =>
      json(res, 200, {
        operationId: operation.operationId,
        entityId: operation.entityId,
        status,
        serverTime: new Date().toISOString(),
        ...extra
      });

    if (key && state.seen.has(key)) {
      ack('duplicate', { revision: state.seen.get(key) });
      return;
    }

    const forced = force ?? url.searchParams.get('force');
    if (forced === 'conflict') {
      ack('conflict', { errorCode: 'REVISION_MISMATCH' });
      return;
    }
    if (forced === 'rejected') {
      ack('rejected', { errorCode: 'VALIDATION_FAILED' });
      return;
    }

    const entityType = operation.entityType ?? 'entry';
    const revisionKey = `${entityType}:${operation.entityId}`;
    if (entityType === 'batch-movement' && operation.kind === 'create' && state.movements.has(operation.entityId)) {
      // Append-only ledger с PK movement_id: повторный create — тот же conflict ALREADY_EXISTS, что в функции.
      ack('conflict', { errorCode: 'ALREADY_EXISTS', revision: state.movements.get(operation.entityId).revision });
      return;
    }
    const revision = (state.revisions.get(revisionKey) ?? 0) + 1;
    state.revisions.set(revisionKey, revision);
    if (key) state.seen.set(key, revision);
    const now = new Date().toISOString();
    const tombstone = operation.kind === 'delete' || operation.kind === 'reverse';

    // Проекция живой сущности — по entityType, как generic-роутинг функции.
    if (entityType === 'batch-movement') {
      state.movements.set(operation.entityId, {
        movementId: operation.entityId,
        batchId: operation.payload?.batchId,
        entryId: operation.payload?.entryId ?? null,
        operationId: operation.operationId,
        kind: operation.payload?.kind ?? operation.kind,
        deltaMassMg: operation.payload?.deltaMassMg ?? null,
        deltaVolumeMl: operation.payload?.deltaVolumeMl ?? null,
        revision,
        createdAt: typeof operation.createdAt === 'string' ? operation.createdAt : now
      });
    } else if (entityType === 'profile') {
      state.profiles.set(operation.entityId, {
        userId: operation.entityId, revision, updatedAt: now, payload: operation.payload ?? {}
      });
    } else {
      const previous = (entityType === 'batch' ? state.batches : state.entries).get(operation.entityId);
      // Как функция: merge+нормализация timestamp — только update у entry; остальное — замена payload.
      let payload;
      if (tombstone) payload = previous?.payload ?? {};
      else if (entityType === 'entry' && operation.kind === 'update') {
        payload = { ...(previous?.payload ?? {}), ...operation.payload };
        if (operation.payload?.timestamp) {
          payload.occurredAt = operation.payload.timestamp;
          delete payload.timestamp;
        }
      } else payload = operation.payload ?? {};
      const record = {
        ...(entityType === 'batch'
          ? { batchId: operation.entityId, createdAt: previous?.createdAt ?? (typeof operation.createdAt === 'string' ? operation.createdAt : now) }
          : { entryId: operation.entityId }),
        revision,
        deleted: tombstone,
        updatedAt: now,
        payload
      };
      (entityType === 'batch' ? state.batches : state.entries).set(operation.entityId, record);
    }
    ack('accepted', { revision });
  });

  return { server, state };
}

export function startMockSyncServer(port = 8788, host = '127.0.0.1') {
  const { server, state } = createMockSyncServer();
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      resolve({ server, state, port: server.address().port });
    });
  });
}

if (process.argv[1] && process.argv[1].endsWith('mock-sync.mjs')) {
  const port = Number(process.env.PORT ?? 8788);
  // На внешнем хостинге (Wispbyte/Pterodactyl) нужен HOST=0.0.0.0,
  // иначе сервер слушает только петлю и снаружи недоступен.
  const host = process.env.HOST ?? '127.0.0.1';
  const { server } = createMockSyncServer();
  server.listen(port, host, () => {
    console.log(`mock sync API on http://${host}:${port}`);
    console.log('use VITE_API_BASE_URL=http://' + host + ':' + port);
    console.log('force branches: POST /api/sync/operations?force=conflict|rejected (или env FORCE)');
  });
}
