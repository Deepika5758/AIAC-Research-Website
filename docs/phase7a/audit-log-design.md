# Phase 7A — Audit-Log & Transactional Outbox Design

**Document Type:** Security Audit & Cross-System Synchronization Specification (**PROPOSED — Not Implemented**)  
**Authoritative Source of Truth:** PostgreSQL (`user_accounts` and `account_roles`) remains the authoritative authorization source of truth. FastAPI must check live PostgreSQL `account_status` and `role` on every protected request rather than trusting stale JWT `app_metadata` claims.

---

## 1. Audited Administrative & Security Actions

| Category | Standardized `action` Value | Trigger Event |
| :--- | :--- | :--- |
| **Account Creation & Provisioning** | `account_provisioned`, `provisioning_recovered`, `provisioning_missing_detected` | Initial signup provisioning, idempotent recovery, or detection of an Auth user missing `user_accounts`. |
| **Application Review & Decision** | `application_reviewed`, `application_approved`, `application_rejected`, `application_archived`, `application_linked` | Faculty/Pod Lead review notes, Admin final decision, or verified applicant linking. |
| **Role Assignment & Changes** | `role_assigned`, `role_changed` | Initial role insertion or Admin in-place role update in `account_roles`. |
| **Account Lifecycle Status** | `account_activated`, `account_deactivated`, `account_suspended`, `account_reinstated` | Admin changes `user_accounts.account_status`. |
| **Pod Membership & Assignments** | `person_linked`, `pod_assignment_added`, `pod_assignment_removed` | Admin links `user_accounts.person_id` or updates `person_pods`. |
| **Access-Control & Outbox Sync** | `auth_sync_failed`, `auth_sync_reconciled`, `auth_sync_superseded`, `auth_sync_stale_lease_rejected`, `session_revocation_requested` | Retry exhaustion, reconciliation drift fix, stale-event supersession, stale lease rejection, or revocation trigger. |

---

## 2. Proposed Audit Table: `public.rbac_audit_logs` & Retention Strategy

### Resolving Foreign-Key vs. Append-Only Conflicts
Using `ON DELETE SET NULL` foreign keys on `rbac_audit_logs` creates a direct conflict with a strict `BEFORE UPDATE OR DELETE` append-only trigger: if a referenced `auth.users` or `user_accounts` row is ever deleted, PostgreSQL attempts to `UPDATE` the audit log columns to `NULL`, which either fails the trigger (blocking deletion) or mutates historical audit records (erasing forensic actor/target linkage).

**Chosen Consistent Retention Strategy:**
1. **Immutable UUID References (No Foreign Keys to Deletable Identities):** `actor_auth_user_id`, `actor_account_id`, and `target_account_id` are stored as **plain immutable `uuid` references** (no `FOREIGN KEY` and no `ON DELETE SET NULL` cascade).
2. **Soft Deletion as Primary Lifecycle:** Normal Admin Portal workflows never physically delete `user_accounts` or `student_applications`; accounts are deactivated or suspended (`inactive` / `suspended`), and applications are `archived` (Phase 5 Decision 7).
3. **Physical Deletion Restricted & Conflict-Free:** If an exceptional authorized erasure removes a `user_accounts` or `auth.users` record out-of-band, `rbac_audit_logs` does not receive cascading `UPDATE`s, so parent deletion is unblocked and historical audit records stay intact and immutable.
4. **No Sensitive Secrets in Audit JSON:** `old_value` and `new_value` store only sanitized state metadata (`role`, `account_status`, `person_id`, `status`), never passwords, tokens, or private keys.

