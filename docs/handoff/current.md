# Handoff

main = `909672a` (17.12.2026). Карта работ — `docs/handoff/plan.md`, статус решений — `DECISIONS.md`.

Фронтенд выложен: `https://usnee.space/` 200, `/landing/` 200, `/privacy/` 200, `/terms/` 200,
404 на несуществующие пути. CI зелёный. Репо публичный, лицензия UNLICENSED.

Тесты: `npm run test:run` → 548/548 passed, 60 файлов; `npm run typecheck` 0;
`deno check` функции 0; smoke функции зелёный.

## Supabase production (проверено 17.12.2026, read-only `supabase db query --remote --read-only`)

- Схема полностью соответствует `0001_sync_schema.sql`: колонки, типы, nullable, defaults,
  PK/FK/CHECK, индексы совпадают.
- RLS включён на всех 5 таблицах, политик 0 (deny-by-default); anon/authenticated грантов
  на таблицы не имеют, service_role SELECT есть.
- `init_data_hashes` ПРИМЕНЕНА 17.12.2026 (`0002_init_data_replay.sql`): 5 колонок, RLS включён,
  политик 0, индексы `init_data_hashes_pkey` и `idx_init_data_hashes_user_auth` (проверено read-only).
- История миграций: baseline `0001` через `migration repair --status applied 0001`, затем `db push`
  применил только `0002`; `migration list --remote` → `0001`/`0002` в колонке Remote.
- С этой машины db-команды CLI работают только с pooler-URL (`--remote=<url>`): прямой
  `db.ckikdzchiwrafribkpia.supabase.co` недоступен (IPv6/прокси), pooler — IPv4.

## Edge Function sync-operations

- Задеплоена повторно 17.12.2026 после фикса маршрутов (version 6, ACTIVE, `verify_jwt=false`).
  Исходник в проде = HEAD `195ad84` (сверено `supabase functions download`, diff только BOM).
- Проверено живыми пробами после деплоя:
  - `GET /api/sync/{entries,batches,batch-movements,profiles}` без initData → **401 `MISSING_INIT_DATA`** (раньше был пинг);
  - `GET /api/sync/typo` → широкий пинг `{"status":"ok","operations":5}` (keepalive сохранён);
  - `POST /xx` → **404 `NOT_FOUND`** (раньше доходил до /operations);
  - `POST /api/sync/operations` без initData → 401 ack `MISSING_INIT_DATA`; с мусорным initData → 401 ack `BAD_SIGNATURE`.
- Осталось: живой initData с телефона; restore E2E после 0002.

## Бэкап

- Прогон #49967029154 (17.12.2026) зелёный целиком: dump → verify → encrypt → upload → decrypt round-trip →
  restore в эфемерный postgres 17 (таблицы public и RLS восстановлены). Cron `30 3 * * *`, артефакты 30 дней.
- `POSTGRES_URL` и `BACKUP_KEY` установлены; TLS проверяется по `supabase/prod-ca-2021.crt`.
- Пароль БД пересоздан 17.12 (владелец разрешил): новый URL в
  `C:\Users\Jonson\usnee-db-connection-DELETE-AFTER-SAVING.txt` — сохранить в менеджер паролей и удалить файл.
- Подробности в `DECISIONS.md` «Секреты бэкапа».

## Блокеры — нужны действия владельца

1. Restore в приложении (UX «Восстановить с сервера») и TTL initData проверяются на телефоне.
2. BotFather `/setdomain usnee.space` и регистрация команд из `server/bot-commands.mjs`
   (нужен TELEGRAM_BOT_TOKEN и web.telegram.org).
