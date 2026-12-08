# Phase 7B.5: Live Supabase Integration Runbook (AIAC-Research-Lab-Dev)

Every step below is **manual** and done by the authorized operator. Nothing here has been run against Supabase. Do the steps in order; each one has a stop condition.

| File | Purpose |
|---|---|
| `01_preflight_readonly.sql` | Read-only checks before migrating (Q1–Q11) |
| `../proposed-migrations/002_member2_auth_rbac.sql` | The migration (one transaction) |
| `02_post_migration_verify_readonly.sql` | Read-only checks after migrating (V1–V9) |
| `03_bootstrap_first_admin.sql` | One-time, audited first-admin bootstrap (placeholders) |
| `live_smoke_test.ps1` | Read-only live API smoke test with a real login |
| `verify_live_sql_pglite.mjs` | Local disposable check of the SQL files above (14/14) |

---

## 0. Local checks (no Supabase needed, run any time)

```powershell
cd C:\Users\harsh\OneDrive\Desktop\AIAC-WEBSITE-main_updated_ui\AIAC-WEBSITE-main\backend
.\venv\Scripts\Activate.ps1          # if blocked: Set-ExecutionPolicy -Scope Process Bypass
python -m pip install -r requirements.txt   # only if dependencies changed / fresh venv
python -m pytest -q                         # expect: 200 passed
```

---

## 1. Migration readiness (review result)

| Check | Result |
|---|---|
| Public application submission | Compatible. `POST /api/v1/applications/` inserts with the service-role client and never sends the new columns. The new columns are NULL or default to `status='submitted'` / `application_category='student_applicant'`. The INSERT trigger only rejects a non-`submitted` start. The backend already normalizes the email to lower case and the USN to upper case. |
| Existing RLS / policies / grants | Not touched. §6, §7.4 and §8.11 revoke and grant **only on new objects**. The PGlite snapshot is byte-identical before and after. Q7–Q9 vs V5–V7 prove the same thing live. |
| New private tables | RLS on, **zero policies**. `anon` and `authenticated` have no privileges. `service_role` gets SELECT/INSERT/UPDATE (DELETE only on `account_pod_assignments`). The audit and review tables are SELECT/INSERT plus append-only triggers. |
| Admin-only authorization | All 9 `admin_*` functions re-check under lock that the actor is an **active admin**. The 7B.3 functions do this inline. The 7B.4 functions call `aiac_require_active_admin`. The helpers (`aiac_*`) are `service_role`-only. |
| Provisioning / audit / pods | Included: `account_provisioning_requests` (§5, §8.4–8.7), `rbac_audit_logs` (§3), `application_reviews` (§7.1), `account_pod_assignments` (§8.2). |
| Transaction / failure | The whole file runs in `BEGIN … COMMIT`. The guard block aborts on missing prerequisites or a re-run. Any error rolls back everything. |
| Destructive changes | None. No DROP, DELETE or UPDATE of existing data. Only `ADD COLUMN` (constant defaults, so no table rewrite in PG ≥ 11), constraints, indexes and one trigger on `student_applications`. |

**PGlite vs. Supabase compatibility risks (check these live):**
1. **Platform roles.** PGlite used stub `anon`/`authenticated`/`service_role` roles and a stub `auth.users`. On Supabase, `REFERENCES auth.users` needs the SQL Editor's `postgres` role. That is the standard pattern, but it is unverified here.
2. **Auth user deletion is restricted.** `ON DELETE RESTRICT` on `auth.users` means deleting an Auth user that has an account fails in the dashboard. This is intended.
3. **Lock on `student_applications`.** The `ALTER TABLE` takes a brief exclusive lock. Apply when nobody is submitting.
4. **Error format.** PostgREST returns the custom SQLSTATEs (`AC403`…) as HTTP 400 with `code`/`message`. The backend maps these, but the live wire format is unverified.
5. **PostgREST schema cache.** After DDL, reload it (step 2.4) or the RPCs return `PGRST202`.
6. **Existing application data.** Rows inserted outside the backend may have a non-normalized email or USN. Q6 must be all zeros, or provisioning those rows fails with 503.
7. **Existing categories.** All existing applications get `application_category='student_applicant'`.
8. **Supabase Security Advisor.** It will flag "RLS enabled, no policy" on the 6 new tables. That is intentional: access goes through the backend only.
9. **SQL Editor prompt.** The Editor may show a "destructive operation" confirmation, because the file contains the words `TRUNCATE`/`REVOKE`. That is expected. The rollback section is commented out.