| Column | Data Type | Nullability & Default | Constraints / Indexes | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL DEFAULT gen_random_uuid()` | `PRIMARY KEY` | Audit record ID. |
| `actor_auth_user_id` | `uuid` | `NULL` | No FK (immutable UUID reference) | Auth user performing action (`NULL` for automated reconciliation). |
| `actor_account_id` | `uuid` | `NULL` | No FK (immutable UUID reference) | Private account of actor. |
| `target_account_id` | `uuid` | `NULL` | No FK (immutable UUID reference) | Affected user account (nullable for unlinked `student_applications`). |
| `action` | `text` | `NOT NULL` | `CHECK (char_length(btrim(action)) BETWEEN 3 AND 80)` | Standardized event name. |
| `target_table` | `text` | `NOT NULL` | — | Affected table name. |
| `target_id` | `text` | `NOT NULL` | — | Target record primary/composite key. |
| `old_value` | `jsonb` | `NULL` | `CHECK (old_value IS NULL OR jsonb_typeof(old_value) = 'object')` | Sanitized prior state. |
| `new_value` | `jsonb` | `NULL` | `CHECK (new_value IS NULL OR jsonb_typeof(new_value) = 'object')` | Sanitized new state. |
| `reason` | `text` | `NULL` | `CHECK (reason IS NULL OR char_length(reason) <= 500)` | Admin justification or rejection reason. |
| `metadata` | `jsonb` | `NOT NULL DEFAULT '{}'::jsonb` | `CHECK (jsonb_typeof(metadata) = 'object')` | Context (`request_id`, `outbox_id`, `state_version`, `auth_sync_status`). |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — | Immutable event timestamp. |

### Append-Only Protection Against Ordinary Users
1. **PostgreSQL Grants:** `REVOKE ALL ON TABLE public.rbac_audit_logs FROM PUBLIC, anon, authenticated; GRANT SELECT, INSERT ON TABLE public.rbac_audit_logs TO service_role;` (Admin reads route via FastAPI using `require_roles('admin')`).
2. **Database Trigger (`PROPOSED`):** A `BEFORE UPDATE OR DELETE` trigger raising `rbac_audit_logs is append-only` blocks all updates and deletes unconditionally.
3. **Ordinary-User Protection:** `anon`, `student`, `scholar`, `pod_lead`, `faculty`, and `pending` accounts have zero read or write access to `rbac_audit_logs`.

---

## 3. Transactional Outbox Schema (`public.auth_sync_outbox`)

PostgreSQL and Supabase Auth are separate systems; a PostgreSQL transaction cannot atomically commit or roll back a Supabase Auth HTTP call. All Supabase Auth metadata syncs and session-revocation tasks are queued via `public.auth_sync_outbox` inside the same PostgreSQL transaction as the mutation and `rbac_audit_logs` insert.

| Column | Data Type | Nullability & Default | Constraints / Foreign Keys | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `id` | `uuid` | `NOT NULL DEFAULT gen_random_uuid()` | `PRIMARY KEY` | Outbox event ID. |
| `account_id` | `uuid` | `NOT NULL` | `FK → public.user_accounts(id) ON DELETE CASCADE` | Target private account. |
| `auth_user_id` | `uuid` | `NOT NULL` | `FK → auth.users(id) ON DELETE CASCADE` | Target Supabase Auth user. |
| `state_version` | `bigint` | `NOT NULL` | `CHECK (state_version >= 1)` | Monotonic `user_accounts.state_version` at enqueue time. |
| `event_type` | `text` | `NOT NULL` | `CHECK (event_type IN ('sync_app_metadata', 'sync_and_revoke_sessions'))` | Work required in Supabase Auth. |
| `idempotency_key` | `text` | `NOT NULL UNIQUE` | — | Deterministic key `sync:{account_id}:{state_version}` preventing duplicate inserts. |
| `payload` | `jsonb` | `NOT NULL` | `CHECK (jsonb_typeof(payload) = 'object')` | Snapshot (`role`, `account_status`, `person_id`, `state_version`). |
| `status` | `text` | `NOT NULL DEFAULT 'pending'` | `CHECK (status IN ('pending', 'processing', 'completed', 'failed'))` | Delivery lifecycle state. |
| `attempt_count` | `integer` | `NOT NULL DEFAULT 0` | `CHECK (attempt_count >= 0)` | Delivery attempts made. |
| `max_attempts` | `integer` | `NOT NULL DEFAULT 5` | `CHECK (max_attempts BETWEEN 1 AND 20)` | Retry ceiling before entering `failed`. |
| `next_retry_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — | Exponential backoff eligibility timestamp. |
| `worker_id` | `text` | `NULL` | — | Worker instance identifier. |
| `lease_token` | `uuid` | `NULL` | — | **Unique fencing token** generated per claim; required for heartbeat/completion/failure writes. |
| `locked_at` | `timestamptz` | `NULL` | — | Timestamp when current lease was acquired or renewed. |
| `lease_expires_at` | `timestamptz` | `NULL` | — | Explicit lease deadline (e.g., `now() + interval '60 seconds'`). |
| `last_error` | `text` | `NULL` | — | Sanitized failure message (no keys/tokens). |
| `completed_at` | `timestamptz` | `NULL` | — | Timestamp when sync completed or was superseded. |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | — | Enqueue timestamp. |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Trigger `BEFORE UPDATE → public.set_updated_at()` | Last update timestamp. |

### Indexes (`auth_sync_outbox`)
- `UNIQUE (account_id, state_version)` and `UNIQUE (idempotency_key)`
- `idx_auth_sync_outbox_claim`: `(status, next_retry_at, account_id, state_version)`
- `CREATE UNIQUE INDEX uq_outbox_one_processing_per_account ON public.auth_sync_outbox (account_id) WHERE status = 'processing';`

---

## 4. Fenced Lease Handling & Eventual-Convergence Strategy

