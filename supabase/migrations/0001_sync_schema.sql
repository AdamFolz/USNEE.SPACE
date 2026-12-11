-- 0001_sync_schema.sql — USNEE sync backend, Phase 0
-- Контракт: docs/context/API-CONTRACT.md, ADR 0001, src/contracts/sync.ts
-- Доступ к данным только через Edge Function (service_role). RLS включён без политик — deny-by-default.

-- Единый стиль идентификаторов: EntityType описан в src/contracts/sync.ts.
create table if not exists public.sync_operations (
    operation_id   text primary key,
    user_id        bigint      not null,                      -- Telegram user.id из initData
    entity_id      text        not null,
    entity_type    text        not null check (entity_type in ('entry','batch','batch-movement','profile')),
    kind           text        not null check (kind in ('create','update','delete','reverse')),
    base_revision  integer     not null default 0 check (base_revision >= 0),
    payload        jsonb       not null,
    client_created_at timestamptz not null,
    received_at    timestamptz not null default now(),
    revision_out   integer,                                   -- revision, возвращённая в ack
    status         text        not null default 'accepted'
                   check (status in ('accepted','duplicate','rejected','conflict'))
);

create index if not exists idx_sync_operations_user_entity
    on public.sync_operations (user_id, entity_id, client_created_at);

-- Живая сущность: последняя подтверждённая версия записи.
create table if not exists public.entries (
    entry_id   text primary key,
    user_id    bigint      not null,
    revision   integer     not null default 0 check (revision >= 0),
    payload    jsonb       not null,
    deleted    boolean     not null default false,            -- delete/reverse — компенсация, не физическое стирание
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.batches (
    batch_id   text primary key,
    user_id    bigint      not null,
    revision   integer     not null default 0 check (revision >= 0),
    payload    jsonb       not null,                           -- SolutionBatch | DryBatch | OtherBatch
    deleted    boolean     not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.batch_movements (
    movement_id text primary key,
    user_id     bigint      not null,
    batch_id    text        not null,
    entry_id    text,
    operation_id text       not null references public.sync_operations (operation_id),
    kind        text        not null check (kind in ('initial','consume','refill','correction','reverse')),
    delta_mass_mg   numeric,
    delta_volume_ml numeric,
    revision    integer     not null default 0 check (revision >= 0),
    created_at  timestamptz not null default now()
);

create index if not exists idx_batch_movements_user_batch
    on public.batch_movements (user_id, batch_id, created_at);

-- Профиль: preferences, last-write-wins по разрешению ADR §3.
create table if not exists public.profiles (
    user_id    bigint primary key,
    revision   integer     not null default 0 check (revision >= 0),
    payload    jsonb       not null,
    updated_at timestamptz not null default now()
);

-- RLS deny-by-default: политики сознательно не создаём.
alter table public.sync_operations  enable row level security;
alter table public.entries          enable row level security;
alter table public.batches          enable row level security;
alter table public.batch_movements  enable row level security;
alter table public.profiles         enable row level security;
