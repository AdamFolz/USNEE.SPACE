# Инфраструктура

## Фактическое состояние (проверено 23.11.2026)

- **Сайт лежит: DNS-зона usnee.space снесена до парковки.** Авторитативные `launch1/launch2.spaceship.net` отдают на apex только две парковочные A: `18.236.27.87`, `44.232.4.155`. `www` — NXDOMAIN, TXT — нет вообще (SPF, DMARC, DKIM отсутствуют), `spacemail._domainkey` и `_dmarc` — NXDOMAIN, `_github-pages-challenge-adamfolz` — нет. Уцелели только MX `mx1/mx2.spacemail.com` (ими управляет интеграция Spacemail). HTTP apex → 200, `Server: openresty/1.31.8.1`, 9255 байт парковочной страницы; HTTPS apex → таймаут (сертификата на парковочном IP нет). Восстановление — см. `DNS-RESTORE.md`: владелец в панели Spaceship.
- **Сторона GitHub Pages цела**: `gh api repos/AdamFolz/USNEE.SPACE/pages` → `cname=usnee.space`, `https_enforced=true`, `build_type=workflow`, `https_certificate.state=approved`, `domains=["usnee.space"]`, `expires_at=2027-02-06`, `pending_domain_unverified_at=null`. На GitHub ничего переделывать не нужно — хватит вернуть A/CNAME в DNS.
- **История зоны утеряна**: экспорта зоны нет ни в workspace, ни в `M:\REPO GET HUY.B`; значения SPF/DKIM нигде не записаны. Восстанавливать только из панели Spacemail или перевыпуском DKIM — не по памяти.
- **VPS `<VPS-IP, только локально>` фактически мёртв для HTTP**: ping проходит, TCP 22/80/443 формально открыты, но HTTPS и HTTP не отвечают (timeout, код 000). Использовать нельзя.
- **Домены блупринта мертвы**: `<старый домен>` и `<старый api-домен>` — NXDOMAIN (nslookup 8.8.8.8).
- Бэкенд не развёрнут: `VITE_API_BASE_URL` пуст, транспорт выключен, outbox локальный (см. API-CONTRACT.md).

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
- Бэкап: `pg_dump` по cron 04:00 + rclone на внешний диск, проверка восстановлением.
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
