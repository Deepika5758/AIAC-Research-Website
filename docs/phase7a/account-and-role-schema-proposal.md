# Phase 7A — Private Account, Application Role, Audit & Application Schema Proposal

**Document Type:** Architecture & Schema Design Proposal (**PROPOSED — Not Implemented, No SQL Executed**)  
**Dependencies:** Live Dev verification per `live-schema-comparison.md`. Migration `002` remains unapproved and uncreated until live verification completes.  
**Confirmed Baseline:** `public.people` stays strictly public directory only; `public.person_roles` stays strictly directory titles only.

---

## 1. Existing Implemented State vs. Proposed Safeguards

- **Currently implemented in `backend/migrations/001_initial_schema.sql`:** Only the 13 existing tables (`people`, `person_roles`, `person_pods`, `pods`, `projects`, `outputs`, `student_applications`, etc.) exist in the repository migration. None of `user_accounts`, `account_roles`, `rbac_audit_logs`, or `auth_sync_outbox` exists yet, and none of the proposed triggers, grants, or RLS changes in this document has been implemented.
- **Proposed in this document (requiring Member 1 review):** All new tables, column additions, constraints, triggers, grants, and RLS policies below.

---

## 2. Proposed Table 1: `public.user_accounts` *(New Table)*

Stores private registration/profile details and authoritative account lifecycle state.

