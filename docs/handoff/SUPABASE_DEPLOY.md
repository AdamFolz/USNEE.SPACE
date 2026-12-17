# Supabase Migration & Function Deploy

## Prerequisites
- Supabase CLI 3.6.0, авторизован (`supabase projects list` работает), проект слинкован
  (`supabase/.temp/linked-project.json` → `ckikdzchiwrafribkpia`).
- Для команд, пишущих в БД (`migration repair`, `db push`), нужен пароль БД владельца
  (`-p` или запрос CLI). В чат его не присылать.

## Status (17.12.2026, проверено read-only)
- ✅ Edge Function `sync-operations` задеплоена повторно после фикса маршрутов (version 6, ACTIVE, `verify_jwt=false`);
  GET-маршруты данных отвечают 401 вместо пинга (проверено пробами).
- ✅ `0002_init_data_replay.sql` ПРИМЕНЕНА 17.12.2026: `public.init_data_hashes` существует, RLS включён, политик 0.
- ✅ История миграций: baseline `0001` через `migration repair`, затем `db push` только `0002`.
- Примечание: на этой машине использовать `--remote=<pooler-url>` (прямой host недоступен: IPv6/прокси).

## Baseline 0001 (только после согласования с владельцем)
`0001_sync_schema.sql` в production уже полностью реализована (колонки, типы, defaults,
PK/FK/CHECK, индексы, RLS сверены 17.12.2026 read-only запросами).

Что делает `migration repair` при отсутствии истории (установлено по исходникам supabase/cli,
`apps/cli-go/pkg/migration/history.go` → `CreateMigrationTable` и `internal/migration/repair/repair.go`):
1. `CREATE SCHEMA IF NOT EXISTS supabase_migrations`;
2. `CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY)`;
3. `ALTER TABLE ... ADD COLUMN IF NOT EXISTS statements text[] / name text`;
4. UPSERT версии (для `--status applied`) или DELETE (для `--status reverted`).
SQL самой миграции НЕ выполняется, прикладные таблицы не затрагиваются. Отсутствие схемы истории не блокер.

```powershell
cd M:\USNEE.SPACE\app
supabase migration repair --status applied 0001 --remote
supabase migration list --remote   # 0001 должна появиться в колонке Remote
```

## 0002 (после baseline)
```powershell
supabase db push --remote --dry-run --skip-vault   # должен предложить ТОЛЬКО 0002
supabase db push --remote                         # без --remote уйдёт в локальную БД 127.0.0.1:54322
# Или Dashboard → SQL Editor → содержимое supabase/migrations/0002_init_data_replay.sql → Run
```
0002 создаёт `init_data_hashes` (hash, user_id, auth_date, first/last_seen_at), индекс
`idx_init_data_hashes_user_auth`, RLS без политик.

## Функция (после фикса 195ad84)
```powershell
supabase functions deploy sync-operations --remote=ckikdzchiwrafribkpia --no-verify-jwt --use-api
```
- `--no-verify-jwt` обязателен: `verify_jwt=false` — инвариант (аутентификация внутри функции по initData,
  AGENTS.md «Синк»). Без флага платформенный JWT-гейт вернётся и синк умрёт молча с 401.
- `--use-api` собирает бандл на сервере без Docker (Docker на машине нет).

## Verify
```powershell
# Без initData ожидается 401 MISSING_INIT_DATA, НЕ {"status":"ok","operations":5}
curl.exe -s -w " %{http_code}" https://ckikdzchiwrafribkpia.supabase.co/functions/v1/sync-operations/api/sync/entries

# Таблица и RLS
supabase db query --remote --read-only "select relrowsecurity from pg_class where relname='init_data_hashes'"
```
- [ ] `GET /api/sync/entries` без initData → 401 (не пинг).
- [ ] `init_data_hashes` существует, RLS включён, политик 0.
- [ ] Replay: один initData дважды → второй запрос 401 `REPLAY_DETECTED` (нужен живой клиент).
- [ ] Restore из приложения: создать запись → удалить локально → «Восстановить с сервера» → запись появилась (нужен телефон).

## Rollback
- `0002` (если понадобится, только по согласованию):
  ```sql
  drop index if exists public.idx_init_data_hashes_user_auth;
  drop table if exists public.init_data_hashes;
  ```
  В таблице только sha256 initData-строк (без PII); функция без неё деградирует с логом
  `replay store unavailable`, подпись продолжает проверяться.
- Функция: повторный деплой предыдущей версии (`supabase functions deploy ... --no-verify-jwt --use-api`).
- НЕ использовать `supabase db reset --linked` как откат production.

## Safety
- 0002 аддитивная: `CREATE TABLE IF NOT EXISTS`, данные не меняются.
- Деплой функции атомарный: старая версия служит до готовности новой.
