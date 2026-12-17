# Handoff

main = `195ad84` (17.12.2026). Карта работ — `docs/handoff/plan.md`, статус решений — `DECISIONS.md`.

Фронтенд выложен: `https://usnee.space/` 200, `/landing/` 200, `/privacy/` 200, `/terms/` 200,
404 на несуществующие пути. CI зелёный. Репо публичный, лицензия UNLICENSED.

Тесты: `npm run test:run` → 548/548 passed, 60 файлов; `npm run typecheck` 0;
`deno check` функции 0; smoke функции зелёный.

## Supabase production (проверено 17.12.2026, read-only `supabase db query --remote --read-only`)

- Схема полностью соответствует `0001_sync_schema.sql`: колонки, типы, nullable, defaults,
  PK/FK/CHECK, индексы совпадают.
- RLS включён на всех 5 таблицах, политик 0 (deny-by-default); anon/authenticated грантов
  на таблицы не имеют, service_role SELECT есть.
- `init_data_hashes` ОТСУТСТВУЕТ → `0002_init_data_replay.sql` не применён: replay-защита
  деградирует с логом `replay store unavailable`, подпись проверяется всегда.
- История миграций: схемы `supabase_migrations` нет вообще; `supabase migration list --remote`
  → remote пусто для 0001 и 0002.
- План baseline (ждёт согласования владельца): `supabase migration repair --status applied 0001 --remote`
  только после подтверждённого соответствия 0001, затем dry-run и применение 0002.

## Edge Function sync-operations

- Задеплоена 17.12.2026 (ACTIVE, version 5); исходник в проде = HEAD index.ts
  (сверено `supabase functions download` и Code tab).
- ДЕФЕКТ: GET-маршруты данных в проде не достижимы. `GET /api/sync/{entries,batches,batch-movements,profiles}`
  → широкий пинг `{"status":"ok","operations":5}` вместо 401/данных; `POST /xx` доходит до
  /operations-обработчика (значит `sync-operations` в pathname есть). Следствие:
  «Восстановить с сервера» получает пустоту.
- Локальный фикс `195ad84`: `routeOf` режет путь по последнему сегменту `sync-operations`,
  а не по `/functions/v1`. Smoke покрывает префиксы `/sync-operations` и удвоенный.
- Нужен повторный деплой функции (production-изменение, ждёт согласования).

## Бэкап

- GitHub Secrets: `BACKUP_KEY` есть; `POSTGRES_URL` = placeholder.
- Все прогоны `db-backup.yml` падают на шаге Dump (последние 16.12, 15.12, dispatch 14.12):
  артефактов нет, restore не проверен. Подробности в `DECISIONS.md` «Секреты бэкапа».

## Блокеры — нужны действия владельца

1. POSTGRES_URL: реальный connection string → `gh secret set POSTGRES_URL` (`docs/handoff/POSTGRES_URL_SETUP.md`).
2. Согласование baseline миграций: `migration repair --status applied 0001 --remote`, затем 0002.
3. Согласование повторного деплоя функции с фиксом `195ad84`.
4. Restore-тест в изолированной среде — только после п.1 и с согласием на среду (второй project не создаём без разрешения).
5. UI на реальном телефоне в Telegram WebView не проверялся.
6. BotFather `/setdomain usnee.space` и регистрация команд из `server/bot-commands.mjs`
   (нужен TELEGRAM_BOT_TOKEN и web.telegram.org).
