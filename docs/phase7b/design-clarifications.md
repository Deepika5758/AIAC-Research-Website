# Phase 7B.2: Design Clarifications for Member 1

**Status:** These are proposals for review. Nothing here has been executed against `AIAC-Research-Lab-Dev`.
**Executable proposal:** [`proposed-migrations/002_member2_auth_rbac.sql`](proposed-migrations/002_member2_auth_rbac.sql)
**Local verification:** 149/149 behavioral checks passed (as of 7B.4) on a disposable in-memory PostgreSQL 19 (PGlite). The harness is `proposed-migrations/verify_002_pglite.mjs`. This was **not** run against Supabase.

---

## A. Identity and account relationships

### Why two links were originally proposed
Phase 7A/7B proposed both `student_applications.applicant_auth_user_id` and `student_applications.account_id`:

- `applicant_auth_user_id → auth.users.id` was added for a **direct PostgREST self-read** RLS policy (`applicant_auth_user_id = auth.uid()`, test T-31). It was designed for the old self-registration model (Pattern A, `POST /auth/provision`), where an applicant could hold an Auth identity before any institutional account existed.
- `account_id → user_accounts.id` was added to record which institutional account was provisioned from an approved application.

### Evaluation: `applicant_auth_user_id` is redundant, so it is dropped
- Public signup is disabled and admission is now application-first. An applicant has **no** Auth identity until an Admin approves the application and provisioning runs, so the column would be NULL during the whole review lifecycle.
- After provisioning, `account_id → user_accounts.auth_user_id` already gives the Auth identity. A second copy could drift: it might point at a different identity than the account, or survive an account change.
- All private access goes through FastAPI with live account checks, and existing RLS stays unchanged. No new direct self-read policy is needed, which removes the column's only justification.

### Adopted minimal chain
```
student_applications.account_id  ->  user_accounts.id  ->  user_accounts.auth_user_id  ->  auth.users.id
         (NULL until provisioned)        (1:1, UNIQUE, NOT NULL, ON DELETE RESTRICT)
```
- An application stays independent of authentication until provisioning succeeds.
- `account_id` may only be set when `status = 'approved'` (CHECK). It can be set once and is then immutable (trigger).
- `account_id` is **not** UNIQUE. A returning person applying in a later intake cycle links to the same account.

---

## B. Application status transitions

> **Phase 7B.4 final initial-release decision:** every application transition, review and decision is **Admin-only**. Faculty and Pod Lead stay distinct roles with no application-admin privileges. The scoped rows below describe the dormant design kept for a future approved release.

### Statuses
`submitted`, `under_review`, `shortlisted`, `approved`, `rejected`. **No `archived`.** `docs/rbac-permission-matrix.md` (Decision 7) mentions archival, but it was not approved for this schema. It would need an explicit decision and a separate reopen/archive operation.

### Server-enforced matrix

| From → To | Allowed roles | Scope requirement |
|---|---|---|
| `submitted → under_review` | admin, faculty *(pod_lead removed in 7B.3)* | faculty/pod_lead: `target_pod_id` must be in caller's assigned pods |
| `under_review → shortlisted` | admin, faculty *(pod_lead removed in 7B.3, pending confirmation)* | same as above |
| `under_review → approved` | **admin only** | global |
| `under_review → rejected` | **admin only** (`rejection_reason` required) | global |
| `shortlisted → approved` | **admin only** | global |
| `shortlisted → rejected` | **admin only** (`rejection_reason` required) | global |
| anything else | nobody | n/a |

- `approved` and `rejected` are **terminal**. The decision fields (`decided_by_account_id`, `decided_at`, `decision_notes`, `rejection_reason`) are frozen afterwards. No reopening operation exists.
- `submitted → approved/rejected` (skipping review) and any backward move are rejected.
- **Two enforcement layers:**
  - The DB trigger `enforce_application_status_transition` enforces which transitions are valid on every path. That includes the existing `authenticated` UPDATE policy, which this migration leaves untouched.
  - FastAPI enforces who may make each transition and the pod scope (`app/core/application_status.py`, to be used by the next-phase endpoints). The DB cannot see the caller because the backend writes with `service_role`.
- Applications with `target_pod_id IS NULL` are visible and actionable only by admin. Scoped reviewers fail closed.

