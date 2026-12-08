# Phase 7A — Final API Contracts & FastAPI Authorization Dependency Design

**Document Type:** Backend API & Dependency Specification (Proposed — Not Implemented)  
**Path Identifiers:** Admin user endpoints use `user_accounts.id` as `{user_id}`, never `auth.users.id`.  
**Existing Endpoints Preserved:**
- `GET /` (root metadata — public)
- `GET /health` (health check — public)
- `POST /api/v1/applications/` (public intake submission in `backend/app/routers/applications.py`)

---

## Global Conventions & Required Shared Backend Coordination

- **Authentication Header:** `Authorization: Bearer <supabase_access_token>` (issued by Supabase JS Auth).
- **Schema Validation:** All Pydantic v2 request models use `ConfigDict(extra="forbid")` (matching `ApplicationCreate`) so unexpected keys like `role`, `account_status`, or `is_admin` fail with `422`.
- **Error Envelope:** FastAPI `HTTPException(status_code=..., detail=...)`. Structured `detail` objects (`{"code": "...", "message": "..."}`) are used when the frontend must branch (such as missing account provisioning).
- **Required Shared Backend Change — CORS `PATCH` Method (`backend/app/main.py`):**
  - Inspecting `backend/app/main.py` (line 27) shows `CORSMiddleware` currently configures:
    `allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"]`
  - `"PATCH"` is missing. Because browser preflight `OPTIONS` requests for `PATCH /api/v1/admin/users/{user_id}/role`, `PATCH /api/v1/admin/users/{user_id}/status`, and `PATCH /api/v1/admin/applications/{application_id}/status` will be blocked without `"PATCH"`, adding `"PATCH"` to `allow_methods` is a **required backend integration change**.
  - `backend/app/main.py` belongs to the shared backend foundation and **must not be modified** during Phase 7A; coordinate this change with Member 1 for Phase 7B.

---

## Reusable FastAPI Authorization Dependency Design *(Proposed — Do Not Implement Yet)*

Protected FastAPI routes compose a sequential dependency pipeline before executing handler logic:

```text
get_current_auth_identity()
  → get_current_account()
    → check_account_status()
      → get_current_role()
        → check_pod_permission()   [when route accesses pod-scoped resources]
          → Endpoint execution
```

### Dependency Responsibilities & Expected Failures

| Dependency | Responsibility | Returns / Passes Forward | Expected Failures & Status Codes |
| :--- | :--- | :--- | :--- |
| **1. `get_current_auth_identity()`** | Extracts `Bearer` token, verifies JWT signature (via configured Supabase signing method / JWKS), validates `exp`, `iss`, `aud`, and extracts `sub` (`auth_user_id`). Never trusts `user_metadata` or unverified tokens. | Verified `AuthIdentity(auth_user_id, email, email_confirmed_at, raw_claims)` | • Missing/malformed header → `401`<br>• Invalid signature, untrusted `alg`, bad `iss`/`aud`, or expired `exp` → `401` |
| **2. `get_current_account()`** | Queries `public.user_accounts` by `auth_user_id` (read-only lookup). Never auto-creates a row or assigns a default role. | `UserAccount` (`id`, `auth_user_id`, `person_id`, `account_status`, `email`, etc.) | • Missing `user_accounts` row → logs `provisioning_missing_detected` and raises `404` (`code: "ACCOUNT_PROVISIONING_REQUIRED"`) on `/auth/me`, or `403` on protected routes |
| **3. `check_account_status()`** | Evaluates live `user_accounts.account_status` from PostgreSQL (ignoring stale JWT metadata). Configurable policy: `/auth/me` allows `pending` + `active`; all operational/admin dependencies require `active` only. | Verified `UserAccount` passing status policy | • `inactive` or `suspended` → `403` (`"Account is inactive or suspended."`) even if JWT is unexpired<br>• `pending` on operational/admin endpoints → `403` (`"Account is pending administrator approval."`) |
| **4. `get_current_role()`** *(and `require_roles(*allowed)`) | Queries `public.account_roles` (`WHERE account_id = :id` — Model A: strictly 1 row per account). Verifies **exactly one** valid canonical role exists (`admin`, `faculty`, `pod_lead`, `scholar`, `student`) and checks membership in `allowed`. | Canonical `role` string (`admin` \| `faculty` \| `pod_lead` \| `scholar` \| `student`) | • `0` or `>1` role rows → fails closed (`500`/`403`, logged as integrity error; never falls back to a role)<br>• Insufficient global role → `403` (`"Insufficient role permissions."`) |
| **5. `check_pod_permission()`** | Used on pod-scoped routes (`faculty`, `pod_lead`, `scholar`). `admin` passes globally. For scoped roles, checks `user_accounts.person_id` is non-null and queries `public.person_pods` for the confirmed `assignment_role` matching the target `pod_id`. | Authorized `pod_ids` set or verified target `pod_id` | • Scoped role with `person_id = NULL` or zero pod assignments → `403` (`"No pod assignment found for scoped access."`)<br>• Target `pod_id` outside user's assigned pods → `403` (`"Access outside assigned pod is denied."`) |

