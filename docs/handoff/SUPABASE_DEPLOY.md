# Supabase Migration & Function Deploy

## Prerequisites
- Supabase CLI 3.6.0, авторизован (`supabase projects list` работает), проект слинкован
  (`supabase/.temp/linked-project.json` → `ckikdzchiwrafribkpia`).
- Для команд, пишущих в БД (`migration repair`, `db push`), нужен пароль БД владельца
  (`-p` или запрос CLI). В чат его не присылать.

## Status (17.12.2026, проверено read-only)
- ✅ Edge Function `sync-operations` задеплоена 17.12.2026 (ACTIVE, version 5); исходник в проде = HEAD `index.ts`.
- 🔴 GET-маршруты данных в проде не достижимы (`GET /api/sync/entries` → пинг `{"status":"ok","operations":5}`).
  Причина локализована в разборе пути; фикс `195ad84` ждёт повторного деплоя (согласование владельца).
- ⏸️ `0002_init_data_replay.sql` НЕ применена: `public.init_data_hashes` отсутствует.
- ⏸️ История миграций пуста: схемы `supabase_migrations` нет; `supabase migration list --remote` → remote пусто.

## Baseline 0001 (только после согласования с владельцем)
`0001_sync_schema.sql` в production уже полностью реализована (колонки, типы, defaults,
PK/FK/CHECK, индексы, RLS сверены 17.12.2026 read-only запросами).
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
