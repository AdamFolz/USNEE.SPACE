# POSTGRES_URL Setup

## Status (17.12.2026)
- ✅ `BACKUP_KEY` configured.
- ✅ `POSTGRES_URL` configured (Session pooler, tenant-пользователь); пароль БД пересоздан через Dashboard.
- ✅ Прогон `#49967029154` зелёный целиком: dump → verify → encrypt → upload → decrypt round-trip →
  restore в эфемерный postgres 17.
- ✅ TLS проверяется по корневому CA Supabase (`supabase/prod-ca-2021.crt`).

## Где лежит актуальный URL
`C:\Users\Jonson\usnee-db-connection-DELETE-AFTER-SAVING.txt` — перенести в менеджер паролей и удалить файл.

## Проверка
```powershell
$gh = "C:\Program Files\GitHub CLI\gh.exe"
& $gh run list --workflow=db-backup.yml --repo AdamFolz/USNEE.SPACE --limit 1
```

## История (до 17.12.2026)
- Все прогоны падали на шаге Dump: placeholder URL, затем pg_dump 18 без `--single-transaction`,
  затем `POSTGRES_URL` не передавался в env шага, затем TLS (частный CA Supabase) и tenant-суффикс.
  Каждый дефект исправлен отдельным коммитом в `.github/workflows/db-backup.yml`.