### Endpoint-to-Dependency Matrix

| Endpoint | `get_current_auth_identity` | `get_current_account` | `check_account_status` | `get_current_role` / `require_roles` | `check_pod_permission` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `POST /api/v1/auth/provision` *(Pattern A)* | Required | Must **not** fail if missing (idempotent create) | N/A (creates `pending`) | N/A (creates `student`) | N/A |
| `POST /api/v1/auth/recover-provisioning` | Required (`email_confirmed_at` checked) | Checks if already exists (idempotent) | N/A | N/A | N/A |
| `GET /api/v1/auth/me` | Required | Required (`404` if missing) | Allows `pending` & `active`; denies `inactive`/`suspended` | Reads role (`pending` gets minimal profile) | Loads assigned pods if `active` & linked |
| `POST /api/v1/auth/logout` | Required | Optional | Any authenticated user | N/A | N/A |
| `GET /api/v1/admin/users` & `/{user_id}` | Required | Required | **`active` only** | `admin`, or `faculty` *(scoped)* | Required when caller is `faculty` |
| `PATCH /api/v1/admin/users/{user_id}/role` | Required | Required | **`active` only** | **`admin` only** | Global (`admin`) |
| `PATCH /api/v1/admin/users/{user_id}/status` | Required | Required | **`active` only** | **`admin` only** | Global (`admin`) |
| `GET /api/v1/admin/applications` | Required | Required | **`active` only** | `admin`, `faculty`, `pod_lead` | Required for `faculty` / `pod_lead` |
| `POST /api/v1/admin/applications/{id}/review` | Required | Required | **`active` only** | `admin`, `faculty`, `pod_lead` | Required for `faculty` / `pod_lead` |
| `PATCH /api/v1/admin/applications/{id}/status` | Required | Required | **`active` only** | **`admin` only** | Global (`admin`) |

---

## 1. Registration & Account Provisioning

### `POST /api/v1/auth/provision` *(Pattern A — Recommended)* or `POST /api/v1/auth/register` *(Pattern B)*
- **Pattern A (Supabase JS `signUp` + Authenticated Provisioning):** Frontend signs up via Supabase JS Auth, then sends its Bearer token to `POST /api/v1/auth/provision` (extracting `auth_user_id` and `email` strictly from the verified Auth identity).
- **Pattern B (FastAPI Signup Facade):** Public endpoint wrapping Supabase Auth `sign_up` + atomic PostgreSQL provisioning (requires `email` and `password` in request).
- **Request Model (`AccountProvisionRequest`):**
```json
{
  "full_name": "Ananya R. Joshi",
  "usn_or_employee_id": "1BM23CS015",
  "department": "Department of CSE",
  "account_category": "student_applicant",
  "research_interests": "Indic NLP, quantized edge vision",
  "terms_accepted": true
}
```
- **Validation & Security Checks:** Rejects `role`, `account_status`, `person_id`, `approved_by` (`422`); validates `account_category` in `["student_applicant", "research_applicant"]` and `terms_accepted == true`; executes atomic DB provisioning (`account_status = 'pending'`, single `account_roles` row `role = 'student'`, audit log `account_provisioned`, outbox sync event). Idempotent: returns `200 OK` if already provisioned for `auth_user_id`.
- **Response (`201 Created` new / `200 OK` existing):**
```json
{
  "message": "Account provisioned and pending administrator approval.",
  "user_id": "2c9f1a8e-0000-4000-8000-000000000001",
  "account_status": "pending",
  "account_category": "student_applicant",
  "role": "student",
  "auth_sync_status": "pending"
}
```
- **Status Codes:** `200`, `201`, `401` (Pattern A invalid JWT), `409` (duplicate email or USN/Employee ID), `422`, `500`.

