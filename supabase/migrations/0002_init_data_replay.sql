-- 0002_init_data_replay.sql — п.8 фазы 1: стор использованных initData-hash.
-- Контракт: supabase/functions/sync-operations/index.ts (replayRejection), ADR 0003 §2.
--
-- Что хранится: sha256hex СЫРОЙ строки initData, а не сам initData. В initData лежит JSON
-- пользователя (имя, username) — дублировать PII в отдельной таблице незачем, для правила
-- «этот credential уже мелькал» достаточно digest'а.
--
-- Правило на стороне функции: повтор того же hash в пределах TTL — норма (Telegram отдаёт одну
-- строку initData на все запросы сессии), поэтому single-use здесь был бы сломанным синком.
-- Режется только credential из более старой сессии, который сервер видит впервые, хотя по этому
-- пользователю уже засчитана сессия свежее → 401 REPLAY_DETECTED.
--
-- Rate-limit по user_id отдельной таблицы НЕ требует: он считается по свежим строкам
-- sync_operations (user_id + received_at), см. RATE_LIMIT_PER_SECOND в index.ts.

create table if not exists public.init_data_hashes (
    init_data_hash text primary key,
    user_id        bigint      not null,                      -- Telegram user.id из initData
    auth_date      bigint      not null,                      -- auth_date из initData, секунды
    first_seen_at  timestamptz not null default now(),
    last_seen_at   timestamptz not null default now()
);

-- Поиск «самая свежая сессия пользователя» — по этому индексу.
create index if not exists idx_init_data_hashes_user_auth
    on public.init_data_hashes (user_id, auth_date desc);

-- RLS deny-by-default: политик сознательно нет, доступ только через Edge Function (service_role).
alter table public.init_data_hashes enable row level security;

-- Ретенция: строк по одной на сессию, рост медленный. Когда разрастётся — чистить вручную
-- (воркфлоу не заводим, чтобы не плодить фоновые задачи на free-тарифе):
--   delete from public.init_data_hashes where first_seen_at < now() - interval '30 days';
