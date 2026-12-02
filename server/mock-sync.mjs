import { createServer } from 'node:http';

/**
 * Локальный мок синхронизации. Нужен только для разработки: включает
 * настоящий outbox-транспорт без VPS. Никакой персистентности — всё в памяти.
 */

const SEEN = new Map();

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

export function createMockSyncServer(options = {}) {
  const state = { revisions: new Map(), seen: SEEN, entries: new Map(), requests: [] };
  const force = options.force ?? null;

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

    if (req.method === 'GET' && req.url === '/api/health') {
      json(res, 200, { ok: true, handled: state.requests.length });
      return;
    }

    const url = new URL(req.url, 'http://local');

    // Роутинг зеркалит Edge Function: явные пути, пинг читает «активность», 404 — ROUTE_NOT_FOUND.
    if (req.method === 'GET' && url.pathname === '/') {
      json(res, 200, { status: 'ok', operations: state.seen.size });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/sync/entries') {
      const initData = req.headers['x-telegram-init-data'];
      if (!initData) { json(res, 401, { error: 'MISSING_INIT_DATA' }); return; }
      // Структурная «подделка» (HMAC живёт только в реальной функции): требуем hash= и user=,
      // dev-заглушка допускается — как VITE_ALLOW_DEV_INITDATA в клиенте.
      if (initData !== 'dev-init-data' && !(initData.includes('hash=') && initData.includes('user='))) {
        json(res, 401, { error: 'BAD_SIGNATURE' });
        return;
      }
      const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') ?? '0', 10) || 0);
      const limit = Math.min(500, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '500', 10) || 500));
      const ordered = [...state.entries.values()].sort((a, b) =>
        String(a.payload?.occurredAt ?? '').localeCompare(String(b.payload?.occurredAt ?? '')) || a.entryId.localeCompare(b.entryId));
      json(res, 200, { entries: ordered.slice(offset, offset + limit) });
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

    const forced = force ?? new URL(req.url, 'http://local').searchParams.get('force');
    if (forced === 'conflict') {
      ack('conflict', { errorCode: 'REVISION_MISMATCH' });
      return;
    }
    if (forced === 'rejected') {
      ack('rejected', { errorCode: 'VALIDATION_FAILED' });
      return;
    }

    const revision = (state.revisions.get(operation.entityId) ?? 0) + 1;
    state.revisions.set(operation.entityId, revision);
    if (key) state.seen.set(key, revision);
    // Проекция живой сущности — как entries в проде: delete/reverse — tombstone, update — слияние payload.
    const previous = state.entries.get(operation.entityId);
    const tombstone = operation.kind === 'delete' || operation.kind === 'reverse';
    const merged = { ...(previous?.payload ?? {}), ...operation.payload };
    // Как реальная функция: update приносит {timestamp, notes} → нормализуем в occurredAt.
    if (!tombstone && operation.kind === 'update' && operation.payload?.timestamp) {
      merged.occurredAt = operation.payload.timestamp;
      delete merged.timestamp;
    }
    state.entries.set(operation.entityId, {
      entryId: operation.entityId,
      revision,
      deleted: tombstone,
      updatedAt: new Date().toISOString(),
      payload: tombstone ? (previous?.payload ?? {}) : merged
    });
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
    console.log('force branches: POST /api/sync/operations?force=conflict|rejected');
  });
}
