// sync-operations — Edge Function контракта docs/context/API-CONTRACT.md
// Аутентификация: X-Telegram-Init-Data (HMAC-SHA256 по TELEGRAM_BOT_TOKEN).
// Идемпотентность: PK sync_operations.operation_id. Доступ к БД: service role (RLS deny-by-default).
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Telegram-Init-Data, Idempotency-Key',
};

const TABLES: Record<string, { table: string; pk: string }> = {
  entry: { table: 'entries', pk: 'entry_id' },
  batch: { table: 'batches', pk: 'batch_id' },
  'batch-movement': { table: 'batch_movements', pk: 'movement_id' },
  profile: { table: 'profiles', pk: 'user_id' },
};
const KINDS = ['create', 'update', 'delete', 'reverse'];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

class Rejected extends Error {}
class AuthError extends Error {}

async function verifyInitData(raw: string): Promise<number> {
  const botToken = Deno.env.get('TELEGRAM_BOT_TOKEN');
  if (!botToken) throw new AuthError('MISSING_BOT_TOKEN');
  const params = new URLSearchParams(raw);
  const hash = params.get('hash') ?? '';
  params.delete('hash');
  params.delete('signature');
  const checkString = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join('\n');
  const enc = new TextEncoder();
  const hmac = async (key: ArrayBuffer, msg: string) =>
    crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), enc.encode(msg));
  // Спека Telegram (и эталон src/server/initData.ts): secret = HMAC("WebAppData", botToken).
  const secretBuf = await hmac(enc.encode('WebAppData'), botToken);
  const mac = new Uint8Array(await hmac(secretBuf, checkString));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hex !== hash) throw new AuthError('BAD_SIGNATURE');
  const authDate = Number(params.get('auth_date') ?? 0);
  if (!authDate || Date.now() / 1000 - authDate > 86_400) throw new AuthError('EXPIRED_INIT_DATA');
  const user = JSON.parse(params.get('user') ?? '{}');
  if (!user.id) throw new AuthError('NO_USER');
  return user.id;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  // Keepalive: запрос, реально касающийся БД (count через service role). Пауза free-тарифа
  // считается по активности базы, OPTIONS-префлайт её не будит. Без аутентификации:
  // отдаёт только счётчик операций, данных не раскрывает.
  if (req.method === 'GET') {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    const { count, error } = await db.from('sync_operations').select('operation_id', { count: 'exact', head: true });
    if (error) return json({ error: error.message }, 500);
    return json({ status: 'ok', operations: count ?? 0 });
  }
  if (req.method !== 'POST') return json({ error: 'METHOD_NOT_ALLOWED' }, 405);
  if (!new URL(req.url).pathname.includes('operations')) return json({ error: 'NOT_FOUND' }, 404);

  let userId: number;
  try {
    userId = await verifyInitData(req.headers.get('X-Telegram-Init-Data') ?? '');
  } catch (e) {
    if (e instanceof AuthError) return json({ error: e.message }, 401);
    throw e;
  }

  const op = await req.json().catch(() => null);
  if (!op || typeof op.operationId !== 'string' || typeof op.entityId !== 'string'
    || !TABLES[op.entityType] || !KINDS.includes(op.kind) || !Number.isInteger(op.baseRevision)
    || typeof op.payload !== 'object' || op.payload === null
    || (op.createdAt !== undefined && typeof op.createdAt !== 'string')) {
    return json({ error: 'MALFORMED_OPERATION' }, 400);
  }

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const ack = (status: string, revision?: number, errorCode?: string) =>
    json({ operationId: op.operationId, entityId: op.entityId, status, revision, serverTime: new Date().toISOString(), errorCode });

  // Идемпотентность: повтор того же operationId не создаёт дубль.
  const { data: seen, error: errSeen } = await db.from('sync_operations')
    .select('status, revision_out').eq('operation_id', op.operationId).maybeSingle();
  if (errSeen) return json({ error: errSeen.message }, 500);
  if (seen) return ack('duplicate', seen.revision_out ?? undefined);

  const { table, pk } = TABLES[op.entityType];
  const { data: cur, error: errCur } = await db.from(table)
    .select(`${pk}, user_id, revision, payload`).eq(pk, op.entityId).maybeSingle();
  if (errCur) return json({ error: errCur.message }, 500);
  if (cur && cur.user_id !== userId) return ack('rejected', undefined, 'OWNERSHIP');

  // Конфликт: серверная ревизия ушла вперёд baseRevision.
  if (cur && cur.revision > op.baseRevision) {
    await db.from('sync_operations').insert({
      operation_id: op.operationId, user_id: userId, entity_id: op.entityId, entity_type: op.entityType,
      kind: op.kind, base_revision: op.baseRevision, payload: op.payload,
      client_created_at: op.createdAt ?? new Date().toISOString(), status: 'conflict', revision_out: null,
    });
    return ack('conflict', cur.revision, 'STALE_REVISION');
  }

  const softDelete = op.kind === 'delete' || op.kind === 'reverse';
  const revisionOut = (cur ? cur.revision : op.baseRevision) + 1;

  let err;
  if (!cur) {
    const row: Record<string, unknown> = { [pk]: op.entityType === 'profile' ? userId : op.entityId, user_id: userId, revision: revisionOut };
    if (op.entityType === 'batch-movement') {
      row.operation_id = op.operationId;
      row.batch_id = op.payload.batchId;
      row.entry_id = op.payload.entryId ?? null;
      row.kind = op.payload.kind;
      row.delta_mass_mg = op.payload.deltaMassMg ?? null;
      row.delta_volume_ml = op.payload.deltaVolumeMl ?? null;
    } else {
      row.payload = op.payload;
      row.deleted = softDelete;
    }
    ({ error: err } = await db.from(table).insert(row));
  } else {
    const upd: Record<string, unknown> = { revision: revisionOut, updated_at: new Date().toISOString() };
    if (op.entityType === 'batch-movement') { /* движения неизменяемы (append-only) */ }
    else if (softDelete) upd.deleted = true;
    else upd.payload = op.payload;
    ({ error: err } = await db.from(table).update(upd).eq(pk, op.entityId));
  }
  if (err) return json({ error: err.message }, 500);

  const { error: errIns } = await db.from('sync_operations').insert({
    operation_id: op.operationId, user_id: userId, entity_id: op.entityId, entity_type: op.entityType,
    kind: op.kind, base_revision: op.baseRevision, payload: op.payload,
    client_created_at: op.createdAt ?? new Date().toISOString(), status: 'accepted', revision_out: revisionOut,
  });
  if (errIns) return json({ error: errIns.message }, 500);
  return ack('accepted', revisionOut);
});