---

## 2. Current User Details

### `GET /api/v1/auth/me`
- **Dependencies:** `get_current_auth_identity` → `get_current_account` → `check_account_status` (`pending` & `active` permitted) → `get_current_role`.
- **Response (`200 OK`):**
```json
{
  "user_id": "2c9f1a8e-0000-4000-8000-000000000001",
  "person_id": "7f3e2d1c-0000-4000-8000-000000000010",
  "full_name": "Ananya R. Joshi",
  "email": "ananya.joshi@bmsit.in",
  "usn_or_employee_id": "1BM23CS015",
  "department": "Department of CSE",
  "account_category": "student_applicant",
  "account_status": "active",
  "role": "scholar",
  "pods": [
    {
      "pod_id": "11111111-0000-4000-8000-000000000001",
      "pod_badge": "POD 01",
      "pod_name": "Regional NLP & Indic LLMs",
      "assignment_role": "researcher"
    }
  ],
  "permissions": ["view_own_profile", "edit_own_profile", "view_assigned_pods", "submit_project_deliverables", "create_output_draft"]
}
```
*(When `account_status == "pending"`, `pods` is `[]` and `permissions` is `["view_own_profile"]`.)*
- **Status Codes:** `200`, `401`, `403` (`inactive`/`suspended`), `404` (`code: "ACCOUNT_PROVISIONING_REQUIRED"`), `500`.

---

## 3. Logout

### `POST /api/v1/auth/logout`
- **Dependencies:** `get_current_auth_identity`.
- **Behavior:** Frontend calls `supabase.auth.signOut()` and invokes this endpoint using the caller's Bearer JWT to trigger server-side session revocation (**exact `supabase==2.33.0` `admin.sign_out(jwt, ...)` signature is `PENDING SDK VERIFICATION`**; see `session-handling-design.md`).
- **Response (`200 OK`):** `{"message": "Logged out successfully."}`
- **Status Codes:** `200`, `401`, `500`.

---

## 4. Secure Account-Provisioning Recovery

### `POST /api/v1/auth/recover-provisioning`
- **Dependencies:** `get_current_auth_identity` + verification that `email_confirmed_at IS NOT NULL`.
- **Request Model:** Same non-privileged fields as `AccountProvisionRequest` (`extra="forbid"`).
- **Security Checks:** Extracts `auth_user_id` and `email` strictly from verified Supabase Auth record; rejects unverified email (`403`); idempotent (returns `200` if `user_accounts` already exists without altering role/status); if missing, atomically inserts `user_accounts` (`pending`), `account_roles` (`student`), `rbac_audit_logs` (`provisioning_recovered`), and `auth_sync_outbox`.
- **Response (`201 Created` / `200 OK`):** Same structure as `POST /api/v1/auth/provision`.
- **Status Codes:** `200`, `201`, `401`, `403` (unverified email), `409` (email/USN conflict), `422`, `500`.

---

## 5. Admin User Listing & Details