---

## 2. Apply migration 002 (SQL Editor)

Do this **only after Member 1 has approved** the migration, including every `[APPROVAL REQUIRED: ACCESS CONTROL]` section.

1. **Backup.** Dashboard → *Database → Backups*: confirm a recent backup exists. On the free plan only daily backups exist, so note the time.
2. **Preflight.** *SQL Editor → New query*, paste `01_preflight_readonly.sql`, then highlight **one query at a time** and *Run selected*.

   **STOP unless all of these hold:**
   - Q2 all `true`.
   - Q3 **zero rows**.
   - Q4 shows the 18 original columns.
   - Q5 lists no unexpected triggers.
   - Q6 is all `0`.
   - Q10 all `true`.
   - Q11 `with_app_metadata_role = 0`.

   **Export** Q7, Q8 and Q9 as CSV.
3. **Apply.** *New query* → open `docs/phase7b/proposed-migrations/002_member2_auth_rbac.sql` in your editor, select all, copy, paste into the SQL Editor and click **Run** once (the whole file, not a selection).
   - **Success:** "Success. No rows returned".
   - **Any error:** the transaction rolled back. Confirm with `SELECT to_regclass('public.user_accounts');` (should be `NULL`), copy the error message, and stop.
   - **Do not** run the commented ROLLBACK section.
4. **Reload the API schema cache.** Run `NOTIFY pgrst, 'reload schema';`. Alternatively use *Settings → API → Reload schema*.
5. **Verify.** Run `02_post_migration_verify_readonly.sql` query by query. The expected values are in the file comments.
   - V5, V6 and V7 must equal the Q7, Q8 and Q9 CSVs.
   - V1 must show `admin_functions = 9`.

---

## 3. Backend environment (`backend/.env`)

These are the only variable names the backend reads (`backend/app/core/config.py`). `backend/.env` is git-ignored (`.gitignore:10 *.env`, verified with `git check-ignore`).

| Variable | Value for Dev (verified) | Where in Supabase | Public / secret | Mandatory |
|---|---|---|---|---|
| `SUPABASE_URL` | `https://<PROJECT_REF>.supabase.co` | *Project Settings → Data API* (Project URL) | Public | **Yes** |
| `SUPABASE_KEY` | anon / publishable key | *Project Settings → API Keys* | Public | Yes (the `/health` `database_configured` flag; also guards against misuse as a JWT secret) |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role (legacy) or secret key | *Project Settings → API Keys* | **SECRET, backend only** | **Yes** (all DB access + Auth admin) |
| `SUPABASE_JWT_ALGORITHMS` | `ES256` | *Project Settings → JWT Keys* (current key ECC P-256) | Public | **Yes** |
| `SUPABASE_JWT_ISSUER` | `https://<PROJECT_REF>.supabase.co/auth/v1` | Project URL + `/auth/v1`; confirm the `iss` claim (step 5) | Public | **Yes** |
| `SUPABASE_JWT_AUDIENCE` | `authenticated` | The token `aud` claim | Public | Yes (defaults to `authenticated`) |
| `SUPABASE_JWKS_URL` | `https://<PROJECT_REF>.supabase.co/auth/v1/.well-known/jwks.json` | Public JWKS endpoint | Public | **Yes** (with ES256) |
| `SUPABASE_JWT_SECRET` | **leave empty** | n/a | Secret | No (HS256 only; not used with ES256) |
| `SUPABASE_JWT_LEEWAY_SECONDS` | `30` | n/a | Public | No (0–120) |
| `ALLOWED_ORIGINS` | e.g. `http://127.0.0.1:5500,http://localhost:5500` | Your frontend origin(s) | Public | No (has defaults) |
| `ENVIRONMENT`, `HOST`, `PORT` | `development`, `127.0.0.1`, `8000` | n/a | Public | No |
| `POD_SCOPE_ASSIGNMENT_ROLES` | **leave empty** | n/a | Public | No (no effect while Admin-only) |
| `SUPABASE_INVITE_REDIRECT_URL` | **leave empty for the demo** | *Authentication → URL Configuration → Redirect URLs* | Public | No. Only for provisioning. Empty means provisioning returns 503 `PROVISIONING_NOT_CONFIGURED` and **no emails are sent**. |