### Consistency with the RBAC permission matrix
- **Phase 7B.3 update:** Pod Leads are recommendation-only. They may record reviews, but they cannot change status (including shortlist) until Member 1 confirms otherwise. See `admin-application-management-api.md`.
- "Final approval belongs exclusively to admin" (Decision 1): consistent. Approve and reject are admin-only.
- Faculty / Pod Lead "recommendations only" (Decisions 1, 4): consistent only if `under_review` and `shortlisted` are treated as **review workflow states, not decisions**. Neither grants an account or role. **Member 1 should confirm** that Pod Leads may shortlist. The stricter alternative is admin/faculty-only shortlisting.
- Application status is separate from account status (`user_accounts.account_status`) and from provisioning status (`account_provisioning_requests.status`).

---

## C. Provisioning failure recovery (design only, nothing implemented)

**Problem:** Supabase Auth identity creation (an HTTP call) and the database writes cannot share one transaction.

**Persistent tracking:** `account_provisioning_requests`, one row per approved application (`UNIQUE(application_id)`), with an `idempotency_key`. The state machine is:

```
requested -> auth_identity_created -> account_created -> completed
     \______________ needs_reconciliation / failed / cancelled
```

**Algorithm (future worker or endpoint, Admin-triggered):**
1. **Request:** in the same transaction as the `approved` decision or later, insert the request with `status='requested'` and write an audit row (`provisioning_requested`). Approval itself never depends on provisioning succeeding.
2. **Claim:** take a lease (`lease_token`, `lease_expires_at`) using a guarded `UPDATE ... WHERE lease_token IS NULL OR lease_expires_at < now()`. A stale worker's completion only matches its own `lease_token`, so it is fenced out.
3. **Before creating an identity:** look up an existing Auth user by `normalized_email`. If one exists, do **not** create a second one. If it is unlinked and its email matches, move to `needs_reconciliation`, which requires an Admin decision. Duplicates are also blocked by `UNIQUE(user_accounts.email)`, `UNIQUE(auth_user_id)` and the partial unique index on in-flight requests per email.
4. **Create the identity**, then immediately commit `auth_user_id` and `auth_identity_created_by_us = true` with `status='auth_identity_created'`. If the response is lost, the retry finds the identity by email in step 3 and reconciles instead of creating another.
5. **One DB transaction:** insert `user_accounts` (`pending`), insert the single `account_roles` row (the requested non-admin role: `student`, `scholar`, `pod_lead` or `faculty`; **never admin**, enforced by CHECK and in the function; *widened in 7B.4*), set `student_applications.account_id`, set request `status='account_created'`, and write audit rows. The deferred trigger guarantees exactly one role row.
6. **Invitation:** send it and record `invitation_status`. **An invitation failure does not roll back the account.** It stays `pending`, the request records `invitation_status='failed'`, and a resend can be retried on its own.
7. **Completed:** set `status='completed'`. Activation (`pending → active`) is a separate, audited Admin action.

**Incomplete-account access denial:** the backend denies access in every partial state:
- An identity with no `user_accounts` row gets 403 `ACCOUNT_PROVISIONING_REQUIRED`.
- A `pending` account gets the minimal `/auth/me` profile only and 403 everywhere else.
- A missing or duplicate role row gets 403 `ROLE_NOT_ASSIGNED`.

**Retries:** each retry increments `attempt_count` with backoff via `next_attempt_at`. After `max_attempts` the request moves to `failed`. `last_error_code` stores short codes only (CHECK `^[A-Z0-9_]{1,64}$`), never raw errors or PII.

**Compensation:** the backend deletes an Auth identity **only if all** of the following hold:
- `auth_identity_created_by_us = true` and the recorded `auth_user_id` matches.
- No `user_accounts` row references it. `ON DELETE RESTRICT` enforces this at the DB level.
- The identity has never signed in (`last_sign_in_at IS NULL`).
- The email still matches.

Otherwise the request goes to `needs_reconciliation` for an Admin. Every step writes `rbac_audit_logs` (`provisioning_*`, `invitation_*`).

**Separation of outcomes:** application `approved` is final whatever happens to provisioning. Provisioning has its own status, so the UI can show "Approved, provisioning failed, retry" without touching the decision.

