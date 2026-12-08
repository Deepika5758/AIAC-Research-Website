# Phase 7A — Session-Handling, JWT Verification & Provisioning Recovery Design

**Document Type:** Security & Runtime Flow Specification (**PROPOSED — Not Implemented**)  
**Frontend Auth:** Supabase JS Auth (`signUp`, `signInWithPassword`, session refresh, `signOut`)  
**Backend Verification:** FastAPI Bearer token validation + live PostgreSQL `user_accounts` / `account_roles` checks

---

## 1. Existing Project Configuration & SDK Verification Findings

Inspecting the repository and local Python environment established:
1. **`backend/requirements.txt`:** Lists `fastapi==0.162.2`, `uvicorn==0.54.0`, `supabase==2.33.0`, `python-dotenv==1.2.4`, and `psycopg2-binary==2.9.13`. Neither `PyJWT` nor `cryptography` is listed yet.
2. **`backend/app/core/config.py` and `backend/.env.example`:** Contain **no** `SUPABASE_JWT_SECRET`, **no** `SUPABASE_JWKS_URL`, and **no** configured JWT signing algorithm (`HS256`, `RS256`, or `ES256`).
3. **Local `supabase` SDK status:** `supabase==2.33.0` is **not installed** in the local Python environment (`pip show supabase` returned `Package(s) not found`, and `backend/venv` does not exist).

Because neither the live `AIAC-Research-Lab-Dev` Auth settings nor the installed `supabase==2.33.0` package could be inspected locally:
- **No specific JWT signing algorithm is assumed** ahead of Dev inspection.
- **The exact server-side session-revocation API signature is marked `PENDING SDK VERIFICATION`** (see Section 4.4).

---

## 2. End-to-End Lifecycle Flow

```text
[Browser: Supabase JS Auth]                    [FastAPI Backend]                          [PostgreSQL + Supabase Auth]
1. signUp() + email confirm link ──────────────────────────────────────────────────────►  auth.users (email_confirmed_at set)
2. POST /api/v1/auth/provision (Bearer) ─────► Verify JWT + atomic DB provision ───────►  user_accounts(pending) + account_roles(student, 1:1) + audit + outbox
3. signInWithPassword() ─────────────────────►                                            Returns access_token + refresh_token
4. API request (Authorization: Bearer JWT) ──► 5. Verify JWT (sig, exp, iss, aud, alg)
                                               6. Resolve auth_user_id ─► user_accounts
                                               7. Live DB check: account_status & role
                                               8. If missing row ─► 404 / 403 + log
                                               9. If pending ─► 200 on /auth/me, 403 elsewhere
                                              10. If inactive/suspended ─► 403 ALWAYS
```

---

## 3. JWT Verification & Signing-Key Rotation Design

Every protected request entering `get_current_auth_identity()` must validate the Bearer token:

1. **Header & Token Format Check:** Require `Authorization: Bearer <token>`. Missing, empty, or malformed headers return `401 Unauthorized` (`WWW-Authenticate: Bearer`).
2. **Algorithm Allowlist:** Validate the JWT header `alg` against an explicit allowlist matching the verified Supabase Dev configuration (e.g., `["ES256", "RS256"]` for JWKS, or `["HS256"]` only if Dev explicitly uses legacy symmetric signing). Reject `alg: "none"` and unexpected algorithms with `401`.
3. **Signature & Key Discovery (JWKS + Rotation Handling):**
   - **Asymmetric signing (`ES256` / `RS256`, if confirmed on Dev):**
     - Fetch public keys from `<SUPABASE_URL>/auth/v1/.well-known/jwks.json` into a bounded-TTL cache (e.g., 10–15 minutes).
     - Match the token header `kid` against cached JWKs.
     - **Key rotation handling:** If a token carries an **unknown `kid`**, perform a single rate-limited JWKS refresh (e.g., 30-second cooldown to prevent JWKS-flooding DoS). Verify against the refreshed key set; if still unmatched or invalid, return `401 Unauthorized`.
   - **Symmetric signing (`HS256`, if confirmed on Dev):** Verify using backend-only `SUPABASE_JWT_SECRET` (never exposed to frontend); support key rotation via dual-secret overlap if rotated.
   - **Network-backed alternative:** `auth.get_user(access_token)` using a per-request client or direct HTTP call (never mutating shared singleton `_supabase_client`).
4. **Standard Claims Validation:**
   - **`exp`:** Reject expired tokens (`401`), allowing bounded clock skew (e.g., ≤ 30 seconds).
   - **`iss`:** Must match `<SUPABASE_URL>/auth/v1`.
   - **`aud`:** Must match `"authenticated"`.
   - **`sub`:** Must parse as a valid UUID (`auth.users.id`).
5. **Claim Trust Boundary:** Never trust `user_metadata` for security decisions, and never trust `app_metadata.role` or `app_metadata.account_status` without checking live PostgreSQL state.

---

## 4. Session Refresh, Logout, Status Enforcement & Provisioning Recovery

### 1. Registration & Email Verification
- `auth/register.html` calls `supabase.auth.signUp()` with non-privileged fields only.
- `auth.users.email_confirmed_at` remains `NULL` until the user confirms email.
- Frontend calls `POST /api/v1/auth/provision` (or `recover-provisioning` post-confirmation) to create `user_accounts` (`account_status = 'pending'`) and the single `account_roles` row (`role = 'student'`).