### `GET /api/v1/admin/users`
- **Dependencies:** `get_current_auth_identity` → `get_current_account` → `check_account_status` (`active`) → `require_roles('admin', 'faculty')` → `check_pod_permission` (when `faculty`).
- **Query Params:** `search`, `role`, `status`, `pod_id` (`uuid`), `sort` (`date_desc|date_asc|name_asc|name_desc`), `page` (`>=1`), `page_size` (`1..100`).
- **Response (`200 OK`):**
```json
{
  "items": [
    {
      "user_id": "2c9f1a8e-0000-4000-8000-000000000001",
      "person_id": null,
      "full_name": "Ananya R. Joshi",
      "email": "ananya.joshi@bmsit.in",
      "usn_or_employee_id": "1BM23CS015",
      "department": "Department of CSE",
      "role": "student",
      "account_status": "pending",
      "account_category": "student_applicant",
      "research_interests": "Indic NLP",
      "terms_accepted": true,
      "pods": [],
      "created_at": "2026-12-06T09:00:00Z"
    }
  ],
  "total": 1,
  "page": 1,
  "page_size": 20,
  "summary": { "total": 1, "active": 0, "pending": 1, "inactive": 0, "suspended": 0 }
}
```
- **Status Codes:** `200`, `401`, `403`, `422`.

### `GET /api/v1/admin/users/{user_id}`
- **Path Identifier:** `user_id` = `user_accounts.id` (`uuid`).
- **Dependencies:** Same as `GET /api/v1/admin/users` (`faculty` receives `403` if target account is not in an assigned pod).
- **Response (`200 OK`):** Full user object plus `terms_accepted_at`, `approved_by`, `approved_at`, `role_assigned_at`, and `permissions`.
- **Status Codes:** `200`, `401`, `403`, `404`, `422`.

---

## 6. Admin Role Changes

### `PATCH /api/v1/admin/users/{user_id}/role`
- **Path Identifier:** `user_id` = `user_accounts.id` (`uuid`).
- **Dependencies:** `get_current_auth_identity` → `get_current_account` → `check_account_status` (`active`) → `require_roles('admin')`.
- **Request Model (`UserRoleUpdateRequest`):**
```json
{
  "role": "pod_lead",
  "reason": "Appointed Pod 01 lead for Cycle 2026.1"
}
```
- **Validation & Security Checks:**
  - `role` ∈ `["admin", "faculty", "pod_lead", "scholar", "student"]`.
  - Rejects changing privileged role on non-active (`pending`/`suspended`) accounts (`409`).
  - Blocks self-demotion (`target.id == actor.id and new_role != 'admin'` → `409`).
  - Blocks demoting the last remaining active `admin` (`409`).
  - Atomically updates `account_roles`, inserts `rbac_audit_logs`, and inserts `auth_sync_outbox` (`status = 'pending'`). Never reports `"auth_sync_status": "completed"` unless Auth sync confirmed success.
  - Note: Any session revocation on role demotion uses the verified `supabase==2.33.0` revocation mechanism (`PENDING SDK VERIFICATION`).
- **Response (`200 OK`):**
```json
{
  "message": "Role updated successfully.",
  "user_id": "2c9f1a8e-0000-4000-8000-000000000001",
  "previous_role": "scholar",
  "role": "pod_lead",
  "auth_sync_status": "completed",
  "outbox_event_id": "88888888-0000-4000-8000-000000000001",
  "updated_at": "2026-12-06T10:15:00Z"
}
```
*(If inline Auth sync fails or is deferred to the worker, `auth_sync_status` is `"pending"` or `"failed"`, while PostgreSQL authorization is already updated.)*
- **Status Codes:** `200`, `401`, `403`, `404`, `409`, `422`, `500`.

---

## 7. Admin Account-Status Changes

### `PATCH /api/v1/admin/users/{user_id}/status`
- **Path Identifier:** `user_id` = `user_accounts.id` (`uuid`).
- **Dependencies:** `get_current_auth_identity` → `get_current_account` → `check_account_status` (`active`) → `require_roles('admin')`.
- **Request Model (`UserStatusUpdateRequest`):**
```json
{
  "account_status": "suspended",
  "reason": "Policy review hold"
}
```
- **Validation & Security Checks:**
  - `account_status` ∈ `["pending", "active", "inactive", "suspended"]`.
  - Blocks self-deactivation/suspension (`409`) and last active `admin` suspension (`409`).
  - Atomically updates `user_accounts`, writes `rbac_audit_logs`, and creates `auth_sync_outbox` (`sync_and_revoke_sessions` when `inactive`/`suspended`; exact `supabase==2.33.0` user-ID revocation call is `PENDING SDK VERIFICATION` per `session-handling-design.md`). FastAPI live DB status checks enforce immediate `403` denial regardless.
