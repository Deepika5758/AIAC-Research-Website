# Phase 7B.4: Account Provisioning, User Management and Basic Pod Assignment

| Item | State |
|---|---|
| Admin-only initial-release enforcement | **Implemented** (API + service + SQL functions) |
| Provisioning, User Management, pod endpoints | **Implemented** (local code) |
| API tests | **Mocked**: synthetic JWTs, in-memory stores, injected Supabase Auth admin double |
| Migration 002 §8 (new table + 10 functions) | **Proposed only**. Verified on disposable PGlite (149/149). **Not executed** on `AIAC-Research-Lab-Dev`. |
| Real Supabase Auth users / invitation emails | **None created or sent.** Live behavior is unverified. |

Every new endpoint fails closed (503) until JWT config, migration 002 and `SUPABASE_INVITE_REDIRECT_URL` are in place.

## 1. Initial-release permissions (final decision)

| Capability | admin | faculty | pod_lead | scholar | student |
|---|---|---|---|---|---|
| Sign in, `GET /auth/me` (own account, role, status, assigned pod) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Admin Portal, list / view / review / shortlist applications | ✓ | ✗ | ✗ | ✗ | ✗ |
| Approve / reject | ✓ | ✗ | ✗ | ✗ | ✗ |
| Provision accounts, assign roles and pods, manage account status | ✓ | ✗ | ✗ | ✗ | ✗ |

- Only **active** accounts get these; `pending` accounts see the minimal `/auth/me` only.
- Faculty and Pod Lead remain distinct roles (schema, `/auth/me`, permission hints). They have **no** application-admin privileges.

**Enforcement (three layers, the same decision in each):**
1. **Router dependencies:**
   - `require_application_reviewer` / `require_application_status_changer` resolve to `admin` while `INITIAL_RELEASE_ADMIN_ONLY = True`.
   - `require_platform_admin` is always `admin`.
   - `INITIAL_RELEASE_ADMIN_ONLY` is a **code constant** in `app/core/permissions.py`, not an environment variable.
2. **Services:**
   - `resolve_pod_scope` returns *no scope* for non-admins.
   - The review and status services re-check the role.
   - The user and provisioning services re-check admin.
3. **PostgreSQL functions:**
   - `admin_record_application_review` / `admin_set_application_status` now require `role = 'admin'`.
   - Every §8 function calls `aiac_require_active_admin()`, which takes a `FOR SHARE` lock on the actor.

The scoped faculty / pod_lead code from 7B.3 is kept but **dormant**. Re-enabling it requires an approved change to the constant **and** to the SQL checks. `POD_SCOPE_ASSIGNMENT_ROLES` alone cannot re-enable it (tested).

## 2. Provisioning endpoints

### `POST /api/v1/admin/applications/{application_id}/provision`
- **Body:** `{role: student|scholar|pod_lead|faculty (default student), resend_invitation: bool}`. `extra="forbid"`.
  - Sending `admin`, `email`, `redirect_to`, `password`, `auth_user_id` or `account_status` returns 422.
- **200:** the account was created (or already existed from this request). The response carries the provisioning and invitation outcomes **separately**:

  ```
  {message, application_id, request_id, provisioning_status, requested_role, account_id,
   invitation_status, invitation_attempt_count, invitation_sent_at, attempt_count, last_error_code}
  ```

  If the invitation failed, `invitation_status = "failed"` and the message says "invitation delivery FAILED".
- **409:**
  - `APPLICATION_NOT_APPROVED`, `ACCOUNT_ALREADY_EXISTS`, `PROVISIONING_IN_PROGRESS` (concurrent attempt)
  - `PROVISIONING_ROLE_MISMATCH`, `AUTH_IDENTITY_CONFLICT`, `AUTH_IDENTITY_IN_USE`
  - `PROVISIONING_REQUIRES_REVIEW`, `PROVISIONING_ATTEMPTS_EXHAUSTED`, `PROVISIONING_LEASE_LOST`
- **503:**
  - `PROVISIONING_NOT_CONFIGURED`: no trusted redirect. Checked **before** any Auth or DB change.
  - `PROVISIONING_INCOMPLETE`: partial progress is persisted; retry safely. Never reported as success.
  - `SERVICE_UNAVAILABLE`.

### `GET /api/v1/admin/applications/{application_id}/provisioning`
Returns the same status fields, or `provisioning_status = "not_requested"`. The lease token is never returned.

## 3. Provisioning algorithm and recovery

```
begin (RPC, lease)  ->  Auth create_user  ->  record identity (RPC)  ->  complete account (RPC)  ->  invite  ->  record outcome (RPC)
```

1. **`admin_begin_provisioning`**
   - Checks: active admin actor, `approved` application, non-admin role, no existing account by email/USN, no other in-flight request for that email.
   - Creates or resumes the `account_provisioning_requests` row.
   - Takes a 120 s **lease** (fencing token). A concurrent attempt gets 409 `PROVISIONING_IN_PROGRESS`.
