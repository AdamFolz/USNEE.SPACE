# План работ — 2026-12-03

Источник карты: `M:\USNEE.SPACE\ПЛАН-USNEE-2026-12-01.md` (блоки 0–8 + промпты),
`docs/handoff/current.md` (открыто/не проверено), `docs/ui-terms.md` «Находки»,
`DECISIONS.md`, ADR 0001–0004, `docs/legal/PRIVACY-TOS-DRAFT.md`,
`docs/context/PRODUCT.md`, `docs/context/DESIGN.md`, `docs/context/LICENSE-PROPOSAL.md`.

Правила прохода: ветка от `main`, ≤5 файлов на коммит, каждый коммит собирается
(`tsc` / `vitest` / `build`, для Edge-кода — `deno check`), пуш после зелёного.
Решения — в `DECISIONS.md`. Инварианты `AGENTS.md` — закон. Не трогать: `verify_jwt`,
keepalive-воркфлоу, схему БД.

## Фаза 1 (порядок задан владельцем)

| # | Работа | Артефакт / приёмка |
|---|---|---|
| 1 | Диф задеплоенной `sync-operations` против git, расхождения в пользу задеплоенной | `supabase/functions/sync-operations/deployed.ts` в git, единый `index.ts`, `deno check` 0, GET на пустой базе |
| 2 | Прогон Mini App сценариями + реальные скриншоты | запись, удаление, конфликт, «Оставить локально», бейдж расхождения, восстановление; `docs/handoff/shots/*.png` |
| 3 | `emergencyContact \|\| '112'` в href и confirm, синхрон лендинга/README/PRODUCT | один источник номера, тесты |
| 4 | Тон: `triggers.ts:47,50,51,52`, `Calendar.tsx:380`, `Settings.tsx:464,391` | переписано без оценок, строка в `DECISIONS.md` |
| 5 | Политика: `/privacy`, `/terms`, ссылки в Настройках и футере | страницы отдаются, плейсхолдеры помечены |
| 6 | BotFather-конфиг и обработчики команд в `server/` | `/start /terms /support /paysupport /settings /stop`, menu button, `/setdomain` |
| 7 | a11y: Dialog-семантика, `viewport-fit=cover`, тап-зоны 44px, `aria-live` PIN, контраст ≥4.5:1 | модалки ловят фокус и Escape |
| 8 | Сервер: партии в restore, TTL 3600 + стор использованных hash, rate-limit по user_id | `deno check` 0, тесты мока |
| 9 | `pg_dump` по расписанию в GH Actions, секрет `POSTGRES_URL` | workflow + `gh secret list` |
| 10 | Карта мест, шаг 1: модель данных | `injectionSites`, `siteId`, `lastUsedBySite`, `siteState`, тесты, без UI |
| 11 | Карта мест, шаг 2: экран выбора | табы по зонам, SVG, состояния размером/обводкой, 320px |
| 12 | Карта мест, шаг 3: история точки + инсайт | «N из M в одну точку» |
| 13 | Инсайты 7/30 дней: mood, sleep, триггеры | корреляция без оценок, не падает на 0/1/500 |
| 14 | Лендинг: первый экран «дневник чего», скриншоты п.2, блоки по возражениям, CTA без третьего повтора, 360px | аудит + правка |
| 15 | PWA: баннер вместо перезагрузки, expiration 60/30, networkTimeout, charts из modulepreload, один шрифтовой стек, proto из precache, hidden sourcemap | `dist/` проверен |
| 16 | CSP meta, вендоринг `telegram-web-app.js`, хеши инлайна build-плагином | `dist/index.html` |
| 17 | CI: eslint-гейт, split build/deploy, пиннинг по SHA, `pull_request`, Node 22, `npm audit`, 404 | workflow |
| 18 | Тесты: без мока `utils/db` в `outboxSync.test`, ErrorBoundary, границы дат | зелёный `test:run` |
| 19 | Гигиена: мёртвый код, PII из docs, `.gitignore`, версия из сборки, LICENSE MIT, README без «работает без сервера» | grep-доказательства |
| 20 | Финал: `tsc` 0, `deno check` 0, `vitest` зелёный, `build` ok, отчёт + handoff | вывод команд |

## Фаза 2 — остаток роадмапа, по убыванию пользы для удержания

Мерит: «польза для удержания» = что стоит пользователю потери дневника или
ощущения «вести учёт бессмысленно». Потерянные данные бьют сильнее нового экрана.

1. **Сохранность:** PIN wipe (`PinLock.tsx`, `WIPE_AFTER_ATTEMPTS = 5`), счётчик вне localStorage (ПЛАН prompt 3, лайфхаки 3–4); `storage.persist()` + индикатор/`estimate()` (prompt 2 п.3, лайфхак 10); export/import v2 — все сторы, sha256, модалка пароля, v1 читаем (prompt 4 п.3–5, лайфхак 11); restore — пересчёт `entrySync`/`remaining`, FIFO 3, `batches`/`batch_movements`/`profiles` (prompt 2 п.1–2, синк после шага 8).
2. **Аналитика/согласие:** согласие до `initAnalytics`, opt-out, очистка `ph_*` при вайпе (`App.tsx:51`, prompt 7 п.1–4; GDPR Art. 9 и обещание «без аккаунта»).
3. **Продуктовая честность:** ранг/«дозовые» ачивки (`ranks.ts:39–41`, `still_alive`/`to_infinity`) — снять влияние или обещание (prompt 8 PR B); расширить инсайты интервал×сон и триггер×настроение по дням, только корреляции (prompt 8 PR A после шага 13 фазы 1).
4. **Релизная инфраструктура:** хостинг `usnee.space` (приватный GitHub Pages = 404; публичный репо или Cloudflare Pages, чтобы ожили лендинг и `/privacy`/`/terms`); at-rest/Pro-тариф (ADR 0003, «Последствия»); BotFather `/setprivacypolicy` после публикации политик.
5. **Доказательная проверка восстановления:** divergence при wipe/restore и `restoreFromServer` против живой функции (хенд-офф 01.12, «Не проверено»); `DatabaseNewerThanAppError` в прод-пути отката (Блок 1, `docs/handoff/2026-12-01-block1-merged.md` п.1); UI-прогон на телефоне (WebView ≠ jsdom).

## Исключено (решение владельца 03.12)

- AR-камера и распознавание дозы.
- Любые обещания автозвонка/автоуведомления (ADR 0001 §5, `ui-terms.md` запрет 3).