**Replaces `auth_sync_outbox` for now:** authorization never reads JWT `app_metadata`. Roles and status come live from PostgreSQL on every request, so a metadata-sync outbox is not needed. Leaving `app_metadata.role` unset also means the existing `student_applications` RLS policies, which check `app_metadata.role IN ('admin','faculty')`, never match any user. They fail closed without being modified.

---

## D. Foreign keys, uniqueness, nullability, indexes and audit relationships

| Column | References | Null | On delete | Unique / index | Reason |
|---|---|---|---|---|---|
| `user_accounts.auth_user_id` | `auth.users(id)` | NOT NULL | **RESTRICT** | UNIQUE | 1:1 identity. Out-of-band Auth deletion cannot silently remove an institutional account. |
| `user_accounts.person_id` | `people(id)` | NULL | SET NULL | UNIQUE | Optional directory link. Losing it drops pod scope, which fails closed. |
| `user_accounts.activated_by_account_id` | `user_accounts(id)` | NULL | RESTRICT | none | Who activated the account. Paired with `activated_at` (CHECK). |
| `user_accounts.email` | none | NOT NULL | n/a | UNIQUE, normalized lower | Duplicate identity prevention |
| `user_accounts.usn_or_employee_id` | none | NULL | n/a | partial UNIQUE | Duplicate person prevention |
| `account_roles.account_id` | `user_accounts(id)` | NOT NULL | CASCADE (parent itself is RESTRICT-protected) | UNIQUE | Exactly one role. Immutable (trigger), deferred count = 1 check, TRUNCATE blocked. |
| `account_roles.assigned_by_account_id` | `user_accounts(id)` | NULL | RESTRICT | none | Who assigned the role |
| `student_applications.target_pod_id` | `pods(id)` | NULL | SET NULL | idx `(target_pod_id, status)` | Pod scope. NULL means admin-only. |
| `student_applications.account_id` | `user_accounts(id)` | NULL | RESTRICT | partial idx | Set only when approved, then immutable |
| `student_applications.reviewed_by_account_id` / `decided_by_account_id` | `user_accounts(id)` | NULL | RESTRICT | none | Reviewer and decider history cannot vanish |
| `account_provisioning_requests.application_id` | `student_applications(id)` | NOT NULL | RESTRICT | UNIQUE | One request per application. The application must be approved (trigger). Immutable. |
| `account_provisioning_requests.requested_by_account_id` | `user_accounts(id)` | NOT NULL | RESTRICT | none | Requesting Admin |
| `account_provisioning_requests.account_id` | `user_accounts(id)` | NULL | RESTRICT | UNIQUE | Result of provisioning |
| `account_provisioning_requests.auth_user_id` | **no FK** (UUID snapshot) | NULL | n/a | UNIQUE | Compensation may legitimately delete an orphan identity. History is kept in the audit log. |
| `rbac_audit_logs.actor_account_id`, `actor_auth_user_id`, `target_account_id`, `target_id` | **no FK** (immutable UUID snapshots) | see note | n/a | indexed by target, actor, target account and action | FK actions would mutate or destroy audit rows |

*Note:* `target_id` is NOT NULL. The actor columns are NULL only for system actions.

**Audit immutability:**
- `BEFORE UPDATE OR DELETE` and `BEFORE TRUNCATE` triggers raise an exception.
- `service_role` is granted `SELECT` and `INSERT` only.
- `anon` and `authenticated` have no privileges at all.
- Audit rows survive account deactivation or exceptional deletion because they hold no FKs.

**Residual risk:** the table owner (`postgres`) can still disable triggers or `DROP` the table. That is a platform-level control and should be documented as an operational rule.

**No cascading deletion destroys audit history.** The only CASCADE is `account_roles → user_accounts`. The parent delete is itself blocked by RESTRICT references, and normal operations never hard-delete accounts (Decision 7).

**Access control for new objects:** this section is marked `[APPROVAL REQUIRED]` in the SQL.
- RLS is enabled with zero policies.
- `REVOKE ALL` from `PUBLIC`, `anon`, `authenticated` and `service_role`, then re-grant `service_role` only `SELECT, INSERT, UPDATE` (audit: `SELECT, INSERT`). There is no `DELETE` or `TRUNCATE`.
- `EXECUTE` is revoked on the new trigger functions.
- This overrides Supabase's default privileges **for the new objects only**. The harness verified that existing grants, RLS flags and policies are byte-identical before and after the migration.
