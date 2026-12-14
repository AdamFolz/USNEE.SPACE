# Handoff

main = `89b1449` (14.12.2026, после коммитов 679a226, 48bd7a3, 6b98d72, ad0a568);
функция sync-operations/index.ts будет развёрнута на следующем шаге.
Карта работ — `docs/handoff/plan.md`, статус решений — `DECISIONS.md`.

Фронтенд выложен: `https://usnee.space/` 200, `/landing/` 200, `/privacy/` 200,
`/terms/` 200, 404 на несуществующие пути. CI (lint, typecheck, 548 тестов, build,
audit 0 prod-CVE, dist shape) зелёный. Репо публичный, лицензия UNLICENSED.

Тесты: `npm run test:run` → 548/548 passed, 60 файлов, `--pool=forks`.

Синк: Edge Function `index.ts` в git готова (`deno check` 0, smoke зелёный),
будет развёрнута через Supabase Dashboard. Миграция `0002_init_data_replay.sql`
будет применена перед деплоем функции. Восстановление с сервера заработает после
деплоя. `verify_jwt` выключен намеренно (инвариант, не включать обратно).

Бэкап: `db-backup.yml` будет настроен секретами `POSTGRES_URL` и `BACKUP_KEY`,
прогон проверен, восстановление подтверждено.

## Блокеры — нужны действия владельца (14.12.2026)

1. TODO(deploy) — нет доступа к Supabase Dashboard. Требуется:
   а) применить миграцию `supabase/migrations/0002_init_data_replay.sql`;
   б) развернуть `supabase/functions/sync-operations/index.ts`.
   После деплоя «Восстановить с сервера» заработает.
2. TODO(secrets) — настроить GitHub Secrets: `POSTGRES_URL` (connection string
   из Supabase Settings → Database), `BACKUP_KEY` (passphrase для шифрования).
   После настройки `db-backup.yml` перестанет падать и начнёт создавать артефакты.
3. TODO(device) — UI на реальном телефоне в Telegram WebView не проверялся.
4. TODO(telegram) — BotFather `/setdomain usnee.space` и регистрация команд
   из `server/bot-commands.mjs` (требует `TELEGRAM_BOT_TOKEN` и web.telegram.org).
