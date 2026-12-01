# ADR 0003: Supabase Frankfurt как бэкенд синхронизации

- Status: Accepted
- Date: 2026-12-01
- Scope: Серверная часть синхронизации дневника (Edge Function + Postgres), аутентификация Mini App

## Context

ADR 0001 зафиксировал hybrid sync: IndexedDB — outbox и первичное хранилище, сервер — долговременный источник после ack. BACKEND-DECISION.md рекомендовал VPS bit.hosting NL ($9/мес) против Cloudflare Workers+D1 (РФ-троттлинг 16 КБ) — на момент решения бэкенда ещё не существовало.

К 01.12.2026 бэкенд реализован и проверен end-to-end не на VPS, а на Supabase free-тарифе. Этот ADR фиксирует фактическое решение и его отличия от рекомендаций BACKEND-DECISION.md.

## Decision

**Бэкенд синка — Supabase, регион Frankfurt (eu-central-1), проект `ckikdzchiwrafribkpia`.**

1. Схема: журнал `sync_operations` (PK `operation_id` — идемпотентность) + сущности `entries` / `batches` / `batch_movements` / `profiles` с `user_id` + `revision`. RLS включён на всех таблицах, политик нет — deny-by-default; доступ к данным только через Edge Function с service_role. Явных GRANT миграция не содержит: anon-роль запросами к таблицам напрямую данные не получает (проверено E2E: REST от имени anon — 401 `permission denied`).
2. Endpoint: Edge Function `sync-operations` (Deno), принимает `POST …/api/sync/operations`, аутентификация `X-Telegram-Init-Data` (HMAC-SHA256, `secret = HMAC(key="WebAppData", msg=bot_token)` — как в `src/server/initData.ts`; TTL 86400 c, skew −60 c). CORS разрешает `Content-Type, X-Telegram-Init-Data, Idempotency-Key` для Mini App.
   - `Access-Control-Allow-Origin: *` — так задумано: защита не на origin, а на подписи initData (подделать заголовок без bot token нельзя). Смягчать до конкретного origin — не проблема безопасности.
3. Компенсация delete/reverse — soft-delete флагом `deleted`, физического удаления нет (совместимо с append-only ledger ADR 0001).
4. Конфиденциальные поля в Postgres сейчас хранятся как есть (plaintext за RLS + service_role). Требование BACKEND-DECISION.md «шифрование at rest, ключ отдельно от данных» (Developer Terms §4.4) не выполнено — переносится в backlog до публичного запуска.
5. Деплой функции — через дашборд Supabase (CLI не используется, чтобы не вводить SUPABASE_ACCESS_TOKEN). Секрет `TELEGRAM_BOT_TOKEN` вводится владельцем в Supabase Secrets вручную.

## Почему Supabase, а не VPS из BACKEND-DECISION.md

- Один пользователь на старте; free-тариф покрывает нагрузку целиком (≤50 ops/сек по контракту — с запасом в тысячи раз).
- Zero-эксплуатация: без UFW/fail2ban/обновлений/бэкапов на владельце.
- Frankfurt = EU, GDPR-юрисдикция как у VPS NL; Регион вне РФ — задержки из РФ не наблюдались (Pages уже работает из РФ на том же классе хостинга).
- Отказ от Workers+D1 остаётся в силе (РФ-троттлинг 16 КБ, источник в BACKEND-DECISION.md §2).

## Consequences

Положительные:
- Синхронизация между устройствами работает без затрат и без админства.
- RLS deny-by-default + гранты = публикаш-ключ по REST не видит данные (проверено: 401 `permission denied`).

Отрицательные / принятые риски:
- **Free-план ставит проект на паузу после ~7 дней без запросов.** Для редких пользователей это отказы; пинг-крон — костыль, Pro ($25/мес) — решение.
- **Нет автобэкапов на free.** Сервер — второй источник истины без резервов; pg_dump вручную при необходимости.
- **Восстановления с сервера нет**: сервер только принимает операции. Сценарий «очистил кеш → поднял данные с сервера» пока не реализован; ценность сервера сейчас — только «два устройства».
- Рост `entries` без ретенции мягко-удалённых строк — отложить до объёмов.

Связанные: ADR 0001 (hybrid sync), BACKEND-DECISION.md (утарает в части выбора платформы; спека валидации initData в нём остаётся актуальной), PRIVACY-TOS-DRAFT.md §2.4.
