# Supabase Migration & Function Deploy — Manual Steps Required

## Prerequisites
- Supabase CLI installed: `npm install -g supabase` ✅
- Access to Supabase Dashboard (logged in)

## Status (17.12.2026, проверено read-only)
- ✅ Supabase CLI авторизован, проект слинкован (`supabase projects list`).
- ✅ Edge Function `sync-operations` задеплоена 17.12 (ACTIVE, version 5); исходник в проде = HEAD `index.ts`.
- 🔴 GET-маршруты данных в проде не достижимы (`GET /api/sync/entries` → пинг `{"status":"ok","operations":5}`).
  Причина локализована в разборе пути; фикс `195ad84` ждёт повторного деплоя (согласование владельца).
- ⏸️ Migration `0002_init_data_replay.sql` НЕ применена: `public.init_data_hashes` отсутствует.
- ⏸️ Migration history пуста: схемы `supabase_migrations` нет; baseline 0001 через `migration repair` ждёт согласования.
- 🔴 «Восстановить с сервера» на проде получает пустоту → restore не работает до п. выше.

## Required Actions

### 1. Login to Supabase CLI
```powershell
supabase login
# Opens browser, authorize, CLI will save token
```

### 2. Link Project
```powershell
cd M:\USNEE.SPACE\app
supabase link --project-ref ckikdzchiwrafribkpia
```

### 3. Apply Migration 0002
```powershell
# Check current migrations:
supabase db remote list

# Apply if 0002 is missing:
supabase db push
# Or via Dashboard: SQL Editor → paste content of supabase/migrations/0002_init_data_replay.sql → Run
```

**Migration 0002 creates:**
- Table `init_data_hashes` (init_data_hash, user_id, auth_date, created_at)
- Index on `user_id` and `auth_date`
- Enables replay attack protection (ADR 0001 requirement)

### 4. Deploy Edge Function
```powershell
cd M:\USNEE.SPACE\app
supabase functions deploy sync-operations --project-ref ckikdzchiwrafribkpia
```

**What changes:**
- Production function will handle `/api/sync/entries`, `/api/sync/batches`, `/api/sync/batch-movements`, `/api/sync/profiles`
- GET requests return actual data (not just `{"status":"ok","operations":5}`)
- «Восстановить с сервера» will work correctly
- Replay protection via `init_data_hashes` becomes active

### 5. Verify
```powershell
# Test restore endpoint:
curl https://ckikdzchiwrafribkpia.supabase.co/functions/v1/sync-operations/api/sync/entries

# Should return: {"entries":[...]} or {"entries":[]} if no data
# NOT: {"status":"ok","operations":5}
```

## Alternative: Dashboard UI
If CLI fails:
1. **Migration**: Dashboard → SQL Editor → paste `0002_init_data_relay.sql` → Run
2. **Function**: Dashboard → Edge Functions → sync-operations → Edit → paste `index.ts` content → Deploy

## Safety Notes
- Migration 0002 is **additive only** (CREATE TABLE IF NOT EXISTS, no data modification)
- Function deployment is **atomic** (old version serves until new one is healthy)
- Both operations are **reversible** (rollback via Dashboard or `supabase db reset --linked`)

## Post-Deploy Checklist
- [ ] Table `init_data_hashes` exists: `SELECT * FROM init_data_hashes LIMIT 1;`
- [ ] Function responds with data: `GET /api/sync/entries` → `{"entries":[]}`
- [ ] Replay protection works: same `initData` twice → second returns 401 `REPLAY_DETECTED`
- [ ] Restore from server in app works (creates record → delete locally → restore → record appears)

---
Created: 14.12.2026
Blocker for: Production sync, server restore, replay protection
