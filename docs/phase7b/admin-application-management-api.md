# Phase 7B.3: Admin Application Management Backend APIs

> **Phase 7B.4 update: initial release is Admin-only.** Every endpoint below now requires an active **admin** (`app/core/permissions.py`, `INITIAL_RELEASE_ADMIN_ONLY = True`, a code constant rather than an env var). Faculty and Pod Lead get 403 `INSUFFICIENT_ROLE` on all four endpoints, whatever `POD_SCOPE_ASSIGNMENT_ROLES` says. The SQL functions re-check `role = 'admin'` under lock. The scoped faculty / pod_lead logic described below is **preserved but dormant**. It is covered only by service-level tests that patch the constant. See `account-provisioning-user-management.md`.

| Item | State |
|---|---|
| 4 endpoints, schemas, service, repository, pod-scope resolver | **Implemented** (local code) |
| API tests | **Mocked**: synthetic JWTs, in-memory account and application stores |
| SQL functions and `application_reviews` (migration 002 §7) | **Proposed only**. Verified on disposable PGlite (80/80). Not executed on Supabase. |
| Live behavior | **Unverified.** Every endpoint fails closed (503) until JWT config and migration 002 are in place. |

## 1. Endpoints

All four endpoints require a Bearer JWT, a live `active` account with exactly one canonical role, and `Cache-Control: no-store`. No DELETE route exists (405).

### `GET /api/v1/admin/applications`
- **Roles:** admin (global), faculty and pod_lead (scoped).
- **Query parameters:**

  | Parameter | Values |
  |---|---|
  | `page` | 1–10000 |
  | `page_size` | 1–100 (default 20) |
  | `status` | one of the 5 statuses |
  | `category` | `student_applicant` \| `research_applicant` |
  | `intake_cycle` | `[A-Za-z0-9 ._-]{1,40}` |
  | `pod_id` | UUID |
  | `search` | `[A-Za-z0-9 @._+-]{1,100}`; matches name, email, USN or ref, case-insensitive |
  | `sort` | `date_desc` (default), `date_asc`, `name_asc`, `name_desc`, `ref_asc`, `status_asc` |

  Anything else returns 422. The search allowlist makes PostgREST filter injection impossible.
- **Response:** `{items, total, page, page_size, summary{total, submitted, under_review, shortlisted, approved, rejected}, scope: "global"|"assigned"}`.
- **List items:** contract fields, plus `provisioning_status`, which is separate from the application `status`. Detail-only PII (phone, motivation, etc.) is excluded.

### `GET /api/v1/admin/applications/{application_id}` *(new contract decision: please review)*
- **Fields:** all list fields, plus `phone`, `college`, `github_url`, `experience`, `motivation`, `weekly_hours`, `evaluation_acknowledged`, `status_updated_at`, `reviewed_by_account_id`, `decided_by_account_id`, `decision_notes`, `updated_at`.
- **Nested:** `provisioning{status, invitation_status}` and `reviews[]` (full review history, newest first).
- **Status codes:** 404 if the application doesn't exist; **403** if it is outside the caller's scope (per contract T-10); 422 for a malformed UUID.

### `POST /api/v1/admin/applications/{application_id}/review`
- **Roles:** admin, faculty and pod_lead (scoped).
- **Body:** `{recommendation: recommend_approve|recommend_reject|needs_followup, review_notes: 5–2000 chars}`. `extra="forbid"`.
- **Status effect:** a review by admin or faculty moves `submitted → under_review`. **A Pod Lead review never changes status.**
- **Response:** `{message, application_id, review_id, status, previous_status, review_recommendation, reviewed_at, replayed}`.
- **Status codes:** 200, 401, 403, 404, 409 (`APPLICATION_FINALIZED`), 422, 503.

### `PATCH /api/v1/admin/applications/{application_id}/status`
- **Roles:** admin, and faculty for scoped non-final moves only. Pod Lead gets 403.
- **Body:** `{status: under_review|shortlisted|approved|rejected, expected_status?, decision_notes?, rejection_reason?}`. `extra="forbid"`.
  - `rejection_reason` (5–1000 chars) is required for `rejected` and forbidden otherwise.
  - `decision_notes` is only allowed for final decisions.
- **Response:** `{message, application_id, status, previous_status, decided_at, account_id, provisioning_status, replayed}`. On approval, `provisioning_status` stays `not_requested`, and the message never claims an account was created.
- **409 codes:** `INVALID_TRANSITION`, `APPLICATION_FINALIZED`, `STALE_STATUS` (an `expected_status` mismatch), `IDEMPOTENCY_KEY_REUSED`.

**Optional header on both mutations:** `Idempotency-Key: <uuid>`. A retry with the same key returns the original result with `replayed: true` and writes nothing new. Without the header, the server generates a key. Status-based protection still prevents double decisions, but duplicate *reviews* are only de-duplicated when the client sends a key.