2. **Supabase Auth `admin.create_user`**
   - Arguments: `{email, email_confirm: false, app_metadata: {aiac_provisioning_request_id}}`.
   - **No password** is generated or set. `app_metadata` is writable only with the service role, so the marker proves the identity belongs to this request.
   - **Email already exists:** the gateway looks the user up (`list_users`, paged and capped). It adopts the identity **only if the marker equals this request id and the email matches**. That only happens when an earlier attempt created the identity and then lost its DB write.
   - Any other identity (no marker, another request's marker, signed-in user) moves the request to `needs_reconciliation` and returns 409 `AUTH_IDENTITY_CONFLICT`. **An unrelated identity is never attached on email match alone.**
3. **`admin_record_provisioning_identity`**
   - Stores `auth_user_id` and audits `provisioning_auth_identity_created` or `provisioning_reconciled`.
   - If this write fails, the identity still carries our marker, so the retry in step 2 reconciles it instead of creating a duplicate (tested).
4. **`admin_complete_provisioning`** (one transaction)
   - Writes `user_accounts` (**pending**), `account_roles`, `student_applications.account_id` and the request `completed` status, plus the `account_created` audit row.
   - Any failure rolls the whole transaction back (PGlite: no partial account, role or link).
   - **Duplicate-account race:** compensation deletes the Auth identity **only if** the marker matches, it never signed in, the email matches and no account references it. Otherwise → `needs_reconciliation`.
5. **Invitation:** `admin.invite_user_by_email(email, {redirect_to: SUPABASE_INVITE_REDIRECT_URL})`.
   - The result is recorded as `invitation_sent` or `invitation_failed` with a short error code.
   - A failed invitation never rolls back the account.
   - Retry by calling `provision` again: a failed invitation is retried automatically, or pass `resend_invitation: true` to re-send a successful one. The account is not touched.
6. **Lease release:** every exit path releases the lease, best effort. If that fails, the lease expires.

**Guarantees:**
- The application stays `approved` in every outcome.
- A new account is `pending`, so `/auth/me` returns only `view_own_profile` and every other protected endpoint returns 403 until an Admin activates it (`PATCH /admin/users/{id}/status {"status":"active"}`).
- `last_error_code` and audit rows hold short codes only. Invitation tokens and links are never requested (`generate_link` is not used), logged or stored, and emails are not logged (tested).

**Manual reconciliation:** `needs_reconciliation` / `failed` requests are blocked (`PROVISIONING_REQUIRES_REVIEW`). There is **no** reset endpoint in this phase. An Admin must investigate in Supabase, and a reset operation needs a separate approval.

## 4. User Management (Admin-only)

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/admin/users` | `page`, `page_size` ≤100, `search` (allowlisted chars; name/email/USN), `role`, `status`, `pod_id`, `sort` (`name_asc` default, `name_desc`, `created_desc`, `created_asc`, `email_asc`), `summary=true` for status counts |
| GET | `/api/v1/admin/users/{user_id}` | Includes `role`, `assigned_pod`, `linked_directory_profile` (boolean only) |
| PATCH | `/api/v1/admin/users/{user_id}/role` | `{role: faculty|pod_lead|scholar|student, reason?}` |
| PATCH | `/api/v1/admin/users/{user_id}/status` | `{status: active|suspended|inactive, reason}`; `reason` (5–300) is required for suspend/deactivate |

**Allowed status transitions:**
- `pending → active | inactive`
- `active → suspended | inactive`
- `suspended → active | inactive`
- `inactive → active`

No endpoint deletes an account (`DELETE /admin/users/{id}` returns 405).

**Privilege protections, enforced in SQL and pre-checked in the service:**
- `admin` can never be granted via the API: 422 at the schema, `ADMIN_ASSIGNMENT_NOT_PERMITTED` in SQL.
- An admin can't change their own role or status (`SELF_MODIFICATION_NOT_ALLOWED`).
- **Last active admin:** an advisory transaction lock serializes all role and status changes. The function refuses to demote, suspend or deactivate the last active admin (`LAST_ACTIVE_ADMIN`).
  - Concurrent mutual demotion leaves exactly one active admin (tested).
- Each mutation is one RPC: state change + `state_version++` + audit row (`role_changed` / `account_status_changed`), with an `Idempotency-Key` replay (`replayed: true`) and `IDEMPOTENCY_KEY_REUSED` detection.

## 5. Basic pod assignment

| Method | Path | Notes |
|---|---|---|
| GET | `/api/v1/admin/pods` | `{pod_id, badge, name, number}` from Member 1's existing `pods` (dropdown) |
| GET | `/api/v1/admin/users/{user_id}/pod` | Current assignment or `null` |
| PUT | `/api/v1/admin/users/{user_id}/pod` | `{pod_id}`; assign or change. Same pod → 409 `POD_ALREADY_ASSIGNED`; unknown pod → 422 `INVALID_POD` |
| DELETE | `/api/v1/admin/users/{user_id}/pod` | Remove the assignment (not the account). None → 409 `NO_POD_ASSIGNMENT` |

**Data model: the smallest privacy-preserving association.** No existing link fits:
- `person_pods` needs a public `people` directory row.
- Applicants must **never** be auto-published to `people`.

So migration 002 §8 adds a private table:

```
account_pod_assignments(account_id PK → user_accounts ON DELETE CASCADE,
                        pod_id → pods ON DELETE CASCADE,
                        assigned_by_account_id → user_accounts RESTRICT, assigned_at, timestamps)
```

- **One pod per member** in the initial release (PK on `account_id`).
- RLS is on with zero policies. Only `service_role` has SELECT/INSERT/UPDATE/DELETE (DELETE exists only to remove an assignment).
- `people`, `person_pods` and `pods` are **never written**. PGlite asserts the `people` + `person_pods` row counts are unchanged.
- `account_roles.role` and `person_pods.assignment_role` stay separate. A pod assignment never changes the account role, and there is no auto-conversion.
- Pod changes are audited as `pod_assigned` / `pod_unassigned` (target type `pod_assignment`).
- `/auth/me` and the user responses show `assigned_pod {pod_id, pod_badge, pod_name}` for **active** accounts. The existing `pods` (directory `person_pods`) field is unchanged. Role and status still come only from PostgreSQL.

## 6. Migration 002 changes in 7B.4 (approval required)

**Admin-only in the 7B.3 functions:** the actor check is now `role = 'admin'`. The scoped branches are retained but unreachable.

**Vocabulary and CHECKs:**
- `account_provisioning_requests.requested_role` CHECK widened to `student, scholar, pod_lead, faculty`. **Admin is still excluded.**
- `rbac_audit_logs` gains the actions `pod_assigned` / `pod_unassigned` and the target type `pod_assignment`.

**New §8:**
- **Table:** `account_pod_assignments`.
- **Functions:**
  - Helpers: `aiac_require_active_admin`, `aiac_provisioning_state`, `aiac_lock_provisioning`.
  - Provisioning: `admin_begin_provisioning`, `admin_record_provisioning_identity`, `admin_complete_provisioning`, `admin_record_provisioning_outcome`.
  - User and pod management: `admin_set_account_role`, `admin_set_account_status`, `admin_set_account_pod`.
- **Function properties:** all are `SECURITY INVOKER` with `SET search_path = ''`, raise AC4xx fixed codes, and have EXECUTE revoked from PUBLIC/anon/authenticated and granted to `service_role` only.

**Housekeeping:**
- §8.11 is marked `[APPROVAL REQUIRED: ACCESS CONTROL]`.
- The guard block rejects re-runs if `account_pod_assignments` exists.
- The rollback notes list every 7B.4 object.

**What stays the same:**
- Audit rows remain append-only.
- Existing grants, RLS flags and policies are byte-identical before and after (verified).
- Public application submission is unchanged: no grant or policy on `student_applications` is touched, and the INSERT path still defaults to `submitted`.

## 7. Live configuration required (not done in this phase)
1. Approve and apply migration 002 (§1–§8) to the shared Dev project. This must be done by the approver, not automatically.
2. Verify the JWT settings (`auth-rbac-backend-foundation.md` §3).
3. In backend `.env` (never frontend, never committed):
   - `SUPABASE_URL` and the service-role key already used by `get_supabase_admin_client`.
   - `SUPABASE_INVITE_REDIRECT_URL`: `https`. `http` is allowed only for localhost outside production.
4. Supabase Auth settings:
   - Add the same URL to **Redirect URLs**.
   - Keep **public sign-ups disabled**.
   - Configure the **Invite user** email template and SMTP/rate limits.
   - Confirm the invite link lands on a page that sets the password via Supabase JS.
5. Bootstrap the first admin out-of-band (audited SQL by the DB owner), because the API can never grant `admin`.
6. Frontend wiring for the Admin Portal pages (a separate phase).

## 8. Security limitations and blockers
- **Unverified live behavior:**
  - The PostgREST embed hints (`account_roles!account_roles_account_id_fkey`, `account_pod_assignments!…_fkey`); constraint names are PGlite-verified.
  - The RPC jsonb return shape.
  - The SDK error codes (`email_exists`).
  - The `invite_user_by_email` behavior for a user pre-created with `create_user`. GoTrue normally re-invites unconfirmed users; this needs live confirmation.
- **The email lookup scans `list_users` pages**, capped at 50×200 users. Beyond that it fails closed (`AUTH_LOOKUP_LIMIT` → `PROVISIONING_INCOMPLETE`).
- **Compensation order:** compensation deletes the Auth user before recording `compensated`. If that DB write fails, the next attempt hits `AUTH_IDENTITY_MISSING` and goes to `needs_reconciliation` (safe, but manual).
- **No reset endpoint:** reconciliation of `needs_reconciliation` / `failed` requests is manual.
- **Residual trust:** the table owner and `service_role` remain trusted. Triggers and functions don't protect against the DB owner.
