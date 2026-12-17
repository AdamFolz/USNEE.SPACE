# Инфраструктура

## Фактическое состояние (проверено 17.12.2026)

- **Сайт**: `https://usnee.space/` 200, `/landing/` `/privacy/` `/terms/` 200; GitHub Pages, репо публичный, CNAME `usnee.space`, deploy GitHub Actions зелёный. HTTPS валиден. `www.usnee.space` НЕ настроен (соединение закрывается) — ссылки Mini App/бота должны идти на `usnee.space`.
- **Бэкенд**: Supabase проект `ckikdzchiwrafribkpia` (Frankfurt, eu-central-1), Postgres 17 + Edge Function `sync-operations` (Deno, `verify_jwt=false`, аутентификация внутри функции по Telegram initData HMAC-SHA256, CORS `*` осознанно).
- **Таблицы**: `sync_operations`, `entries`, `batches`, `batch_movements`, `profiles`, `init_data_hashes` (миграции `0001`, `0002`; история `supabase_migrations` выровнена 17.12.2026). RLS включён на всех, политик нет; данные доступны только `service_role` из функции.
- **Домен**: `usnee.space` (Spaceship). Telegram-бот `@usnee_bot`, Mini App.
- **Бэкап**: `db-backup.yml` (cron `30 3 * * *`), секреты `POSTGRES_URL` (Session pooler) и `BACKUP_KEY`, TLS по корневому CA Supabase (`supabase/prod-ca-2021.crt`), `pg_dump --format=custom` → AES-256-CBC/PBKDF2 200k → artifact (30 дней) → decrypt round-trip → restore в эфемерный postgres. Прогон #49967029154 зелёный.
- **Keepalive**: `supabase-keepalive.yml` каждые 3 дня.
- **VPS не используется**.

## Предыдущий замер (21.11.2026)

- Apex работал: `https://usnee.space/` → 200; DNS apex → 185.199.108–111.153, `www` CNAME → `adamfolz.github.io`.
- `www` был сломан по TLS: сертификат `*.github.io` без `www.usnee.space` в SAN. Актуально и 17.12: `www` не отвечает.

## Блупринт (июль 2026, НЕ развёрнут)

> Исторический план из `USNEE_Final_Report.md`, `USNEE_Infrastructure_Blueprint.md`,
> `USNEE_Cloud4Box_Analysis_Report.md` (Kimi, июль 2026). Не описывает текущую систему.

- Планировался: FastAPI + Uvicorn, SQLAlchemy 2 async, asyncpg, Alembic; PostgreSQL 16 + Redis 7;
  aiogram 3.4 long-polling; Nginx + certbot; docker-compose.
- Требования того плана: PostgreSQL 0.5–1 CPU / 256–1024 МБ; Redis 0.1–0.25 / 32–128 МБ;
  backend 0.25–1 / 128–512 МБ; бот 0.1–0.25 / 64–128 МБ.

## Вердикты блупринта

1. **Shared-хостинг Cloud4Box не подходит** для полного стека: нет Docker, нет long-polling процессов, PostgreSQL недоступен.
2. **Гибрид (фронт на шаред, бэк и бот на VPS)** — рабочий обход, но два места эксплуатации.
3. **Рекомендация отчёта — один VPS** (2 vCPU / 4 ГБ / 60 ГБ), UFW, fail2ban, отдельный пользователь БД.
4. VPS `1.9 ГБ RAM` для полного стека слаб (21.11.2026: HTTP/HTTPS не отвечали).

## Открытые вопросы

- `www.usnee.space`: добавить DNS/CNAME и сертификат или запретить www в ссылках бота/BotFather.
- 152-ФЗ: нужен ли хостинг в РФ (сейчас Supabase Frankfurt, EU).
- bit.hosting [NL] $9/мес как запасной вариант VPS — баланс $0, решение и оплата за владельцем.
- РФ-троттлинг зарубежных хостингов: проверять доступность перед покупкой.
