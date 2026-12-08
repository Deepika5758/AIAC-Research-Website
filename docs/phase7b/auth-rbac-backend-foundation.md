# Phase 7B.2: Authentication and RBAC Backend Foundation

| Item | State |
|---|---|
| JWT verification, auth dependencies, `GET /api/v1/auth/me`, CORS `PATCH` | **Implemented** (local code) |
| Backend tests (91) | **Passing, mocked** (synthetic keys, in-memory account repository) |
| Migration `002_member2_auth_rbac.sql` | **Proposed only**, not executed on Supabase (verified on disposable PGlite) |
| Live Supabase JWT / DB integration | **Not verified.** Fails closed (503) until configured and migrated. |

## 1. Files

| File | Purpose |
|---|---|
| `backend/app/core/security.py` | Stateless JWT verifier, trusted-config builder, JWKS key provider |
| `backend/app/core/dependencies.py` | `require_authenticated_user`, `get_current_account`, `get_current_user`, `require_active_account`, `require_roles`, `require_admin` |
| `backend/app/services/account_repository.py` | `AccountRepository` protocol and `SupabaseAccountRepository` (read-only, service-role PostgREST) |
| `backend/app/services/auth_service.py` | Builds the `/auth/me` response |
| `backend/app/schemas/auth.py` | `AuthMeResponse`, error envelope |
| `backend/app/routers/auth.py` | `GET /api/v1/auth/me` |
| `backend/app/core/application_status.py` | Pure transition matrix (no endpoint yet) |
| `backend/app/main.py` | `PATCH` added to CORS methods; auth router registered |
| `backend/app/core/config.py`, `backend/.env.example` | JWT config placeholders (no algorithm defaults) |
| `backend/requirements.txt` | `PyJWT[crypto]==2.12.1` |
| `backend/tests/test_auth_security.py`, `test_auth_api.py`, `test_application_status.py`, `auth_test_utils.py` | Tests and test-only helpers |

## 2. Token verification (`security.py`)

1. The `Authorization: Bearer <token>` header is required. Anything else returns 401 before any DB access.
2. The token is at most 8 KB and must have 3 segments.
3. Header `alg` must be in the **configured** allowlist. `none`, and any algorithm not configured, are rejected. The verifier then calls `jwt.decode(..., algorithms=[alg])` with exactly that one trusted algorithm.
4. Header `jku`, `x5u`, `jwk`, `x5c` and `crit` are rejected. Keys come only from the configured JWKS URL or the configured HS256 secret.
5. **Asymmetric:** `kid` is required and the key comes from a bounded JWKS cache:
   - 10-minute TTL.
   - Unknown `kid` triggers at most one refresh per 30 s (no flooding).
   - Fetches use a 5 s timeout and no redirects.
   - JWKS entries that are private (`d`) or symmetric (`k`) are ignored.
   - The key's algorithm must equal the token's `alg`.
6. Signature, `exp`, `nbf`, `iat` (not in the future), `iss` (exact) and `aud` are checked, with configurable leeway (default 30 s, max 120 s). `exp`, `iat`, `sub`, `iss` and `aud` are required.
7. `sub` must be a canonical UUID. Tokens with `role` other than `authenticated` (anon or service keys) and `is_anonymous=true` are rejected.
8. The verifier returns only `AuthIdentity(auth_user_id, email, session_id)`. No role or metadata from the token is passed on.

The verifier is **stateless**: it makes no Supabase client calls and never mutates the shared client session. There is no password handling.

## 3. JWT configuration required before live activation