**ES256-only (as verified).**
- Do not list `HS256`: the backend refuses mixed algorithms.
- Tokens issued under the previous HS256 key are rejected with 401, so sign out and sign in again.
- Do **not** rotate or revoke keys.

**Configure the secrets locally, without pasting them into chat.**
```powershell
cd C:\Users\harsh\OneDrive\Desktop\AIAC-WEBSITE-main_updated_ui\AIAC-WEBSITE-main\backend
Copy-Item .env.example .env          # only if .env does not exist yet
notepad .env                          # paste values copied from the Supabase dashboard
git check-ignore -v .env              # must print a .gitignore rule
git status --short                    # .env must NOT appear
```

**Check the configuration without printing any secret.**
```powershell
python -c "from app.core.config import settings as s; [print(f'{k:32}', 'SET' if getattr(s,k) else 'EMPTY') for k in ('SUPABASE_URL','SUPABASE_KEY','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_JWT_ALGORITHMS','SUPABASE_JWT_ISSUER','SUPABASE_JWT_AUDIENCE','SUPABASE_JWKS_URL','SUPABASE_JWT_SECRET','SUPABASE_INVITE_REDIRECT_URL')]"
python -c "from app.core.config import settings; from app.core.security import build_jwt_config as b; c=b(settings); print('JWT config OK:', c.algorithms, c.issuer, c.audience)"
Invoke-RestMethod "https://<PROJECT_REF>.supabase.co/auth/v1/.well-known/jwks.json" | Select-Object -ExpandProperty keys | Select-Object kty, crv, alg, kid
```
- **Expected:** `SUPABASE_JWT_SECRET` and `SUPABASE_INVITE_REDIRECT_URL` are EMPTY and everything else is SET. JWT config OK shows `('ES256',)`. The JWKS lists `EC P-256 ES256`, which are public keys only.

**Frontend (for real browser login).** Set the public URL and anon/publishable key in `assets/js/auth/supabase-config.js`, or inject `window.AIAC_SUPABASE_CONFIG`. **Never** put the service-role or secret key there.

---

## 4. First admin (one time)

1. **Create the identity.** *Authentication → Users → Add user → Create new user*.
   - Enter the admin's email.
   - The admin types their own strong password; it is never shared.
   - Tick **Auto Confirm User**.
   - (*Send invitation* also works but sends an email.) Public sign-ups stay disabled.
2. **Review and run the bootstrap.** Open `03_bootstrap_first_admin.sql` and replace **only** the placeholders `<ADMIN_EMAIL>`, `<ADMIN_FULL_NAME>` and `<EMPLOYEE_ID_OR_EMPTY>`. Do this in the SQL Editor; don't save real values in the repo. Run the whole script once.
   - **Refusals:** it raises an error and changes nothing if:
     - the placeholders are unreplaced;
     - an admin already exists;
     - there is not exactly 1 matching Auth user;
     - the email is unconfirmed;
     - the user is banned or anonymous;
     - an account already exists for that identity, email or ID.
   - **On success:**
     - It creates an `active` account with exactly one `admin` role row.
     - It writes 2 audit rows (`account_created`, `role_assigned`, marked `bootstrap`).
     - It never touches `auth.users` and never handles passwords.
3. **Verify** with the commented SELECTs at the end of the script.

---