### 2. Token Refresh & Frontend Logout
- **Refresh:** Supabase JS Auth refreshes tokens automatically via `getSession()` / `onAuthStateChange`. Because Supabase JS defaults to `localStorage` persistence, strict XSS hygiene (`escapeHtml`, no unsafe `innerHTML`, CSP) is mandatory.
- **Frontend Logout:** Calls `await supabase.auth.signOut()` to clear browser session tokens and redirects to `auth/login.html`.

### 3. Live PostgreSQL Account-Status & Role Checks
After JWT verification resolves `auth_user_id` → `public.user_accounts` + `public.account_roles` (Model A: 1:1):

| Live PostgreSQL State | `GET /api/v1/auth/me` | Protected Operational / Admin Routes |
| :--- | :--- | :--- |
| **`account_status == 'active'`** | `200 OK` | Permitted if `account_roles.role` and `person_pods` scope pass; else `403`. |
| **`account_status == 'pending'`** | `200 OK` (`account_status: "pending"`, empty `pods`) | **`403 Forbidden`** (`"Account is pending administrator approval."`). |
| **`account_status == 'inactive'`** | **`403 Forbidden`** (`"Account is inactive."`) | **`403 Forbidden`**. |
| **`account_status == 'suspended'`** | **`403 Forbidden`** (`"Account is suspended."`) | **`403 Forbidden`**. |
| **Missing `user_accounts` row** | **`404 Not Found`** (`code: "ACCOUNT_PROVISIONING_REQUIRED"`) | **`403 Forbidden`** (logged as `provisioning_missing_detected`; zero default role assigned). |

### 4. Server-Side Logout & Global Session Revocation (`PENDING SDK VERIFICATION`)
- **Unverified SDK Signature Notice:** Because `supabase==2.33.0` is not installed locally, the exact parameters accepted by `supabase_admin.auth.admin.sign_out(...)` could **not** be verified against the installed package.
  - In `supabase-py` / `gotrue` admin APIs, `admin.sign_out` frequently takes a **user `jwt`** (`sign_out(jwt, scope="global")`) rather than `auth_user_id`. **Do not assume `auth.admin.sign_out(auth_user_id, scope="global")` is valid in `supabase==2.33.0`.**
  - **Required action before Phase 7B (`PENDING SDK VERIFICATION`):** Inspect `inspect.signature(SyncGoTrueAdminAPI.sign_out)` in an installed `supabase==2.33.0` environment:
    - For `POST /api/v1/auth/logout` (where the caller sends their own `Authorization: Bearer <jwt>`), verify passing the caller's `jwt` to `admin.sign_out(jwt, scope=...)` or calling `supabase.auth.sign_out()`.
    - For Admin suspension/deactivation (where the Admin does **not** possess the target user's JWT, only `auth_user_id`), verify whether `supabase==2.33.0` provides a `user_id`-based session revocation method, or whether the backend must invoke the Supabase Auth Admin REST / PostgreSQL `auth.sessions` revocation approach approved by Member 1.
- **Unexpired Access-Token Guarantee:** Even after global refresh-session revocation succeeds, already-issued access JWTs remain valid until `exp`. **FastAPI's live PostgreSQL `check_account_status()` on every request is therefore the primary enforcement mechanism**, denying `suspended` and `inactive` accounts immediately (`403`) regardless of JWT `exp`.

### 5. Missing Account Provisioning Recovery
- When `get_current_account()` finds no `user_accounts` row for a valid `auth_user_id`, FastAPI logs `provisioning_missing_detected`, returns `404` (`ACCOUNT_PROVISIONING_REQUIRED`) on `/auth/me`, and never assigns a default role.
- `POST /api/v1/auth/recover-provisioning` checks `email_confirmed_at IS NOT NULL`, atomically inserts `user_accounts` (`pending`), `account_roles` (`student`), `rbac_audit_logs`, and `auth_sync_outbox` idempotently.

---

## 5. Failure Scenarios & HTTP Status Summary

| Failure Scenario | Expected HTTP Status | Resulting Behavior |
| :--- | :--- | :--- |
| Missing or malformed `Authorization` header | `401 Unauthorized` | Rejected before DB query. |
| Invalid signature, wrong `iss`/`aud`, `alg: none`, or expired JWT | `401 Unauthorized` | Rejected by JWT verifier. |
| Rotated signing `kid` not yet in cache | `200` (if in refreshed JWKS) / `401` (if absent) | Rate-limited JWKS refresh handles rotation; invalid `kid` rejected. |
| Missing `user_accounts` record | `404` (`/auth/me`) / `403` (protected) | Logged; no default role assigned; recovery allowed only if email verified. |
| `pending` user calls `/api/v1/admin/*` or pod endpoints | `403 Forbidden` | Denied by `check_account_status()`. |
| `suspended` / `inactive` user sends unexpired JWT | `403 Forbidden` | Denied immediately by live PostgreSQL check. |
| Unverified email calls `/auth/recover-provisioning` | `403 Forbidden` | Blocks unverified profile creation/linking. |
