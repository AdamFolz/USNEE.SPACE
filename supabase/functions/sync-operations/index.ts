// Edge Function sync-operations — единый файл для вставки в дашборд Supabase.
// Спека initData: src/server/initData.ts (canonical validateInitData). Колонки: supabase/migrations/0001_sync_schema.sql.
// POST-ветка не менялась по смыслу (ack/revision/ownership/delete); исправлены только имена колонок и форма ack
// (клиентский isAcknowledgement требует operationId/entityId/serverTime в каждом ответе).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, X-Telegram-Init-Data, Idempotency-Key",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

// --- initData HMAC (порт src/server/initData.ts; наружу — только userId|null) ---
const encoder = new TextEncoder();
async function hmacSha256(key: Uint8Array<ArrayBuffer>, message: string): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, encoder.encode(message)));
}
function fromHex(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}
async function validUserId(initData: string): Promise<number | null> {
  try {
    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
    if (!initData || !botToken) return null;
    let hash: string | null = null;
    const pairs: [string, string][] = [];
    for (const [key, value] of new URLSearchParams(initData)) {
      if (key === "hash" && hash === null) { hash = value; continue; }
      pairs.push([key, value]);
    }
    if (!hash) return null;
    pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const secret = await hmacSha256(encoder.encode("WebAppData"), botToken);
    const expected = await hmacSha256(secret, pairs.map(([k, v]) => `${k}=${v}`).join("\n"));
    const received = fromHex(hash);
    if (!received || received.length !== expected.length) return null;
    let diff = 0;
    for (let i = 0; i < expected.length; i += 1) diff |= expected[i] ^ received[i];
    if (diff !== 0) return null;
    const rawAuthDate = pairs.find(([k]) => k === "auth_date")?.[1];
    const authDate = rawAuthDate === undefined ? Number.NaN : Number(rawAuthDate);
    if (!Number.isFinite(authDate)) return null;
    const age = Math.floor(Date.now() / 1000) - authDate;
    if (age < -60 || age > 86400) return null;
    const rawUser = pairs.find(([k]) => k === "user")?.[1];
    if (!rawUser) return null;
    const id = (JSON.parse(rawUser) as { id?: unknown }).id;
    return typeof id === "number" && Number.isFinite(id) ? id : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/functions\/v1\/sync-operations/, "") || "/";

  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  // Пинг keepalive: читает БД (пауза free-плана считается активностью), без auth.
  if (path === "/" || path === "") {
    const { count } = await supabase.from("sync_operations").select("*", { count: "exact", head: true });
    return json({ status: "ok", operations: count ?? 0 });
  }

  if (path === "/api/sync/entries" && req.method === "GET") {
    const initData = req.headers.get("X-Telegram-Init-Data");
    if (!initData) return json({ error: "MISSING_INIT_DATA" }, 401);
    const userId = await validUserId(initData);
    if (userId === null) return json({ error: "BAD_SIGNATURE" }, 401);
    const offset = Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0);
    const limit = Math.min(500, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "500", 10) || 500));
    const { data, error } = await supabase
      .from("entries")
      .select("entry_id, revision, deleted, payload, updated_at")
      .eq("user_id", userId)
      .order("payload->>occurredAt", { ascending: true })
      .order("entry_id")
      .range(offset, offset + limit - 1);
    if (error) return json({ error: "DB_ERROR" }, 500);
    return json({
      entries: (data ?? []).map((r) => ({
        entryId: r.entry_id, revision: r.revision, deleted: r.deleted,
        updatedAt: new Date(r.updated_at).toISOString(), payload: r.payload,
      })),
    });
  }

  if (path === "/api/sync/operations" && req.method === "POST") {
    let op: { operationId?: string; entityId?: string; entityType?: string; kind?: string; baseRevision?: number; payload?: Record<string, unknown>; createdAt?: string } = {};
    try { op = await req.json(); } catch { /* malformed ниже */ }
    const ack = (status: string, extra: Record<string, unknown> = {}, http = 200) =>
      json({ operationId: op.operationId ?? "", entityId: op.entityId ?? "", status, serverTime: new Date().toISOString(), ...extra }, http);

    const initData = req.headers.get("X-Telegram-Init-Data");
    if (!initData) return ack("rejected", { errorCode: "MISSING_INIT_DATA" }, 401);
    const userId = await validUserId(initData);
    if (userId === null) return ack("rejected", { errorCode: "BAD_SIGNATURE" }, 401);
    const idem = req.headers.get("Idempotency-Key") ?? op.operationId;
    if (!op.entityId || !op.kind || !idem) return ack("rejected", { errorCode: "MALFORMED_OPERATION" });

    const { data: seen } = await supabase
      .from("sync_operations").select("operation_id, revision_out").eq("operation_id", idem).maybeSingle();
    if (seen) return ack("duplicate", { revision: seen.revision_out ?? 0 });

    const { data: cur } = await supabase
      .from("entries").select("entry_id, user_id, revision, deleted, payload").eq("entry_id", op.entityId).maybeSingle();
    if (cur && cur.user_id !== userId) return ack("rejected", { errorCode: "OWNERSHIP" });

    const ledger = (revisionOut: number) => supabase.from("sync_operations").insert({
      operation_id: idem, user_id: userId, entity_id: op.entityId,
      entity_type: op.entityType ?? "entry", kind: op.kind,
      base_revision: op.baseRevision ?? 0, payload: op.payload ?? {},
      client_created_at: op.createdAt ?? new Date().toISOString(),
      revision_out: revisionOut, status: "accepted",
    });

    if (op.kind === "create") {
      if (cur) return ack("conflict", { revision: cur.revision, errorCode: "ALREADY_EXISTS" });
      const { error } = await supabase.from("entries").insert({
        entry_id: op.entityId, user_id: userId, revision: 1, deleted: false, payload: op.payload ?? {},
      });
      if (error) return ack("rejected", { errorCode: "DB_ERROR" }, 500);
      // Ошибка журнала не откатывает запись: ack остаётся accepted (иначе клиент соврёт сам себе),
      // но LEDGER_WRITE_FAILED в errorCode — сигнал: идемпотентность этой операции держится на ALREADY_EXISTS/STALE_REVISION.
      const { error: le1 } = await ledger(1);
      return ack("accepted", le1 ? { revision: 1, errorCode: "LEDGER_WRITE_FAILED" } : { revision: 1 });
    }

    if (!cur) return ack("rejected", { errorCode: "NOT_FOUND" });
    if (cur.deleted) return ack("conflict", { revision: cur.revision, errorCode: "DELETED" });
    if ((op.baseRevision ?? 0) !== cur.revision) return ack("conflict", { revision: cur.revision, errorCode: "STALE_REVISION" });

    const next = cur.revision + 1;
    // update прилетает как {timestamp, notes} (db.ts updateEntryDetailsTransaction) — нормализуем в payload.
    const prevPayload = (cur.payload ?? {}) as Record<string, unknown>;
    const patch = op.kind === "delete"
      ? { revision: next, deleted: true }
      : {
          revision: next,
          payload: {
            ...prevPayload,
            ...(op.payload?.timestamp ? { occurredAt: op.payload.timestamp } : {}),
            ...(op.payload?.notes !== undefined ? { notes: op.payload.notes } : {}),
          },
        };
    const { error } = await supabase.from("entries").update(patch).eq("entry_id", op.entityId);
    if (error) return ack("rejected", { errorCode: "DB_ERROR" }, 500);
    const { error: le2 } = await ledger(next);
    return ack("accepted", le2 ? { revision: next, errorCode: "LEDGER_WRITE_FAILED" } : { revision: next });
  }

  return json({ error: "ROUTE_NOT_FOUND" }, 404);
});