## 2. Contract decisions for review
1. **Detail endpoint shape** as above, including reviewer history.
2. **Faculty may use `PATCH .../status`**, but only for `submitted → under_review` and `under_review → shortlisted` within scope. The Phase 7A contract listed this endpoint as admin-only.
3. **Pod Lead is recommendation-only.** Pod Leads cannot change status at all, including shortlisting. This is pending Member 1's confirmation.
4. **Not implemented (422 if sent):**
   - `target_pod_id` in review/status bodies, because reassigning a pod is a mutation that needs its own approval.
   - `activate_linked_account`, which belongs to the provisioning phase.
   - `archived` status, which is not approved.
5. **Audit metadata:** each audit row records the generated `request_id` and the `Idempotency-Key`.

## 3. Role and transition enforcement

| Transition | admin | faculty (scoped) | pod_lead | scholar / student |
|---|---|---|---|---|
| review (recommendation) | ✓ | ✓ | ✓ (no status change) | ✗ |
| `submitted → under_review` | ✓ | ✓ | ✗ | ✗ |
| `under_review → shortlisted` | ✓ | ✓ | ✗ *(pending confirmation)* | ✗ |
| `under_review / shortlisted → approved / rejected` | ✓ | ✗ | ✗ | ✗ |
| anything from `approved` / `rejected` | ✗ terminal | ✗ | ✗ | ✗ |

**Pod scope:** set via `POD_SCOPE_ASSIGNMENT_ROLES` (e.g. `faculty:oversight,pod_lead:pod_anchor`).
- **Default is empty**, so faculty and pod_lead get an empty list and 403 on detail, review and status. Scope is never widened.
- A malformed mapping disables all scoped access.
- No directory link (`person_id`), or no matching `person_pods` row, means no scope.
- Applications with `target_pod_id = NULL` are admin-only.

**Three enforcement layers:**
1. **FastAPI dependencies:** JWT, live status and role.
2. **Service:** scope, decisions admin-only, Pod Lead recommendation-only.
3. **PostgreSQL function:** under a row lock it re-checks the actor's live status and role, scope, transition and terminal state.

## 4. Transactions and audit
- `supabase-py`/PostgREST runs each request in its own transaction, so a status update plus an audit insert sent as two requests **would not be atomic**. The backend therefore sends **exactly one RPC per mutation** (a unit test asserts this):
  - `admin_record_application_review(...)`
  - `admin_set_application_status(...)`
- **Each function runs as one transaction:**
  1. `FOR SHARE` lock on the actor account, then `FOR UPDATE` lock on the application.
  2. Authorization re-check.
  3. Idempotency lookup.
  4. State change, plus a review row, plus an audit row.

  Any error, including a failed audit insert, rolls back everything. This was verified on PGlite.
- **Concurrency:** the row lock serializes conflicting decisions. The loser sees the terminal state and gets 409 `APPLICATION_FINALIZED`. `expected_status` adds optimistic staleness detection.
- **Retries:** `rbac_audit_logs.idempotency_key` is UNIQUE. A replay returns the stored result. A key reused for a different action, target, actor or status gets 409.
- **Error contract:** functions raise SQLSTATE `AC403`/`AC404`/`AC409`/`AC422` with fixed code messages. Anything else maps to 503 with a generic message. Logs record exception type and code only, with no applicant data.
- **Security:**
  - Functions are `SECURITY INVOKER` with `SET search_path = ''`.
  - `EXECUTE` is revoked from `PUBLIC`/`anon`/`authenticated` and granted to `service_role` only (verified).
  - `application_reviews` is append-only: there are no `UPDATE`/`DELETE`/`TRUNCATE` grants, and triggers block them.

## 5. Proposed migration changes (002, require Member 1 approval)
- `rbac_audit_logs.idempotency_key uuid NULL UNIQUE`.
- The append-only trigger function's message is now table-generic, so it can be reused.
- New §7:
  - `application_reviews` table (FKs `ON DELETE RESTRICT`, RLS on, zero policies, `service_role` `SELECT, INSERT` only).
  - The two RPC functions.
  - The §7.4 `[APPROVAL REQUIRED: ACCESS CONTROL]` grants.
- The prerequisite guard and rollback notes are updated.
- Existing grants, policies and RLS flags are byte-identical before and after (verified).

## 6. Tests

| Suite | Kind | Result |
|---|---|---|
| `backend/tests/test_admin_applications_api.py` | mocked API | part of 154 |
| `backend/tests/test_application_admin_repository.py` | mocked PostgREST builder | part of 154 |
| `docs/phase7b/proposed-migrations/verify_002_pglite.mjs` | disposable PostgreSQL 19 | 80/80 |

## 7. Remaining live blockers
1. Approve and apply migration 002, including §7.
2. Verify the JWT configuration (see `auth-rbac-backend-foundation.md` §3).
3. Bootstrap the first admin account (audited, out-of-band).
4. Confirm the pod-scope mapping, then set `POD_SCOPE_ASSIGNMENT_ROLES`.
5. Confirm Pod Lead permissions and faculty use of `PATCH .../status`.
6. Wire `admin/applications.html` to these endpoints (frontend phase).
7. The live PostgREST embedding of `account_provisioning_requests` and the RPC JSON return shape are untested against real Supabase.
