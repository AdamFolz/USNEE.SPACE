# POSTGRES_URL Setup — Manual Step Required

## Status
- ✅ `BACKUP_KEY` configured (generated securely, 32 chars)
- ⏸️ `POSTGRES_URL` placeholder set, needs real value from Supabase Dashboard

## Action Required (Owner)
1. Open **Supabase Dashboard**: https://supabase.com/dashboard/project/ckikdzchiwrafribkpia/settings/database
2. Under **Connection string**, select **Session mode** (or Transaction mode for pooler)
3. Copy the full `postgresql://...` string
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

## Current State (14.12.2026)
- Last run #49250403199: Guard ✅, Dump ❌ (placeholder URL expected)
- Workflow ready, waiting for real `POSTGRES_URL`