| Variable | Asymmetric (ES256 / RS256) | Legacy HS256 |
|---|---|---|
| `SUPABASE_JWT_ALGORITHMS` | `ES256` **or** `RS256` (as verified) | `HS256` |
| `SUPABASE_JWT_ISSUER` | `https://<ref>.supabase.co/auth/v1` (verify against a real token's `iss`) | same |
| `SUPABASE_JWT_AUDIENCE` | `authenticated` (verify) | same |
| `SUPABASE_JWKS_URL` | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` (https only) | not used |
| `SUPABASE_JWT_SECRET` | not used | Legacy JWT secret, at least 32 chars. **Never** the anon or service-role key (both are rejected). |
| `SUPABASE_JWT_LEEWAY_SECONDS` | 0–120, default 30 | same |

If configuration is missing or unsafe (for example mixed HS and ES/RS algorithms, http URLs, or an API key used as the secret), every protected endpoint returns **503 `AUTH_UNAVAILABLE`**.

**Verification steps (read-only, with Member 1):**
1. Supabase Dashboard, Project Settings, JWT Keys: note whether the current key is ECC (P-256), RSA or the legacy secret.
2. `GET <SUPABASE_URL>/auth/v1/.well-known/jwks.json` (public): confirm the `kty`/`crv`/`alg` and `kid` values.
3. Decode the **header and payload only** of a real Dev access token (no signature verification needed for inspection) to confirm `alg`, `kid`, `iss` and `aud`.
4. Only then fill in `backend/.env`. Never commit it.

## 4. Database-backed authorization (`dependencies.py`)

| Condition | Result |
|---|---|
| Missing or invalid token | 401 `INVALID_TOKEN` + `WWW-Authenticate: Bearer` |
| JWT config missing or unsafe, or JWKS unreachable | 503 `AUTH_UNAVAILABLE` |
| Account lookup fails (no credentials, missing tables, network) | 503 `AUTH_UNAVAILABLE` (no internals) |
| No `user_accounts` row | 403 `ACCOUNT_PROVISIONING_REQUIRED` |
| `inactive` / `suspended` | 403 `ACCOUNT_DISABLED` |
| Unknown status value | 403 `ACCOUNT_NOT_ELIGIBLE` |
| 0 or >1 role rows, or a non-canonical role | 403 `ROLE_NOT_ASSIGNED` (>1 is logged as an integrity error) |
| `pending` on an operational route | 403 `ACCOUNT_PENDING` |
| Role not allowed | 403 `INSUFFICIENT_ROLE` |

Role and status are read from `user_accounts` and `account_roles` on **every** request. JWT `app_metadata` / `user_metadata`, role headers and client-supplied IDs are never consulted. There is no fallback or default role, and the production path never auto-creates an account.

**Deviation from Phase 7A:** a missing account returns **403**, not 404. Self-provisioning (`/auth/provision`) no longer exists in the application-first model, and Task 6 requires 403 for an identity with no account. The structured code `ACCOUNT_PROVISIONING_REQUIRED` is unchanged so the frontend can branch on it.

## 5. API contract: `GET /api/v1/auth/me`

- **Allowed:** `pending` (minimal profile) and `active` accounts.
- **Response headers:** `Cache-Control: no-store`.

```json
{
  "user_id": "<user_accounts.id>",
  "person_id": "<people.id or null>",
  "full_name": "…", "email": "…",
  "usn_or_employee_id": null, "department": "…", "account_category": "student_applicant",
  "account_status": "active",
  "role": "scholar",
  "pod_scope": "assigned",
  "pods": [{"pod_id": "…", "pod_badge": "POD 01", "pod_name": "…", "assignment_role": "researcher"}],
  "permissions": ["view_own_profile", "edit_own_profile", "view_assigned_pods", "…"]
}
```

- **Pending accounts:** `pods = []`, `pod_scope = "none"`, `permissions = ["view_own_profile"]`.
- **Not returned:** `auth_user_id`, tokens, claims or secrets.
- **`pods`:** a list of directory assignments only. The role-to-`assignment_role` mapping is **still PENDING CONFIRMATION** (`docs/phase7a/pod-permission-mapping.md`).
- **`permissions`:** UI hints only. Server enforcement always uses the dependencies above.
- **Status codes:** 200, 401, 403, 503.

## 6. Tests and how to run them

```powershell
cd backend
python -m venv venv; .\venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m unittest discover -s tests -v      # 91 tests
```

Migration check (disposable, in-memory; never touches Supabase): see the header of `proposed-migrations/verify_002_pglite.mjs`. Result: 42/42.

## 7. Remaining live integration blockers

1. Member 1 approves and applies migration `002`, including the `[APPROVAL REQUIRED: ACCESS CONTROL]` section. Before that, re-check live `pg_constraint`, `pg_trigger` and `role_table_grants` on `student_applications`.
2. Verify the Dev JWT algorithm, JWKS, `iss` and `aud` (section 3), then configure `backend/.env`.
3. **Bootstrap the first admin.** No accounts exist yet. This needs an approved, audited, out-of-band procedure: create one Auth user via the dashboard invite, then insert `user_accounts` (`active`) and `account_roles` (`admin`) plus an audit row in one transaction. Not done here.
4. Confirm the role-to-`person_pods.assignment_role` mapping for pod scope.
5. Confirm whether Pod Leads may shortlist (see `design-clarifications.md` B).
6. Wire the frontend `auth/login.html` to `/auth/me`. That is the next phase.

## 8. Security limitations

- **Revocation:** access tokens remain cryptographically valid until `exp`. Suspension is enforced immediately by the live DB status check, but there is no server-side session revocation yet (`POST /auth/logout` is deferred).
- **Existing RLS:** existing `student_applications` policies are untouched and still trust `app_metadata.role`. They are only safe because the backend never sets `app_metadata.role`. Member 1 should consider revising them separately.
- **Service-role key:** this key bypasses RLS. Its safety depends on FastAPI dependencies running before every privileged query, and on keeping the key backend-only.
- **JWKS fetch:** if the JWKS endpoint is down when the cache is empty, auth is unavailable (503, fail closed). There is no persistent key cache.
- **Audit table owner:** `postgres` can still disable triggers or drop the audit table. This is an operational control.
- **Thread safety:** the shared Supabase client is used for read-only queries from threadpool workers, as the existing application service already does. Concurrency was not load-tested.