- **Response (`200 OK`):**
```json
{
  "message": "Account status updated.",
  "user_id": "2c9f1a8e-0000-4000-8000-000000000001",
  "previous_status": "active",
  "account_status": "suspended",
  "auth_sync_status": "pending",
  "session_revocation_status": "pending",
  "outbox_event_id": "88888888-0000-4000-8000-000000000002",
  "updated_at": "2026-12-06T10:20:00Z"
}
```
- **Status Codes:** `200`, `401`, `403`, `404`, `409`, `422`, `500`.

---

## 8. Application Listing, Review & Final Decision Endpoints

*(Existing `POST /api/v1/applications/` remains unchanged. See `account-and-role-schema-proposal.md` Section 5 for the proposed `student_applications` RLS and direct-access restrictions.)*

### `GET /api/v1/admin/applications`
- **Dependencies:** `get_current_auth_identity` → `get_current_account` → `check_account_status` (`active`) → `require_roles('admin', 'faculty', 'pod_lead')` → `check_pod_permission` (for `faculty` and `pod_lead`).
- **Query Params:** `status`, `intake_cycle`, `pod_id`, `search`, `page`, `page_size`.
- **Response (`200 OK`):** Paginated list (`items`, `total`, `page`, `page_size`) including `application_id`, `application_ref`, `status`, `target_pod_id`, `account_id`, `review_recommendation`, `review_notes`, `rejection_reason`, `submitted_at`.
- **Status Codes:** `200`, `401`, `403`, `422`.

### `POST /api/v1/admin/applications/{application_id}/review` *(Recommendation Only)*
- **Dependencies:** `get_current_auth_identity` → `get_current_account` → `check_account_status` (`active`) → `require_roles('admin', 'faculty', 'pod_lead')` → `check_pod_permission` (for `faculty`/`pod_lead` on `target_pod_id`).
- **Request Model (`ApplicationReviewRequest`):** `recommendation` (`recommend_approve|recommend_reject|needs_followup`), `review_notes` (5–2000 chars), optional `target_pod_id`.
- **Response (`200 OK`):** `{"message": "Review recorded.", "application_id": "...", "status": "under_review", "review_recommendation": "...", "reviewed_at": "..."}`
- **Status Codes:** `200`, `401`, `403`, `404`, `409` (already `approved`/`rejected`/`archived`), `422`.

### `PATCH /api/v1/admin/applications/{application_id}/status` *(Final Admin Decision)*
- **Dependencies:** `get_current_auth_identity` → `get_current_account` → `check_account_status` (`active`) → `require_roles('admin')`.
- **Request Model (`ApplicationStatusUpdateRequest`):**
```json
{
  "status": "approved",
  "decision_notes": "Approved for Cycle 2026.1 Pod 01.",
  "rejection_reason": null,
  "target_pod_id": "11111111-0000-4000-8000-000000000001",
  "activate_linked_account": false
}
```
- **Validation & Security Checks:**
  - `status` ∈ `["under_review", "approved", "rejected", "archived"]` (never hard-deletes).
  - `rejection_reason` required (`min_length=5`) if `status == "rejected"` (`422`).
  - Approving an application **does not automatically escalate roles** (`account_roles` stays `student`). Optional `activate_linked_account = true` is allowed only when a verified linked `account_id` already exists (`409` otherwise), transitioning `user_accounts.account_status` to `active` with full audit + outbox sync.
- **Response (`200 OK`):** `{"message": "Application decision saved.", "application_id": "...", "status": "approved", "account_id": "...", "account_status": "pending", "auth_sync_status": "not_applicable", "decided_at": "..."}`
- **Status Codes:** `200`, `401`, `403`, `404`, `409`, `422`, `500`.
