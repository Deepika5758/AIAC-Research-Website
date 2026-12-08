# Phase 7B — Live Schema Reconciliation & Backend Preparation Review

**Repository:** `Deepika5758/AIAC-Research-Website`  
**Target Environment:** `AIAC-Research-Lab-Dev` (Supabase PostgreSQL + Supabase Auth)  
**Branch Reviewed:** `member2-admin` (at commit `7b587ae` + uncommitted frontend Phase 7B.1 / Admin Application Management UI)  
**Document Status:** Review Proposal Only — **No SQL executed, no executable migrations created, no `backend/` code modified.**

---

## 1. Live Schema vs. Repository Comparison

### Evidence Classification
- **Confirmed Live Facts (User's Read-Only `AIAC-Research-Lab-Dev` Inspection):** Exact table list, column names, `NOT NULL` state on `student_applications`, RLS policy names/expressions on `student_applications`, `auth.users` empty state, and Supabase Auth provider toggles (`public signup disabled`, `anonymous sign-ins disabled`, `email confirmation enabled`, `email provider enabled`).
- **Repository-Defined Structures:** Verified in `backend/migrations/001_initial_schema.sql`, `backend/app/*`, `backend/requirements.txt`, `assets/js/application-form.js`, and `admin/applications.html`.
- **Proposed Structures:** Defined in `docs/phase7a/*` and reconciled below.
- **Unverified Assumptions Remaining:** Live PostgreSQL `GRANT` privileges (`information_schema.role_table_grants`), live `CHECK` constraints / `UNIQUE` indexes / triggers (`pg_constraint`, `pg_indexes`, `pg_trigger`), live RLS policies on the other 12 tables, live JWT signing algorithm (`ES256` / `RS256` / `HS256`) and JWKS endpoint on `AIAC-Research-Lab-Dev`, and `person_pods.assignment_role` mapping (`pod-permission-mapping.md` §3).

### Schema Comparison Table

| Object | Verified Live (`AIAC-Research-Lab-Dev`) | Repository (`001_initial_schema.sql` & Code) | Proposed / Gap Analysis |
| :--- | :--- | :--- | :--- |
| **13 Core Tables** (`councils`, `milestone_definitions`, `output_authors`, `outputs`, `people`, `person_pods`, `person_roles`, `pod_resources`, `pods`, `projects`, `resources`, `student_applications`, `updates`) | **Confirmed present** (exact 13 tables in `public`). | All 13 defined in `001_initial_schema.sql`. | Core structure matches on table count; live constraints, indexes, triggers, and grants still **unverified**. |
| `public.people` (12 cols) & `public.person_roles` (6 cols) | **Confirmed columns match** (`id..updated_at`, `id..created_at`). | Public directory showcase & titles (`CHECK role_type IN ('leadership','council_lead','pod_anchor','researcher')`). | **Keep separate.** Do not add private account fields to `people` or application RBAC roles to `person_roles`. |
| `public.person_pods` (4 cols) & `public.pods` (11 cols) | **Confirmed columns match**. | Links `people(id)` ↔ `pods(id)` via `assignment_role` (`oversight`, `council_liaison`, `pod_anchor`, `researcher`). | Keep existing constraint unchanged; live role↔`assignment_role` mapping remains **PENDING CONFIRMATION**. |
| `public.student_applications` | **Confirmed 18 `NOT NULL` columns** (`id`..`updated_at`); **no** status, category, pod, review, rejection, decision, or account-link columns. | `001_initial_schema.sql` lines 333–387 match all 18 columns; `ApplicationCreate` uses `extra="forbid"`; UI (`admin/applications.html`) needs status, category, pod, review & provisioning separation. | Add nullable / safe-default intake review columns (see Section 2) so existing `POST /api/v1/applications/` inserts keep working unmodified. |
| `public.user_accounts` | **Confirmed absent** from `information_schema`. | Proposed in Phase 7A (`account-and-role-schema-proposal.md` §2); required by `GET /api/v1/auth/me` and Admin Users UI. | **Necessary new table** for Member 2 private identity, `account_status`, and `state_version`. |
| `public.account_roles` | **Confirmed absent**. | Proposed in Phase 7A (§3, Model A: 1:1 with `user_accounts`, 5 roles). | **Necessary new table** enforcing one canonical application role per account. |
| `public.rbac_audit_logs` | **Confirmed absent**. | Proposed in Phase 7A (`audit-log-design.md` §2). | **Necessary new table** (essential for auditable role/status/decision accountability). |
| `public.auth_sync_outbox` | **Confirmed absent**. | Proposed in Phase 7A (`audit-log-design.md` §3–4). | **Deferrable worker infrastructure** (table can be included in schema or worker deferred until async `app_metadata` sync is built; see §6). |
| `auth.users` & Auth Provider Settings | **Confirmed present & empty.** Public signup disabled; anonymous sign-in disabled; email provider & confirmation enabled. | Frontend login uses `supabase-js` (`signIn`, `getSession`, `refreshSession`, `signOut`); public `register.html` retired. | Aligns with application-first workflow: accounts are created only after Admin approval via backend invitation/provisioning. |

---

## 2. Necessary Database Change Proposals *(Documentation Only — Not Executed)*

All proposals below preserve `001_initial_schema.sql` tables, keep public `people` / `person_roles` strictly separate from RBAC, keep **application status** separate from **account status**, and restrict direct `anon`/`authenticated` PostgREST access so FastAPI enforces authorization live.

### 2.1 New Table: `public.user_accounts` *(Essential)*
- Links 1:1 to `auth.users(id)` (`auth_user_id uuid UNIQUE NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE`) and optionally 0..1 to `public.people(id)` (`person_id uuid NULL UNIQUE REFERENCES public.people(id) ON DELETE SET NULL`).
- Fields: `id` (`uuid PK DEFAULT gen_random_uuid()`), `full_name`, `email` (`UNIQUE`, normalized lowercase), `usn_or_employee_id` (`NULL`, partial `UNIQUE WHERE usn_or_employee_id IS NOT NULL`), `department`, `account_category` (`'student_applicant' | 'research_applicant'` — classification label only, zero permissions), `research_interests`, `account_status` (`'pending' | 'active' | 'inactive' | 'suspended'`, `DEFAULT 'pending'`), `state_version` (`bigint NOT NULL DEFAULT 1`), `terms_accepted` (`boolean NOT NULL DEFAULT false`), `terms_accepted_at`, `approved_by`, `approved_at`, `created_at`, `updated_at`.
- **Proposed Grants & RLS:** Enable RLS; `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT ALL TO service_role;` zero `anon`/`authenticated` policies (all access via FastAPI live checks).

### 2.2 New Table: `public.account_roles` *(Essential — Model A: 1:1)*
- Strictly one row per `user_accounts` row (`account_id uuid NOT NULL UNIQUE REFERENCES public.user_accounts(id) ON DELETE CASCADE`).
- `role text NOT NULL DEFAULT 'student' CHECK (role IN ('admin', 'faculty', 'pod_lead', 'scholar', 'student'))`, `assigned_by`, `assigned_at`, `reason`, timestamps.
- Safeguards from `account-and-role-schema-proposal.md` §3: atomic transactional provisioning/role update, `account_id` immutability trigger, deferred constraint trigger (`= 1` row while parent exists, parent cascade safe), and `REVOKE TRUNCATE` + `BEFORE TRUNCATE` trigger.
- **Proposed Grants & RLS:** Enable RLS; `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT ALL TO service_role;`.

### 2.3 New Table: `public.rbac_audit_logs` *(Essential)*
- Append-only table recording role changes, account lifecycle changes, application reviews/decisions, and provisioning events: `id`, immutable UUID references (`actor_auth_user_id`, `actor_account_id`, `target_account_id` — no `ON DELETE SET NULL` FKs so `BEFORE UPDATE OR DELETE` append-only trigger stays conflict-free), `action`, `target_table`, `target_id`, `old_value`, `new_value`, `reason`, `metadata`, `created_at`.
- **Proposed Grants & RLS:** Enable RLS; `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT TO service_role;` + `BEFORE UPDATE OR DELETE` trigger blocking modifications.

### 2.4 Minimal Additions to `public.student_applications` *(Essential for Application Management)*
All existing 18 `NOT NULL` columns and constraints stay untouched; new columns use defaults or allow `NULL` so `POST /api/v1/applications/` works without breaking changes:

| Proposed Column | Type & Nullability / Default | Constraints & Purpose |
| :--- | :--- | :--- |
| `status` | `text NOT NULL DEFAULT 'submitted'` | `CHECK (status IN ('submitted', 'under_review', 'shortlisted', 'approved', 'rejected', 'archived'))` — **reconciled** with `admin/applications.html` statuses (replaces Phase 7A draft `'pending'` and adds `'shortlisted'`). |
| `application_category` | `text NOT NULL DEFAULT 'student_applicant'` | `CHECK (application_category IN ('student_applicant', 'research_applicant'))` — matches UI category filter; classification only, never a role. |
| `target_pod_id` | `uuid NULL` | `REFERENCES public.pods(id) ON DELETE SET NULL` — needed for `faculty` / `pod_lead` pod-scoped review. |
| `account_id` | `uuid NULL` | `REFERENCES public.user_accounts(id) ON DELETE SET NULL` — separate provisioning relationship (`NULL` when `'Not provisioned'`). |
| `applicant_auth_user_id` | `uuid NULL` | `REFERENCES auth.users(id) ON DELETE SET NULL` — set only upon verified invitation/provisioning. |
| `review_recommendation` | `text NULL` | `CHECK (review_recommendation IS NULL OR review_recommendation IN ('recommend_approve', 'recommend_reject', 'needs_followup'))`. |
| `review_notes` | `text NULL` | `CHECK (review_notes IS NULL OR char_length(review_notes) <= 2000)`. |
| `reviewed_by` / `reviewed_at` | `uuid NULL` / `timestamptz NULL` | Reviewer Auth user ID (`ON DELETE SET NULL`) and timestamp. |
| `rejection_reason` | `text NULL` | `CHECK (rejection_reason IS NULL OR char_length(rejection_reason) <= 1000)` — required by API when `status = 'rejected'`. |
| `decision_notes` / `decided_by` / `decided_at` | `text NULL` / `uuid NULL` / `timestamptz NULL` | Admin final decision audit metadata. |

### 2.5 Proposed SQL Sketch *(Review Reference Only — Do Not Execute Directly Without Migration Review)*

```sql
-- ILLUSTRATIVE DDL FOR TEAM REVIEW ONLY (NOT AN EXECUTABLE MIGRATION)
-- 1. public.user_accounts (id, auth_user_id UNIQUE, person_id NULL UNIQUE, email UNIQUE,
--    usn_or_employee_id NULL, account_category, account_status DEFAULT 'pending',
--    state_version DEFAULT 1, terms_accepted, approved_by, approved_at, created_at, updated_at)
-- 2. public.account_roles (id, account_id UNIQUE FK user_accounts, role DEFAULT 'student',
--    assigned_by, assigned_at, reason, created_at, updated_at)
-- 3. public.rbac_audit_logs (id, actor_auth_user_id, actor_account_id, target_account_id,
--    action, target_table, target_id, old_value, new_value, reason, metadata, created_at)
-- 4. ALTER TABLE public.student_applications ADD COLUMN status text NOT NULL DEFAULT 'submitted' ...,
--    ADD COLUMN application_category text NOT NULL DEFAULT 'student_applicant' ...,
--    ADD COLUMN target_pod_id uuid NULL REFERENCES public.pods(id) ON DELETE SET NULL,
--    ADD COLUMN account_id uuid NULL REFERENCES public.user_accounts(id) ON DELETE SET NULL,
--    ADD COLUMN applicant_auth_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
--    ADD COLUMN review_recommendation text NULL ..., ADD COLUMN review_notes text NULL ...,
--    ADD COLUMN reviewed_by uuid NULL, ADD COLUMN reviewed_at timestamptz NULL,
--    ADD COLUMN rejection_reason text NULL ..., ADD COLUMN decision_notes text NULL ...,
--    ADD COLUMN decided_by uuid NULL, ADD COLUMN decided_at timestamptz NULL;
```
*(Exact DDL constraints, deferred role-cardinality triggers, and outbox SQL sit in `docs/phase7a/account-and-role-schema-proposal.md` and `audit-log-design.md`.)*

---

## 3. Existing RLS Limitations & Preserved-Policy Decision

### Preserved-Policy Decision
Per project direction, Member 1's existing RLS policies on `public.student_applications` (`student_applications_admin_select`, `student_applications_admin_update`, `student_applications_admin_delete`) are **preserved untouched** for this milestone.

### Documented Limitations of Current Live RLS
1. **Stale JWT Claims Window:** Policies evaluate `(auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'faculty')`. Until a JWT expires or refreshes, a suspended/inactive/demoted user's unexpired JWT still satisfies the policy condition on direct database/PostgREST access.
2. **Overly Broad `faculty` Write & Delete Scope:** Current `UPDATE` and `DELETE` policies treat `'faculty'` identically to `'admin'` globally across all rows, whereas AIAC policy restricts `faculty` to pod-scoped recommendations (`no final approval/rejection`, `no permanent deletion`).
3. **Missing `pod_lead` & Pod Scoping:** `pod_lead` is omitted from existing policies, and JWT `app_metadata.role` alone cannot verify `target_pod_id` membership without checking live `user_accounts.person_id` + `person_pods`.
4. **Unverified Direct Data API Grants:** Although the Supabase dashboard indicates `API DISABLED` / custom Data API permissions on `student_applications`, live `information_schema.role_table_grants` has not been queried. **FastAPI must be the sole operational access path**, enforcing live PostgreSQL `account_status`, canonical `role`, pod scope, and Admin-only final decisions—and direct PostgREST/Data API access must be verified blocked before production readiness.

---

## 4. Proposed Backend Files & Implementation Sequence *(Do Not Implement Yet)*

### Existing Backend Constraints Observed
- `backend/app/main.py` (line 27): `CORSMiddleware` currently sets `allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"]` — **`"PATCH"` is missing** and must be added before browser `PATCH /api/v1/admin/users/...` or `PATCH /api/v1/admin/applications/...` preflights can succeed.
- `backend/app/database/connection.py`: Exposes module singletons `_supabase_client` and `_admin_supabase_client`. Token verification must **never** call session-mutating methods on shared singletons; use stateless JWT verification (`PyJWT` + JWKS/secret) or per-request HTTP/disposable verification without touching singleton auth state.

### Proposed Member 2 Backend File Structure (`backend/app/`)
1. `backend/app/core/security.py` — Stateless Supabase Bearer JWT verification (strict `alg` allowlist after Dev check, `iss`, `aud`, `exp`, `kid`/JWKS refresh with cooldown; never trusts `user_metadata` or unverified tokens) and FastAPI dependency pipeline:
   - `get_current_auth_identity()`
   - `get_current_account()` (live `public.user_accounts` query)
   - `check_account_status()` (`active` required for protected endpoints; `/auth/me` permits `pending` & `active`, rejects `inactive`/`suspended` `403`)
   - `get_current_role()` / `require_roles(*allowed)` (queries live `public.account_roles`, fails closed if `0` or `>1` rows)
   - `check_pod_permission()` (live `person_id` + `person_pods` check once mappings confirmed)
2. `backend/app/schemas/auth.py` — `AuthMeResponse`, error envelopes (`ConfigDict(extra="forbid")`).
3. `backend/app/schemas/applications_admin.py` — `AdminApplicationListResponse`, `AdminApplicationDetail`, `ApplicationReviewRequest`, `ApplicationStatusUpdateRequest` (`extra="forbid"`, `rejection_reason` validation).
4. `backend/app/services/auth_service.py` — Live account/role/pod lookup for `GET /api/v1/auth/me`.
5. `backend/app/services/applications_admin_service.py` — Scoped listing, detail retrieval, review recommendation logging (`rbac_audit_logs`), and Admin-only final approval/rejection (`student_applications` + `rbac_audit_logs`, keeping `account_id` / provisioning strictly separate).
6. `backend/app/routers/auth.py` — `GET /api/v1/auth/me` (and `POST /api/v1/auth/logout` once `supabase==2.33.0` revocation signature is verified).
7. `backend/app/routers/admin_applications.py` — `GET /api/v1/admin/applications`, `GET /api/v1/admin/applications/{application_id}`, `POST /api/v1/admin/applications/{application_id}/review`, `PATCH /api/v1/admin/applications/{application_id}/status`.
8. `backend/tests/test_auth_rbac.py` & `backend/tests/test_admin_applications_api.py` — FastAPI `TestClient` + mocked DB/JWT tests covering `T-01`..`T-38` incrementally.

### Recommended Sequence
1. **Joint live checks with Member 1** (Dev JWT signing algorithm/JWKS, PostgreSQL grants, CORS `"PATCH"` approval, `person_pods` role mapping confirmation).
2. **Approved schema migration (`002_...sql`)** creating `user_accounts`, `account_roles`, `rbac_audit_logs`, and `student_applications` review columns.
3. **JWT verifier + `GET /api/v1/auth/me` + status/RBAC dependencies** (plus frontend `auth/login.html` wiring to `/api/v1/auth/me`).
4. **Admin Application Management endpoints** (`GET`, `POST .../review`, `PATCH .../status`) wired to `admin/applications.html`.
5. **Post-approval account provisioning & Supabase invite workflow + Admin User Management APIs + outbox worker**.

---

## 5. Required Configuration & Dependencies

- **Python Packages (`backend/requirements.txt` additions for review):**
  - `PyJWT[crypto]` (for verified `ES256` / `RS256` JWKS verification via `PyJWKClient`, or `HS256` if Dev uses symmetric secret) — **`cryptography`** and **`PyJWT`** are not currently in `backend/requirements.txt`.
- **Backend Environment Variables (`backend/.env.example` / `backend/.env` — names only, no secrets):**
  - Existing: `SUPABASE_URL`, `SUPABASE_KEY` (`anon`), `SUPABASE_SERVICE_ROLE_KEY` (backend only), `ALLOWED_ORIGINS`.
  - Needed for JWT verification (exact set depends on Dev Auth settings): `SUPABASE_JWT_ALGORITHM` (e.g., confirmed `ES256`/`RS256` vs `HS256`), `SUPABASE_JWKS_URL` (default `<SUPABASE_URL>/auth/v1/.well-known/jwks.json` if asymmetric) or `SUPABASE_JWT_SECRET` (backend only if symmetric).
- **Frontend Runtime Config (`assets/js/auth/supabase-config.js` or `window.AIAC_SUPABASE_CONFIG`):**
  - Public `SUPABASE_URL` and public `SUPABASE_ANON_KEY` only (never `SUPABASE_SERVICE_ROLE_KEY`).

---

## 6. Essential vs. Safely Deferrable Features

| Category | Features | Rationale |
| :--- | :--- | :--- |
| **Essential for Initial Backend Milestone** | `user_accounts`, `account_roles` (1:1), `rbac_audit_logs`, minimal `student_applications` review/status columns, CORS `"PATCH"`, stateless JWT verification, `GET /api/v1/auth/me`, `active` status enforcement, `require_roles()` + pod-scoped review, Admin-only `PATCH .../status` | Required for any real authentication, fail-closed status/RBAC enforcement, and Admin Application review without trusting client claims. |
| **Safely Deferrable to Next Increment** | Automated `auth_sync_outbox` background worker & periodic reconciler, full `/api/v1/admin/users` backend CRUD, post-approval Supabase Auth invite / account provisioning automation, global refresh-session revocation (`PENDING supabase==2.33.0 SDK VERIFICATION`) | PostgreSQL + FastAPI live checks enforce authorization immediately without relying on `app_metadata` sync; provisioning stays cleanly decoupled after `approved`. |

---

## 7. Short Approval Checklist for Member 1

- [ ] Confirm live Dev JWT signing method on `AIAC-Research-Lab-Dev` (`ES256`/`RS256` JWKS vs. legacy `HS256` secret).
- [ ] Run read-only check of `information_schema.role_table_grants`, `pg_policies`, and `pg_constraint` across `public` tables to confirm `anon` and `authenticated` cannot read/modify `student_applications` directly via PostgREST.
- [ ] Review and approve the reconciled `student_applications` additions (`status` enum `'submitted' | 'under_review' | 'shortlisted' | 'approved' | 'rejected' | 'archived'`, `application_category`, nullable `target_pod_id`, `account_id`, review/decision fields).
- [ ] Review and approve creating `public.user_accounts`, `public.account_roles`, and `public.rbac_audit_logs` (with `REVOKE ALL` from `anon`/`authenticated`) as Migration `002`.
- [ ] Confirm `person_pods.assignment_role` scope mapping for `faculty` (`oversight`?) and `pod_lead` (`pod_anchor`?) in `AIAC-Research-Lab-Dev`.
- [ ] Approve adding `"PATCH"` to `CORSMiddleware(allow_methods=...)` in `backend/app/main.py` and adding `PyJWT[crypto]` to `backend/requirements.txt`.
- [ ] Provide non-secret Dev frontend config (`SUPABASE_URL`, public `anon` key) for Phase 7B integration testing, and align on the post-approval account provisioning + invite workflow.
