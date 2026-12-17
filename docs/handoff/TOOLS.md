# TOOLS.md — реестр Skills и инструментов для USNEE

Каталог Skills большой; здесь только то, что реально применимо к USNEE, с пометкой статуса.
Правило: перед задачей выбрать Skill по назначению, после работы обновить строку.

## Использовано (доказано на практике)

| Skill | Где применён | Результат |
|---|---|---|
| loop | непрерывность 17.12 | настроен OpenCode automation `USNEE autopilot` (30 мин) |
| computer-use / browser | Supabase Dashboard, GitHub | сброс пароля БД, чтение логов функции |
| gh_grep | исходники supabase/cli | поведение `migration repair` без истории |
| context7 | документация Supabase/Telegram | Edge Functions routing, Postgres pooler |

## Планируется (по мере задач)

| Skill | Для чего |
|---|---|
| frontend-design, frontend-design-direction | визуальный слой: экраны, пустые состояния |
| motion-ui, animation-performance | микроанимации переходов, frame budget |
| frontend-a11y | доступность модалок, фокус, тап-зоны 44px |
| design-system, design-md | единый визуальный язык, токены |
| react-patterns, react-performance | качество компонентов и рендера |
| supabase-postgres-best-practices | RLS, индексы, миграции при расширении синка |
| security-review | аудит initData/replay/секретов при изменениях |
| webapp-testing, browser-qa, dogfood | e2e-прогон Mini App в браузере |
| pricing, paywalls, offers, launch | монетизация (ядро бесплатно, Plus за синк/инсайты) |
| onboarding, signup, churn-prevention | воронка первого запуска и удержание |
| analytics, ab-testing, conversion-tracking | измерение согласия и конверсии |
| seo-audit, ai-seo, programmatic-seo | видимость usnee.space и страниц политики |
| copywriting, copy-editing, humanizer | тексты UI/лендинга в тоне ui-terms.md |
| customer-research, competitor-profiling | интервью и витрины конкурентов |
| image, sketch, popular-web-designs | референсы и графика лендинга |
| docx, xlsx, pdf | экспорт отчётов/данных при необходимости |

## Не применять

- Skills для чужих доменов продаж (cold-email, prospecting, influencer-marketing) без явной задачи от владельца.
- Любые инструменты, требующие передачи секретов или production-доступа третьим сторонам.

## Правила безопасности

- Никаких платных инструментов и внешних сервисов без полномочий владельца.
- Секреты не покидают машину; в Skill-запросы не вставлять ключи и персональные данные.
