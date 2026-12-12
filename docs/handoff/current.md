# Handoff

main = `dea424b`; ветка `work/2026-12-continuous-pass` слита fast-forward в main.
Карта работ — `docs/handoff/plan.md`, статус решений — `DECISIONS.md`.

Фронтенд выложен: `https://usnee.space/`, `/landing/`, `/privacy`, `/terms` — 200;
неизвестный путь — 404. CI (lint, typecheck, 548 тестов, build, audit 0 prod-CVE,
dist shape) зелёный. Проверено headless-Chrome 320/360px: без горизонтального
скролла, без CSP-ошибок. Ошибка CSP-хэшей инлайн-скрипта исправлена в
`scripts/vite/prod-hardening.mjs` (комментарий с `<script>` ломал разбор).

Тесты: `npm run test:run` теперь `--pool=forks` (процесс на файл); threads +
singleThread накапливал состояние, Home.test зависал, AddEntry падал.

Синк: код функции в git готов (`deno check` 0, `function.smoke.ts` зелёный),
но в проде всё ещё старый `deployed.ts`: GET на любой путь → `{"status":"ok","operations":5}`.
«Восстановить с сервера» на проде не работает до деплоя функции.
`verify_jwt` выключен намеренно (инвариант, не включать обратно).

## Блокеры — нужны действия владельца (12.12.2026)

1. TODO(deploy) — нет доступа к дашборду Supabase. Профиль CDP (`127.0.0.1:9333`)
   не залогинен: `/project/ckikdzchiwrafribkpia/functions` редиректит на «Sign in»,
   Supabase CLI не установлен, `SUPABASE_ACCESS_TOKEN` нет. Деплой Edge Function и
   применение новой миграции — только руками.
2. TODO(checked) — живая функция ≠ git, восстановление с сервера на проде неработоспособно.
   Пробы 12.12: GET на любом пути (`/`, `/api/sync/entries`, `/api/sync/restore`) →
   `{"status":"ok","operations":5}`. Это форма `deployed.ts`, поля `entries` вживую нет
   → «Восстановить с сервера» падает в `status:'error'`, локально не трогая ничего.
   Чинится пунктом 1.
3. TODO(telegram) — нет сессии в web.telegram.org → BotFather недоступен (`/a/`
   требует QR-логин). Статус webhook проверен Bot API 03.12: `url` пустой,
   pending updates = 0; `server/bot/` webhook-кода не требуется для текущей
   конфигурации (в `docs/context/INFRASTRUCTURE.md` описан long-polling).
   Команды/menu button регистрируются из `server/bot-commands.mjs` с
   `TELEGRAM_BOT_TOKEN`; `/setdomain usnee.space` — вручную в BotFather.
4. TODO(secrets) — в репо только `VITE_API_BASE_URL` (API 12.12). Нужны
   `POSTGRES_URL` и `BACKUP_KEY` для `.github/workflows/db-backup.yml`.
5. TODO(device) — UI на реальном телефоне в Telegram WebView не проверялся.
   Headless-Chrome 320/360px и скриншоты не заменяют эту проверку.