### External HTTP Ordering Limitation (Explicit Statement)
PostgreSQL locks (`FOR UPDATE SKIP LOCKED`, `pg_try_advisory_xact_lock`, and `uq_outbox_one_processing_per_account`) serialize PostgreSQL outbox claims, **but PostgreSQL locks cannot enforce strict execution ordering on an external HTTP API (Supabase Auth Admin API) that does not support conditional version updates**. If a worker's HTTP request stalls in flight past lease expiration, a second worker can reclaim or process a newer `state_version`, and the first worker's delayed HTTP request may still arrive at Supabase Auth afterward and overwrite newer `app_metadata`.

Therefore, the outbox design guarantees **eventual convergence** rather than claiming impossible cross-system HTTP atomicity:

1. **Atomic Enqueue Inside Mutation Transaction:**
   Every Admin role/status RPC atomically updates `user_accounts` / `account_roles`, increments `user_accounts.state_version = state_version + 1`, inserts into `rbac_audit_logs`, and inserts into `auth_sync_outbox` with `state_version` and `idempotency_key`. Audit or outbox failure rolls back the entire transaction (`500`).
2. **Fenced Claim With Unique `lease_token`:**
   - In a short claiming transaction, the worker acquires `pg_try_advisory_xact_lock(hashtext(account_id::text))`, verifies `NOT EXISTS` any active `status = 'processing'` row for that `account_id`, picks the lowest `state_version` eligible `pending` row, and sets:
     `status = 'processing'`, `worker_id = :worker_id`, `lease_token = gen_random_uuid()`, `locked_at = now()`, `lease_expires_at = now() + interval '60 seconds'`, `attempt_count = attempt_count + 1`.
   - Use bounded HTTP timeouts (e.g., 10–15 seconds) well below the 60-second lease window.
3. **Worker Lease Heartbeat / Renewal:**
   - If a worker executes multi-step Auth calls or approaches lease renewal (e.g., after 20 seconds), it renews the lease using a fenced update:
     `UPDATE public.auth_sync_outbox SET locked_at = now(), lease_expires_at = now() + interval '60 seconds' WHERE id = :id AND status = 'processing' AND lease_token = :lease_token;`
   - If `rowcount == 0`, the worker lost ownership (expired/reclaimed) and **aborts immediately** without further Auth calls or completion writes.
4. **Fenced Completion / Failure Updates:**
   - **Only the current lease owner** may transition a row to `completed` or reschedule/fail it:
     `UPDATE public.auth_sync_outbox SET status = 'completed', completed_at = now(), lease_token = NULL, lease_expires_at = NULL WHERE id = :id AND status = 'processing' AND lease_token = :lease_token;`
   - If `rowcount == 0`, the stale worker is rejected, logs `auth_sync_stale_lease_rejected`, and cannot corrupt the newer worker's state.
5. **Post-Auth PostgreSQL State/Version Recheck & Delayed-Worker Recovery:**
   - Before calling Auth, the worker loads the latest authoritative PostgreSQL row (`current_db.state_version`, `account_status`, `person_id`, `role`). If `event.state_version < current_db.state_version` and a newer pending event exists, the worker marks the older row `completed` (`auth_sync_superseded`) via its `lease_token`.
   - **After** the Supabase Auth HTTP call finishes (before completing the outbox row), the worker **re-queries `user_accounts.state_version`** in PostgreSQL:
     - If `current_db.state_version > synced_state_version`, a newer mutation occurred while the HTTP request was in flight. The worker ensures a `pending` outbox event exists (or enqueues a fresh reconciliation sync for `current_db.state_version`) so the latest state is pushed again.
     - If a **delayed old worker** lost its lease (`rowcount == 0` on completion) after its slow HTTP call landed on Supabase Auth and overwrote newer `app_metadata`, the worker triggers/queues an immediate reconciliation check for that `account_id`, **and** the periodic reconciler guarantees convergence.
6. **Periodic Reconciliation Sweep:**
   - A scheduled reconciliation job periodically reads batches of `user_accounts` + `account_roles` (prioritizing accounts mutated recently or flagged by stale-lease events) and compares PostgreSQL state against `auth.admin.get_user_by_id(auth_user_id).app_metadata`.
   - Whenever `app_metadata` (`role`, `account_status`, `person_id`, `state_version`) differs from PostgreSQL's current authoritative state, the reconciler overwrites Supabase Auth `app_metadata` with the latest PostgreSQL state and logs `auth_sync_reconciled`.
7. **Expired-Lease Sweep, Retry Limits & Monitoring:**
   - A lease-recovery sweep checks `status = 'processing' AND lease_expires_at < now()`, resetting recoverable rows to `pending` (clearing `lease_token` and `worker_id`) or marking `status = 'failed'` + logging `auth_sync_failed` once `attempt_count >= max_attempts`.
   - FastAPI responses report `auth_sync_status` honestly (`"completed"`, `"pending"`, or `"failed"`).
   - PostgreSQL remains authoritative on every FastAPI request (`check_account_status()`, `get_current_role()`), so temporary Auth metadata drift cannot grant unauthorized FastAPI access.
