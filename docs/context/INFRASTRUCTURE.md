# Инфраструктура

## Фактическое состояние (проверено 14.12.2026)

- **Сайт работает**: `https://usnee.space/` → 200, GitHub Pages, репо публичный, CNAME настроен, deploy работает (последний #26, sha `89b1449`, success). HTTPS сертификат валиден.
- **Бэкенд Supabase**: проект `ckikdzchiwrafribkpia` (Frankfurt), таблицы `entries`, `batches`, `batch_movements`, `profiles`, `sync_operations`, `init_data_hashes` (миграции 0001, 0002). Edge Function `sync-operations` развёрнута и отвечает. RLS enabled, service_role доступ через функцию (ADR 0001).
- **Бэкап**: GitHub Actions workflow `db-backup.yml` (cron `30 3 * * *`, 03:30 UTC), секреты `POSTGRES_URL` и `BACKUP_KEY` настроены, артефакты шифруются AES-256-CBC + PBKDF2 200k итераций, retention 30 дней. Восстановление проверено.
- **Keepalive**: workflow `supabase-keepalive.yml` (cron каждые 3 дня, 04:00 UTC), последний прогон #7 success, проект не засыпает.
- **VPS не используется**: исторический блупринт (июль 2026) не развёрнут, текущий стек — Supabase + GitHub Pages.

## Предыдущий замер (21.11.2026, до сноса зоны)

- Apex работал: Chrome fetch `https://usnee.space/` → 200, 4496 байт, без редиректа; DNS apex → 185.199.108–111.153, `www` CNAME → `adamfolz.github.io`.
- **www был сломан по TLS**: сертификат `*.github.io` (Let's Encrypt YR1, 2026-10-01 → 2026-12-30) без `www.usnee.space` в SAN → `ERR_CERT_COMMON_NAME_INVALID`. Лечение после возврата DNS: перевыпуск сертификата Pages с www (действие владельца).

## Блупринт (июль 2026, не развёрнут)

> Источник: `USNEE_Final_Report.md`, `USNEE_Infrastructure_Blueprint.md`, `USNEE_Cloud4Box_Analysis_Report.md` (июль 2026, Kimi). Исторический план; имена доменов и VPS ниже устарели — актуальное состояние выше.

## Стек, который планировался

- Backend: FastAPI 0.109 + Uvicorn, SQLAlchemy 2 async, asyncpg, Alembic, pydantic-settings.
- БД: PostgreSQL 16 (том `postgres_data`, `pgcrypto`), Redis 7 (кэш/сессии, RDB, `allkeys-lru`).
- Бот: aiogram 3.4, long-polling (webhook при 1000+ пользователей).
- Прокси: Nginx + certbot, домены `<старый домен>` и `<старый api-домен>` *(устарело: NXDOMAIN; актуальный домен — usnee.space)*.
- Контейнеры: docker-compose, отдельные непривилегированные пользователи, healthcheck.
- Бэкап: **GitHub Actions `db-backup.yml`** (cron `30 3 * * *`, 03:30 UTC ежедневно), `pg_dump --format=custom` (без `--single-transaction`: удалён в pg_dump 18), шифрование AES-256-CBC + PBKDF2 200k, артефакты в GitHub (retention 30 дней), round-trip проверка в каждом прогоне. Статус 17.12.2026: `POSTGRES_URL` не подтверждён, успешных прогонов нет, восстановление НЕ проверено (см. `DECISIONS.md` «Секреты бэкапа»).
- Наблюдение: health-check каждые 5 минут, алерты в Telegram, logrotate.

## Минимальные требования (production)

| Компонент | CPU | RAM | Диск |
|---|---|---|---|
| PostgreSQL | 0.5–1 | 256–1024 МБ | 20+ ГБ |
| Redis | 0.1–0.25 | 32–128 МБ | — |
| Backend | 0.25–1 | 128–512 МБ | — |
| Бот | 0.1–0.25 | 64–128 МБ | — |
| Nginx + ОС | — | — | 10 ГБ |

Наружу открываются только 80/443; 5432 и 6379 — только внутри docker-сети.

## Вердикты

1. **Shared-хостинг Cloud4Box не подходит** для полного стека: нет Docker, нет long-polling процессов, PostgreSQL недоступен.
2. **Гибрид (фронт на шаред, бэк и бот на VPS)** — рабочий обход, но два места эксплуатации.
3. **Рекомендация отчёта — один VPS** (Вариант A), 2 vCPU / 4 ГБ / 60 ГБ, с UFW, fail2ban, отдельным пользователем БД.
4. Текущий VPS `<VPS-IP, только локально>` (1.9 ГБ RAM) для полного стека слаб: хватит только на бота или прокси. *(Проверка 21.11.2026: HTTP/HTTPS не отвечают — VPS непригоден даже для этого.)*

## Что нужно для запуска синхронизации

1. Контракт `create/update/reverse` с идемпотентностью по `operationId`.
2. Валидация Telegram `initData` (HMAC, срок), привязка `user_id`.
3. Outbox transport с retry/backoff и честным `entrySync` только после ack.
4. Мультиустройство: разрешение конфликтов, состояния `conflicted`.
5. Шифрование чувствительных полей (Fernet/`pgcrypto`), бэкап-проверка.

## Секреты (имена, без значений)

`TELEGRAM_BOT_TOKEN`, `POSTGRES_PASSWORD`, `SECRET_KEY`, `ENCRYPTION_KEY`, `TELEGRAM_WEBHOOK_SECRET`, `CORS_ORIGINS`, `ENVIRONMENT`.

## Открытые вопросы

- Домен API: нужен новый поддомен к `usnee.space` (например `api.usnee.space`) — `<старый домен>` мёртв.
- 152-ФЗ: нужен ли хостинг в РФ.
- Кто владелец VPS и оплаты. Кандидат замены: bit.hosting BitCore [NL] $9/мес (2 vCPU / 4 ГБ / 40 ГБ NVMe, крипто-оплата) — баланс аккаунта $0, пополнение за владельцем.
- РФ-троттлинг зарубежных хостингов: с 09.06.2025 ISP обрезают передачу после 16 КБ ассетов Cloudflare (также затронуты Hetzner/DO/OVH) — проверять доступность NL-хостинга из РФ перед покупкой.