| Column | Data Type | Nullability & Default | Constraints / Foreign Keys | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL DEFAULT gen_random_uuid()` | `PRIMARY KEY` | Canonical internal account ID (`{user_id}` in Admin APIs). |
| `auth_user_id` | `uuid` | `NOT NULL` | `UNIQUE`, `FK → auth.users(id) ON DELETE CASCADE` | 1:1 mapping to Supabase Auth identity. |
| `person_id` | `uuid` | `NULL` | `UNIQUE`, `FK → public.people(id) ON DELETE SET NULL` | Optional 1:1 link to public directory & `person_pods` (NULL for unlinked/pending registrants). |
| `full_name` | `text` | `NOT NULL` | `CHECK (char_length(btrim(full_name)) BETWEEN 3 AND 120)` | Private account holder name. |
| `email` | `text` | `NOT NULL` | `UNIQUE`, `CHECK (email = lower(btrim(email)) AND char_length(email) <= 254)` | Normalized lowercase institutional email. |
| `usn_or_employee_id` | `text` | `NULL` | `CHECK (usn_or_employee_id IS NULL OR (usn_or_employee_id = upper(btrim(usn_or_employee_id)) AND char_length(usn_or_employee_id) BETWEEN 2 AND 30))` | Optional USN / Employee ID (uppercase normalized). |
| `department` | `text` | `NULL` | `CHECK (department IS NULL OR char_length(btrim(department)) <= 120)` | Academic department. |
| `account_category` | `text` | `NOT NULL` | `CHECK (account_category IN ('student_applicant', 'research_applicant'))` | Registration classification only; grants zero privileges. |
| `research_interests` | `text` | `NULL` | `CHECK (research_interests IS NULL OR char_length(research_interests) <= 500)` | Optional registration interests. |
| `account_status` | `text` | `NOT NULL DEFAULT 'pending'` | `CHECK (account_status IN ('pending', 'active', 'inactive', 'suspended'))` | Authoritative account status checked on every protected FastAPI request. |
| `state_version` | `bigint` | `NOT NULL DEFAULT 1` | `CHECK (state_version >= 1)` | Monotonically incremented on every account/role change for outbox ordering. |
| `terms_accepted` | `boolean` | `NOT NULL DEFAULT false` | `CHECK (terms_accepted = true)` | Mandatory ethics & terms acknowledgment. |
| `terms_accepted_at` | `timestamptz` | `NULL` | — | Terms acceptance timestamp. |
| `approved_by` | `uuid` | `NULL` | `FK → auth.users(id) ON DELETE SET NULL` | Auth user ID of approving Admin. |
| `approved_at` | `timestamptz` | `NULL` | — | Activation timestamp. |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — | Creation timestamp. |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Trigger `BEFORE UPDATE → public.set_updated_at()` | Last update timestamp. |

### Indexes (`user_accounts`)
- `CREATE UNIQUE INDEX uq_user_accounts_usn_or_emp ON public.user_accounts (usn_or_employee_id) WHERE usn_or_employee_id IS NOT NULL;`
- `idx_user_accounts_status` on `(account_status)`
- `idx_user_accounts_created_at` on `(created_at DESC)`

---

## 3. Proposed Table 2: `public.account_roles` *(New Table — Model A: Strictly 1 Row Per Account)*

### Cardinality Decision: Model A Chosen
Member 1 confirmed that each account initially holds **one** primary application role (`admin`, `faculty`, `pod_lead`, `scholar`, `student`). To avoid ambiguity between multiple role rows and single-role enforcement, this design adopts **Model A**:

- **Exactly one `account_roles` row per `user_accounts` row (`1:1`), updated in place when the role changes.**
- Full historical role transitions (`old_value` → `new_value`, `assigned_by`, `assigned_at`, `reason`) are preserved in `public.rbac_audit_logs`, so inactive historical rows in `account_roles` are unnecessary.

| Column | Data Type | Nullability & Default | Constraints / Foreign Keys | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL DEFAULT gen_random_uuid()` | `PRIMARY KEY` | Role record ID. |
| `account_id` | `uuid` | `NOT NULL` | **`UNIQUE`**, `FK → public.user_accounts(id) ON DELETE CASCADE` | Strictly 1:1 link to `user_accounts.id`. |
| `role` | `text` | `NOT NULL DEFAULT 'student'` | `CHECK (role IN ('admin', 'faculty', 'pod_lead', 'scholar', 'student'))` | Canonical lowercase RBAC role. |
| `assigned_by` | `uuid` | `NULL` | `FK → auth.users(id) ON DELETE SET NULL` | Admin who last assigned/updated the role (`NULL` for initial signup). |
| `assigned_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — | Timestamp of current role assignment. |
| `reason` | `text` | `NULL` | `CHECK (reason IS NULL OR char_length(reason) <= 300)` | Governance note for latest role assignment. |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — | Creation timestamp. |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Trigger `BEFORE UPDATE → public.set_updated_at()` | Last update timestamp. |

### Indexes (`account_roles`)
- `uq_account_roles_account_id`: `UNIQUE (account_id)` (enforces **at most one** row per account).
- `idx_account_roles_role` on `(role)` for Admin role filtering.

### Guaranteeing Exactly One Role Row Per Account (`= 1`) *(PROPOSED Safeguards — Not Yet Implemented)*

`UNIQUE (account_id)` alone only guarantees **at most one** row (`0` or `1`) per account—it does not prevent an account from having **zero** role rows, nor does a row-level `DELETE` trigger alone prevent `TRUNCATE` or `account_id` reassignment. Guaranteeing **exactly one** row (`= 1`) requires five layers working together (all **PROPOSED**, none implemented in SQL yet):

1. **Atomic Transactional Provisioning:**
   - Provisioning (`provision_user_account(...)` RPC) inserts the `user_accounts` row (`account_status = 'pending'`), inserts the single `account_roles` row (`role = 'student'`), writes `rbac_audit_logs`, and inserts the `auth_sync_outbox` event inside **one PostgreSQL transaction**.
   - If inserting into `account_roles` fails, PostgreSQL rolls back the `user_accounts` insert so no orphan account without a role can ever exist.
2. **Atomic In-Place Role Replacement & `account_id` Immutability:**
   - Role changes (`assign_account_role(...)` RPC) update only `role`, `assigned_by`, `assigned_at`, and `reason` on the existing row (`UPDATE public.account_roles SET role = :new_role, ... WHERE account_id = :account_id`), increment `user_accounts.state_version`, and insert `rbac_audit_logs` + `auth_sync_outbox` in one transaction.
   - **Prevent `account_id` reassignment:** Attach a `BEFORE UPDATE` trigger on `public.account_roles` rejecting any update where `NEW.account_id IS DISTINCT FROM OLD.account_id` (`RAISE EXCEPTION 'account_roles.account_id is immutable'`), preventing an update from detaching Account A and leaving it with zero role rows.
3. **Database-Side Deferred Constraint Trigger (Parent Cascade Safe):**
   - Attach a **`DEFERRABLE INITIALLY DEFERRED` constraint trigger** firing on:
     - `AFTER INSERT ON public.user_accounts` (`FOR EACH ROW`), and
     - `AFTER UPDATE OF account_id OR DELETE ON public.account_roles` (`FOR EACH ROW`).
   - At `COMMIT` time, the trigger inspects the affected `account_id` (`NEW.id` / `OLD.account_id`):
     - If the parent `user_accounts` row **still exists**, it asserts `COUNT(*) = 1` in `public.account_roles` for that `account_id`; if `COUNT(*) != 1`, it raises an exception and rolls back the transaction.
     - If the parent `user_accounts` row **no longer exists** (such as during a legitimate `DELETE FROM public.user_accounts` triggering `ON DELETE CASCADE`), `EXISTS (SELECT 1 FROM public.user_accounts WHERE id = OLD.account_id)` is `false`, so parent cascade deletion succeeds cleanly.
4. **`TRUNCATE` Protection (Row Triggers Do Not Fire on `TRUNCATE`):**
   - PostgreSQL `TRUNCATE` bypasses `FOR EACH ROW` `DELETE` triggers completely.
   - **Privileges:** Explicitly `REVOKE TRUNCATE ON public.account_roles, public.user_accounts FROM PUBLIC, anon, authenticated;`.
   - **Statement-level trigger:** Attach a `BEFORE TRUNCATE` (`FOR EACH STATEMENT`) trigger on `public.account_roles` raising `RAISE EXCEPTION 'TRUNCATE on account_roles is prohibited'` so `account_roles` cannot be emptied independently of `user_accounts`.
5. **Runtime Fail-Closed Check & Automated Tests:**
   - FastAPI `get_current_role()` fails closed (`403`/`500` integrity error) if a query returns `0` or `> 1` rows—never falling back to any default role.
   - Covered explicitly by `T-25`, `T-36`, and `T-37` in `security-test-plan.md`.

---

## 4. Proposed Access Matrix: FastAPI-Mediated Private Access (Eliminating Stale JWT RLS Exposure)

### Why Direct `authenticated` RLS Using `app_metadata` Is Unsafe for Private Tables
Using `(auth.jwt() -> 'app_metadata' ->> 'role')` or `account_status` in `authenticated` RLS policies creates a **stale-JWT window**: if an Admin suspends a user or demotes their role in PostgreSQL, the user's already-issued Supabase JWT retains the old `app_metadata` claims until expiration or refresh. During that window, direct PostgREST `SELECT` queries using `authenticated` would still satisfy `app_metadata`-based RLS policies.

### Recommended Safer Design: Backend-Only Access for Private Account, Role & Audit Tables *(PROPOSED — Requiring Member 1 Review)*
1. **Revoke all direct `anon` and `authenticated` privileges** on `user_accounts`, `account_roles`, `rbac_audit_logs`, and `auth_sync_outbox`.
2. **Keep RLS enabled** on all four tables with **zero** `anon` or `authenticated` permissive policies (default deny).
3. **Route all private account, role, and audit reads/writes through trusted FastAPI endpoints** backed by `service_role`, where FastAPI executes live PostgreSQL authorization checks (`get_current_account()` → `check_account_status()` → `get_current_role()`) on every request before returning or mutating data.

### How PostgreSQL Grants and RLS Work Together
PostgreSQL checks table/column `GRANT` privileges **first** as a coarse gate; if a role lacks `GRANT`, access fails immediately before RLS evaluates. For roles with `GRANT`, RLS `USING` / `WITH CHECK` policies act as the row-level gate (with zero matching policies, RLS denies all rows by default).

### Security Implications of `SUPABASE_SERVICE_ROLE_KEY`
The `service_role` key carries `BYPASSRLS` and `GRANT ALL` across `public`, bypassing every RLS policy. It must reside **exclusively on the FastAPI backend** (`backend/.env`), must never be sent to frontend HTML/JS or logged in error responses, and must only be invoked inside FastAPI services **after** FastAPI authorization dependencies have passed.

### Explicit Proposed Access Matrix (`user_accounts`, `account_roles`, `rbac_audit_logs`, `auth_sync_outbox`)

| Table | `anon` (Grants & RLS) | `authenticated` (Direct PostgREST) | `service_role` (FastAPI Backend Only) |
| :--- | :--- | :--- | :--- |
| **`public.user_accounts`** *(PROPOSED)* | **`REVOKE ALL`** (`PUBLIC, anon`). Zero policies. Private data never publicly readable. | **`REVOKE ALL`** (`PUBLIC, anon, authenticated`). Zero policies (default deny). Eliminates stale-JWT `app_metadata` reads and blocks direct status/profile tampering. All reads/edits route via FastAPI (`/auth/me`, `/admin/users/*`). | **`GRANT ALL`** (`BYPASSRLS`). Accessed strictly after FastAPI live RBAC/status verification. |
| **`public.account_roles`** *(PROPOSED)* | **`REVOKE ALL`** (`PUBLIC, anon`). Zero policies. | **`REVOKE ALL`** (`PUBLIC, anon, authenticated`). Zero policies. Frontend users cannot directly read via stale JWTs or assign/alter roles. | **`GRANT ALL`** (`BYPASSRLS`). Updated only via FastAPI atomic RPCs (`assign_account_role`). |
| **`public.rbac_audit_logs`** *(PROPOSED)* | **`REVOKE ALL`** (`PUBLIC, anon`). Zero policies. | **`REVOKE ALL`** (`PUBLIC, anon, authenticated`). Zero policies. Ordinary users cannot read, insert, update, or delete audit records. Admin reads via FastAPI (`require_roles('admin')`). | **`GRANT SELECT, INSERT`** (never update/delete; enforced by append-only trigger). |
| **`public.auth_sync_outbox`** *(PROPOSED)* | **`REVOKE ALL`**. | **`REVOKE ALL`**. | **`GRANT ALL`** (used solely by FastAPI RPCs and background worker). |

### Trade-Offs of Backend-Mediated Private Access
- **Security gain:** Completely prevents stale-JWT exposure on `user_accounts`, `account_roles`, and `rbac_audit_logs`, and prevents unguarded direct PostgREST column mutations.
- **Operational trade-off:** Frontend code cannot call `supabase.from('user_accounts')` or `supabase.from('rbac_audit_logs')` directly; all Admin Portal and self-profile operations must go through FastAPI. *(If Member 1 ever needs direct self-read via PostgREST for `auth_user_id = auth.uid()`, that single policy depends only on `auth.uid()`—never on `app_metadata.role`—and must still deny `UPDATE` on `account_status`/`person_id` and keep `account_roles` / `rbac_audit_logs` revoked.)*

---

## 5. Proposed Audit & Outbox Reference Summary (`public.rbac_audit_logs`, `public.auth_sync_outbox`)

Full schemas, lease-fencing tokens, and eventual-convergence worker behavior are defined in `audit-log-design.md`:
- **`public.rbac_audit_logs`:** Uses immutable UUID references (`actor_auth_user_id`, `actor_account_id`, `target_account_id` with **no `ON DELETE SET NULL` foreign keys**) so the strict `BEFORE UPDATE OR DELETE` append-only trigger never conflicts with exceptional out-of-band identity deletions.
- **`public.auth_sync_outbox`:** Queues `sync_app_metadata` / `sync_and_revoke_sessions` events with `state_version`, `idempotency_key`, `lease_token`, and `lease_expires_at` inside the same transaction as the account/role change and audit insert.

---

## 6. Proposed `public.student_applications` Additions & RLS Policy Proposal *(PROPOSED — Requiring Live Dev Verification)*

### Existing Baseline (`001_initial_schema.sql`, Lines 683–707 — Needs Live Dev Verification)
Currently in `001_initial_schema.sql`, `student_applications` revokes `PUBLIC`/`anon`, allows `INSERT` via `service_role`, and grants `SELECT, UPDATE, DELETE` to `authenticated` using `(auth.jwt() -> 'app_metadata' ->> 'role') IN ('admin', 'faculty')`. **Live Dev policies and grants must be verified before changing anything.**

### Proposed Column Additions to `public.student_applications` *(Alter Existing Table)*

| Column (New) | Data Type | Nullability & Default | Constraints / Foreign Keys | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `status` | `text` | `NOT NULL DEFAULT 'pending'` | `CHECK (status IN ('pending', 'under_review', 'approved', 'rejected', 'archived'))` | Admissions lifecycle status (separate from `user_accounts.account_status`). |
| `target_pod_id` | `uuid` | `NULL` | `FK → public.pods(id) ON DELETE SET NULL` | Optional pod reference for Pod Lead scoping once selected/triaged. |
| `account_id` | `uuid` | `NULL` | `FK → public.user_accounts(id) ON DELETE SET NULL` | Linked private account (only after verified registration or explicit Admin linkage). |
| `applicant_auth_user_id` | `uuid` | `NULL` | `FK → auth.users(id) ON DELETE SET NULL` | Auth ID of verified applicant. |
| `review_recommendation` | `text` | `NULL` | `CHECK (review_recommendation IS NULL OR review_recommendation IN ('recommend_approve', 'recommend_reject', 'needs_followup'))` | Non-binding evaluation recommendation from `faculty` or `pod_lead`. |
| `review_notes` | `text` | `NULL` | `CHECK (review_notes IS NULL OR char_length(review_notes) <= 2000)` | Reviewer evaluation notes. |
| `reviewed_by` | `uuid` | `NULL` | `FK → auth.users(id) ON DELETE SET NULL` | Reviewer Auth user ID. |
| `reviewed_at` | `timestamptz` | `NULL` | — | Review timestamp. |
| `rejection_reason` | `text` | `NULL` | `CHECK (rejection_reason IS NULL OR char_length(rejection_reason) <= 1000)` | Required when `status = 'rejected'`. |
| `decision_notes` | `text` | `NULL` | `CHECK (decision_notes IS NULL OR char_length(decision_notes) <= 1000)` | Final Admin decision notes. |
| `decided_by` | `uuid` | `NULL` | `FK → auth.users(id) ON DELETE SET NULL` | Admin Auth user ID who finalized decision. |
| `decided_at` | `timestamptz` | `NULL` | — | Final decision timestamp. |

### Proposed Access & RLS Policies for `public.student_applications` *(PROPOSED — Requires Live Dev Verification)*

| Actor / Role | Proposed Access & Policy Design | Verification & Stale-JWT Notes |
| :--- | :--- | :--- |
| **`anon`** | **`REVOKE ALL`** (`PUBLIC, anon`). Zero `anon` RLS policies. Public intake submits solely via FastAPI `POST /api/v1/applications/` (`service_role`). | Verify live Dev `student_applications` still has zero `anon` policies/grants. |
| **`authenticated` (Direct PostgREST)** | **Recommended:** **`REVOKE INSERT, UPDATE, DELETE` from `authenticated`** (and optionally `REVOKE SELECT` too, routing all admin/faculty/pod-lead reads through FastAPI!). No authenticated user may directly mutate `status`, `review_recommendation`, `rejection_reason`, `decided_by`, or `account_id` via PostgREST.<br>**If direct `authenticated` `SELECT` is kept for applicants only:** `CREATE POLICY student_applications_own_select ON public.student_applications FOR SELECT TO authenticated USING (applicant_auth_user_id = auth.uid());` *(uses `auth.uid()`, not stale `app_metadata`!).* | Replacing existing `student_applications_admin_select/update/delete` policies in `001` removes stale-JWT `app_metadata` reads/writes and removes the overly broad global `'faculty'` `UPDATE`/`DELETE` privilege from `001`. |
| **Admin (via FastAPI `service_role`)** | Institution-wide `GET /api/v1/admin/applications` and final `PATCH /api/v1/admin/applications/{id}/status` (`approved`/`rejected`/`archived`; no hard delete per Phase 5 Decision 7). | FastAPI enforces live `account_status = 'active'` and `account_roles.role = 'admin'`. |
| **Faculty (via FastAPI `service_role`)** | Scoped `GET /api/v1/admin/applications` and `POST /api/v1/admin/applications/{id}/review` (notes/recommendation only; cannot finalize `approved`/`rejected`). | Pod/responsibility scope depends on confirming `person_pods` mapping (`pod-permission-mapping.md`). |
| **Pod Lead (via FastAPI `service_role`)** | Scoped `GET /api/v1/admin/applications` and `POST /api/v1/admin/applications/{id}/review` restricted to applications where `target_pod_id` matches their assigned pod; recommendations only. | Pod-anchor mapping is `PENDING CONFIRMATION`; requires `target_pod_id` triage/selection. |
| **Applicants (via FastAPI or `auth.uid()`)** | Own linked application status read-only (`applicant_auth_user_id = auth.uid()`); never permitted to read other applicants or modify review/decision fields. | Safe linking requires verified `email_confirmed_at IS NOT NULL` or Admin action. |

---

## 7. Updated Entity-Relationship Diagram

```mermaid
erDiagram
    AUTH_USERS {
        uuid id PK
        string email
        timestamptz email_confirmed_at
        jsonb raw_app_meta_data
    }
    USER_ACCOUNTS {
        uuid id PK
        uuid auth_user_id FK "UNIQUE"
        uuid person_id FK "NULL UNIQUE"
        string email "UNIQUE"
        string usn_or_employee_id "NULL UNIQUE"
        string account_category
        string account_status
        bigint state_version
        uuid approved_by FK "NULL"
    }
    ACCOUNT_ROLES {
        uuid id PK
        uuid account_id FK "UNIQUE (1:1 Model A)"
        string role
        uuid assigned_by FK "NULL"
        timestamptz assigned_at
    }
    PEOPLE {
        uuid id PK
        string slug "UNIQUE"
        string name
    }
    PERSON_ROLES {
        uuid id PK
        uuid person_id FK
        string role_type "directory only"
    }
    PERSON_PODS {
        uuid person_id PK, FK
        uuid pod_id PK, FK
        string assignment_role PK
    }
    PODS {
        uuid id PK
        string slug "UNIQUE"
        string badge "UNIQUE"
    }
    STUDENT_APPLICATIONS {
        uuid id PK
        string application_ref "UNIQUE"
        uuid account_id FK "NULL"
        uuid applicant_auth_user_id FK "NULL"
        uuid target_pod_id FK "NULL"
        string status
        string review_recommendation
        string rejection_reason
        uuid reviewed_by FK "NULL"
        uuid decided_by FK "NULL"
    }
    RBAC_AUDIT_LOGS {
        uuid id PK
        uuid actor_auth_user_id "NULL immutable ref (no FK)"
        uuid actor_account_id "NULL immutable ref (no FK)"
        uuid target_account_id "NULL immutable ref (no FK)"
        string action
        string target_table
        string target_id
        jsonb old_value
        jsonb new_value
        timestamptz created_at
    }
    AUTH_SYNC_OUTBOX {
        uuid id PK
        uuid account_id FK
        uuid auth_user_id FK
        bigint state_version
        string event_type
        string idempotency_key "UNIQUE"
        string status
        uuid lease_token "fencing token"
        timestamptz lease_expires_at
        int attempt_count
        jsonb payload
    }

    AUTH_USERS ||--|| USER_ACCOUNTS : "1:1 identity"
    USER_ACCOUNTS ||--|| ACCOUNT_ROLES : "1:1 single row (Model A)"
    USER_ACCOUNTS o|--o| PEOPLE : "0..1 optional profile link"
    PEOPLE ||--o{ PERSON_ROLES : "1:N directory titles"
    PEOPLE ||--o{ PERSON_PODS : "1:N pod assignments"
    PODS ||--o{ PERSON_PODS : "1:N members"
    USER_ACCOUNTS o|--o{ STUDENT_APPLICATIONS : "0..N verified link"
    PODS o|--o{ STUDENT_APPLICATIONS : "0..N optional target pod"
    USER_ACCOUNTS ..o{ RBAC_AUDIT_LOGS : "immutable UUID ref (no FK)"
    USER_ACCOUNTS ||--o{ AUTH_SYNC_OUTBOX : "1:N ordered outbox events"
```