## 5. Start the backend and verify live

```powershell
cd C:\Users\harsh\OneDrive\Desktop\AIAC-WEBSITE-main_updated_ui\AIAC-WEBSITE-main\backend
.\venv\Scripts\Activate.ps1
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

In a **second** PowerShell window:
```powershell
Invoke-RestMethod http://127.0.0.1:8000/health          # status healthy, database_configured True
cd C:\Users\harsh\OneDrive\Desktop\AIAC-WEBSITE-main_updated_ui\AIAC-WEBSITE-main
powershell -ExecutionPolicy Bypass -File docs\phase7b\live-integration\live_smoke_test.ps1 -ProjectUrl https://<PROJECT_REF>.supabase.co
```

**What the smoke test does (read-only):**
1. Checks health.
2. Checks for a 401 without a token and with a bad token.
3. Does a real password sign-in. The password is entered as a SecureString; neither the password nor the token is printed.
4. Prints the token `alg`/`iss`/`aud` and warns unless they are ES256 / `<URL>/auth/v1` / `authenticated`.
5. Calls `/auth/me`.
6. For an active admin, calls GET on the application list, one application's detail and its provisioning status, then the users list (with `summary=true`) and the pods list.

**Optional live write test.** This changes Dev data and writes audit rows, so only use a **test application**:
```powershell
$H = @{ Authorization = "Bearer <paste token only in your own session>"; "Idempotency-Key" = [guid]::NewGuid().ToString() }
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:8000/api/v1/admin/applications/<APP_ID>/review" -Headers $H -ContentType "application/json" -Body '{"recommendation":"needs_followup","review_notes":"Live integration test"}'
```
Do **not** call `/provision` for the demo unless you intend to create a real Auth user and send a real invitation.

### Runs now vs. needs live setup
| Test | Needs |
|---|---|
| `pytest` (200), PGlite (149 + 14), `/health`, 401 without/with a bad token | Nothing live |
| JWT config check, JWKS fetch | `.env` JWT values (no migration) |
| `/auth/me` 200 | Migration 002 + bootstrap + `.env` (service key + JWT) |
| Admin endpoints | All of the above + an **active admin** session |
| Provisioning / invitations | All of the above + `SUPABASE_INVITE_REDIRECT_URL` + Auth email setup (sends real email) |

### Diagnosing errors
| Response | Likely cause | Check |
|---|---|---|
| `/health` `database_configured: false` | `SUPABASE_URL` / `SUPABASE_KEY` empty or still placeholders | The variable check in step 3 |
| 401 `INVALID_TOKEN` | Expired token; old HS256 token; `iss`/`aud` mismatch; token from another project | Sign in again; smoke test step 4 warnings; `SUPABASE_JWT_ISSUER` has no trailing `/` |
| 503 `AUTH_UNAVAILABLE` | JWT config missing or invalid; JWKS unreachable; account lookup failed (migration not applied or wrong service key) | Uvicorn log (exception type only); the JWT config check; `Invoke-RestMethod` on the JWKS URL; V1 |
| 403 `ACCOUNT_PROVISIONING_REQUIRED` | No `user_accounts` row for this Auth user | Bootstrap not run, or it targeted another email |
| 403 `ROLE_NOT_ASSIGNED` | Missing or multiple role rows | `SELECT * FROM account_roles WHERE account_id=…` |
| 403 `ACCOUNT_PENDING` / `ACCOUNT_DISABLED` | Account status | `user_accounts.account_status` |
| 403 `INSUFFICIENT_ROLE` | Not an admin (expected for other roles: Admin-only release) | `/auth/me` `role` |
| 503 `SERVICE_UNAVAILABLE` on admin endpoints | RPC or table not visible to PostgREST (`PGRST202`/`PGRST200`), schema cache stale, embed ambiguity, wrong service key | Run `NOTIFY pgrst, 'reload schema';`; V1, V3, V8; uvicorn log error code |
| Browser CORS error | Frontend origin not in `ALLOWED_ORIGINS` | Add the exact origin and restart uvicorn |
