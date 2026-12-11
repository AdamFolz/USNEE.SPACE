# Handoff

main = `7e663cc`; работа продолжается в ветке `work/2026-12-continuous-pass`.
Карта работ — `docs/handoff/plan.md`, статус решений — `DECISIONS.md`.

Синк живой: `sync-operations` задеплоена, GET ping ok, keepalive зелёный,
verify_jwt выключен намеренно (инвариант, не включать обратно).

## Блокеры — нужны действия владельца (03.12.2026)

1. TODO(deploy) — нет доступа к дашборду Supabase. Профиль CDP (`127.0.0.1:9333`)
   не залогинен: `/project/ckikdzchiwrafribkpia/functions` редиректит на «Sign in»,
   Supabase CLI не установлен, `SUPABASE_ACCESS_TOKEN` нет. Деплой Edge Function и
   применение новой миграции — только руками.
2. TODO(checked) — живая функция ≠ git, восстановление с сервера на проде неработоспособно.
   Пробы 03.12: GET на ЛЮБОМ пути (`/`, `/api/sync/entries`, `/api/nope`) →
   `{"status":"ok","operations":5}`; PUT → 405 `METHOD_NOT_ALLOWED`; POST без подписи
   → 401 `{"error":"BAD_SIGNATURE"}`. Это форма `deployed.ts`, поля `entries` вживую нет
   → «Восстановить с сервера» падает в `status:'error'`, локально не трогая ничего.
   Чинится пунктом 1.
3. TODO(telegram) — нет сессии в web.telegram.org → BotFather недоступен (`/a/`
   требует QR-логин). Статус webhook проверен Bot API 03.12: `url` пустой,
   pending updates = 0; `server/bot/` webhook-кода не требуется для текущей
   конфигурации (в `docs/context/INFRASTRUCTURE.md` описан long-polling).
   Команды/menu button регистрируются из `server/bot-commands.mjs` с
   `TELEGRAM_BOT_TOKEN`; `/setdomain usnee.space` — вручную в BotFather.
4. TODO(secrets) — в репо только `VITE_API_BASE_URL` (`gh secret list`). Нужны
   `POSTGRES_URL` и `BACKUP_KEY` для `.github/workflows/db-backup.yml`.
5. TODO(hosting) — usnee.space недоступен: Pages с приватного репо = 404. Выбор
   (публичный репо / Cloudflare Pages) за владельцем, см. DECISIONS.md.
6. TODO(device) — UI вживую на телефоне не проверялся ни разу за блоки 1–4.
   Скриншоты снимаются в эмуляции WebView и не заменяют эту проверку.
