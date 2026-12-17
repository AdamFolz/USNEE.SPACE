# POSTGRES_URL Setup — Manual Step Required

## Status
- ✅ `BACKUP_KEY` configured (generated securely, 32 chars)
- ⏸️ `POSTGRES_URL` placeholder set, needs real value from Supabase Dashboard
- Проверено 17.12.2026: все прогоны `db-backup.yml` падают на шаге Dump; успешных прогонов не было.

## Action Required (Owner)
1. Open **Supabase Dashboard**: https://supabase.com/dashboard/project/ckikdzchiwrafribkpia/settings/database
2. Under **Connection string**, select **Session mode** (host `aws-1-eu-central-1.pooler.supabase.com:5432` — он же у подключения, которым работает CLI)
3. Copy the full `postgresql://...` string (с паролем БД)
4. Run:
   ```powershell
   $gh = "C:\Program Files\GitHub CLI\gh.exe"
   # Paste the connection string when prompted:
   & $gh secret set POSTGRES_URL --repo AdamFolz/USNEE.SPACE
   ```
5. Verify: `& $gh run list --workflow=db-backup.yml --limit 1`

## Verification
Once set, the next scheduled run (`30 3 * * *` daily at 03:30 UTC) or manual trigger will:
- ✅ Pass Guard secrets
- ✅ Run `pg_dump --format=custom`
- ✅ Encrypt with `BACKUP_KEY`
- ✅ Upload artifact (retention 30 days)
- ✅ Round-trip decrypt check

## Current State (17.12.2026)
- Последние прогоны (16.12 #49823137179, 15.12 #49675588945, dispatch 14.12 #49250403199):
  Guard ✅, Dump ❌ (placeholder URL), артефактов нет.
- Workflow ready, waiting for real `POSTGRES_URL`
