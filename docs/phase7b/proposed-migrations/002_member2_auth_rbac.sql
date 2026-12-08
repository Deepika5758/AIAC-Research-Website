-- ============================================================================
-- 002_member2_auth_rbac.sql  --  *** REVIEW-ONLY PROPOSAL ***
-- ============================================================================
-- STATUS: PROPOSED. NOT APPROVED. NOT EXECUTED AGAINST ANY DATABASE.
--
-- This file is intentionally stored under docs/phase7b/proposed-migrations/
-- and NOT under backend/migrations/, so no tooling picks it up.
-- It must not be run against AIAC-Research-Lab-Dev (or any shared database)
-- until Member 1 has reviewed and approved it, including every section
-- marked "[APPROVAL REQUIRED: ACCESS CONTROL]".
--
-- Design rationale: docs/phase7b/design-clarifications.md
--
-- PREREQUISITES (checked by the guard block below):
--   * 001_initial_schema.sql applied (public.student_applications, public.pods,
--     public.people, public.set_updated_at() exist).
--   * Supabase auth schema present (auth.users).
--   * pgcrypto / gen_random_uuid() available.
--   * None of the new objects exist yet.
--   * Live constraint / trigger / grant inventory of student_applications has
--     been re-checked read-only (pg_constraint, pg_trigger, role_table_grants).
--
-- TRANSACTION BOUNDARY: the whole migration is one transaction. Any failure
-- (including a failed prerequisite) rolls back everything.
--
-- WHAT THIS DOES NOT DO:
--   * Does not modify or drop ANY existing RLS policy.
--   * Does not change ANY grant on ANY existing table.
--   * Does not modify public.people, public.person_roles or public.person_pods.
--   * Does not create any auth.users rows or seed any account / admin.
--   * Does not add an 'archived' application status (not approved).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Prerequisite guard
-- ----------------------------------------------------------------------------
DO $guard$
BEGIN
    IF to_regclass('public.student_applications') IS NULL
       OR to_regclass('public.pods') IS NULL
       OR to_regclass('public.people') IS NULL THEN
        RAISE EXCEPTION '002 prerequisite failed: 001_initial_schema tables missing';
    END IF;
    IF to_regclass('auth.users') IS NULL THEN
        RAISE EXCEPTION '002 prerequisite failed: auth.users missing';
    END IF;
    IF to_regprocedure('public.set_updated_at()') IS NULL THEN
        RAISE EXCEPTION '002 prerequisite failed: public.set_updated_at() missing';
    END IF;
    IF to_regclass('public.user_accounts') IS NOT NULL
       OR to_regclass('public.account_roles') IS NOT NULL
       OR to_regclass('public.rbac_audit_logs') IS NOT NULL
       OR to_regclass('public.account_provisioning_requests') IS NOT NULL
       OR to_regclass('public.application_reviews') IS NOT NULL
       OR to_regclass('public.account_pod_assignments') IS NOT NULL THEN
        RAISE EXCEPTION '002 prerequisite failed: objects already exist (re-run?)';
    END IF;
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'student_applications'
          AND column_name IN ('status', 'account_id', 'target_pod_id')
    ) THEN
        RAISE EXCEPTION '002 prerequisite failed: student_applications already extended';
    END IF;
END
$guard$;

-- ============================================================================
-- 1. public.user_accounts  (private institutional account; 1:1 auth.users)
-- ============================================================================
CREATE TABLE public.user_accounts (
    id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- RESTRICT: an auth identity cannot be deleted out-of-band while an
    -- institutional account references it (no silent account loss).
    auth_user_id            uuid        NOT NULL
                                        REFERENCES auth.users(id) ON DELETE RESTRICT,
    -- Optional link to the PUBLIC directory entry (pod scope via person_pods).
    -- SET NULL: removing a directory entry drops pod scope (fails closed).
    person_id               uuid        NULL
                                        REFERENCES public.people(id) ON DELETE SET NULL,
    full_name               text        NOT NULL,
    email                   text        NOT NULL,
    usn_or_employee_id      text        NULL,
    department              text        NULL,
    account_category        text        NULL,
    account_status          text        NOT NULL DEFAULT 'pending',
    state_version           bigint      NOT NULL DEFAULT 1,
    activated_by_account_id uuid        NULL
                                        REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    activated_at            timestamptz NULL,
    created_at              timestamptz NOT NULL DEFAULT now(),
    updated_at              timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_user_accounts_auth_user_id UNIQUE (auth_user_id),
    CONSTRAINT uq_user_accounts_person_id    UNIQUE (person_id),
    CONSTRAINT uq_user_accounts_email        UNIQUE (email),

    CONSTRAINT chk_user_accounts_full_name
        CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 120),
    CONSTRAINT chk_user_accounts_email
        CHECK (email = lower(btrim(email)) AND char_length(email) BETWEEN 3 AND 254),
    CONSTRAINT chk_user_accounts_usn
        CHECK (usn_or_employee_id IS NULL
               OR (usn_or_employee_id = upper(btrim(usn_or_employee_id))
                   AND char_length(usn_or_employee_id) BETWEEN 1 AND 30)),
    CONSTRAINT chk_user_accounts_department
        CHECK (department IS NULL OR char_length(btrim(department)) <= 120),
    CONSTRAINT chk_user_accounts_category
        CHECK (account_category IS NULL
               OR account_category IN ('student_applicant', 'research_applicant')),
    CONSTRAINT chk_user_accounts_status
        CHECK (account_status IN ('pending', 'active', 'inactive', 'suspended')),
    CONSTRAINT chk_user_accounts_state_version
        CHECK (state_version >= 1),
    CONSTRAINT chk_user_accounts_activation
        CHECK ((activated_at IS NULL) = (activated_by_account_id IS NULL))
);

CREATE UNIQUE INDEX uq_user_accounts_usn_or_employee_id
    ON public.user_accounts (usn_or_employee_id)
    WHERE usn_or_employee_id IS NOT NULL;

CREATE INDEX idx_user_accounts_status
    ON public.user_accounts (account_status);

CREATE TRIGGER trg_user_accounts_set_updated_at
    BEFORE UPDATE ON public.user_accounts
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 2. public.account_roles  (exactly ONE canonical role per account)
-- ============================================================================
CREATE TABLE public.account_roles (
    id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- CASCADE only from the parent account row (which itself is RESTRICT-protected).
    account_id             uuid        NOT NULL
                                       REFERENCES public.user_accounts(id) ON DELETE CASCADE,
    role                   text        NOT NULL DEFAULT 'student',
    assigned_by_account_id uuid        NULL
                                       REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    assigned_at            timestamptz NOT NULL DEFAULT now(),
    reason                 text        NULL,
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_account_roles_account_id UNIQUE (account_id),
    CONSTRAINT chk_account_roles_role
        CHECK (role IN ('admin', 'faculty', 'pod_lead', 'scholar', 'student')),
    CONSTRAINT chk_account_roles_reason
        CHECK (reason IS NULL OR char_length(reason) <= 300)
);

CREATE INDEX idx_account_roles_role ON public.account_roles (role);

CREATE TRIGGER trg_account_roles_set_updated_at
    BEFORE UPDATE ON public.account_roles
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2.1 account_id is immutable (prevents detaching a role from its account)
CREATE FUNCTION public.account_roles_block_account_id_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF NEW.account_id IS DISTINCT FROM OLD.account_id THEN
        RAISE EXCEPTION 'account_roles.account_id is immutable';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_account_roles_account_id_immutable
    BEFORE UPDATE ON public.account_roles
    FOR EACH ROW EXECUTE FUNCTION public.account_roles_block_account_id_change();

-- 2.2 Deferred check: every existing account has exactly one role row at COMMIT.
--     Parent deletion (cascade) is allowed because the parent no longer exists.
CREATE FUNCTION public.enforce_exactly_one_account_role()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
    v_account_id uuid;
    v_count      integer;
BEGIN
    IF TG_TABLE_NAME = 'user_accounts' THEN
        v_account_id := NEW.id;
    ELSE
        v_account_id := OLD.account_id;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.user_accounts WHERE id = v_account_id) THEN
        RETURN NULL;
    END IF;

    SELECT count(*) INTO v_count
    FROM public.account_roles
    WHERE account_id = v_account_id;

    IF v_count <> 1 THEN
        RAISE EXCEPTION 'account % must have exactly one role row (found %)',
            v_account_id, v_count;
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_user_accounts_require_role
    AFTER INSERT ON public.user_accounts
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.enforce_exactly_one_account_role();

CREATE CONSTRAINT TRIGGER trg_account_roles_keep_one
    AFTER UPDATE OR DELETE ON public.account_roles
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION public.enforce_exactly_one_account_role();

-- ============================================================================
-- 3. public.rbac_audit_logs  (append-only security audit trail)
-- ============================================================================
-- Actor / target identifiers are immutable UUID snapshots WITHOUT foreign keys:
-- audit rows must survive deactivation or exceptional deletion of the
-- referenced account / identity, and FK actions (SET NULL / CASCADE) would
-- otherwise mutate or destroy audit history.
CREATE TABLE public.rbac_audit_logs (
    id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    occurred_at        timestamptz NOT NULL DEFAULT now(),
    actor_account_id   uuid        NULL,     -- NULL only for system actions
    actor_auth_user_id uuid        NULL,
    action             text        NOT NULL,
    target_type        text        NOT NULL,
    target_id          uuid        NOT NULL,
    target_account_id  uuid        NULL,
    old_value          jsonb       NULL,
    new_value          jsonb       NULL,
    reason             text        NULL,
    request_id         text        NULL,
    -- Retry de-duplication for administrative mutations (7B.3).
    idempotency_key    uuid        NULL,
    metadata           jsonb       NOT NULL DEFAULT '{}'::jsonb,

    CONSTRAINT chk_rbac_audit_action CHECK (action IN (
        'account_created', 'account_status_changed', 'role_assigned', 'role_changed',
        'application_status_changed', 'application_reviewed', 'application_decided',
        'provisioning_requested', 'provisioning_auth_identity_created',
        'provisioning_account_created', 'provisioning_completed', 'provisioning_failed',
        'provisioning_reconciled', 'provisioning_compensated',
        'invitation_sent', 'invitation_failed',
        'access_denied_inactive_account',
        'pod_assigned', 'pod_unassigned'
    )),
    CONSTRAINT chk_rbac_audit_target_type CHECK (target_type IN (
        'user_account', 'account_role', 'student_application', 'provisioning_request',
        'pod_assignment'
    )),
    CONSTRAINT chk_rbac_audit_actor_pair
        CHECK (actor_account_id IS NOT NULL OR actor_auth_user_id IS NULL),
    CONSTRAINT chk_rbac_audit_reason
        CHECK (reason IS NULL OR char_length(reason) <= 1000),
    CONSTRAINT chk_rbac_audit_request_id
        CHECK (request_id IS NULL OR char_length(request_id) <= 128),
    CONSTRAINT chk_rbac_audit_metadata_size
        CHECK (pg_column_size(metadata) <= 8192),
    CONSTRAINT uq_rbac_audit_idempotency_key UNIQUE (idempotency_key)
);

CREATE INDEX idx_rbac_audit_target
    ON public.rbac_audit_logs (target_type, target_id, occurred_at DESC);
CREATE INDEX idx_rbac_audit_actor
    ON public.rbac_audit_logs (actor_account_id, occurred_at DESC);
CREATE INDEX idx_rbac_audit_target_account
    ON public.rbac_audit_logs (target_account_id, occurred_at DESC);
CREATE INDEX idx_rbac_audit_action
    ON public.rbac_audit_logs (action, occurred_at DESC);

CREATE FUNCTION public.rbac_audit_logs_block_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION '% is append-only (% blocked)', TG_TABLE_NAME, TG_OP;
END;
$$;

CREATE TRIGGER trg_rbac_audit_logs_no_update_delete
    BEFORE UPDATE OR DELETE ON public.rbac_audit_logs
    FOR EACH ROW EXECUTE FUNCTION public.rbac_audit_logs_block_mutation();

CREATE TRIGGER trg_rbac_audit_logs_no_truncate
    BEFORE TRUNCATE ON public.rbac_audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION public.rbac_audit_logs_block_mutation();

-- TRUNCATE bypasses row triggers: block it on the account tables as well.
CREATE FUNCTION public.block_truncate()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'TRUNCATE on % is prohibited', TG_TABLE_NAME;
END;
$$;

CREATE TRIGGER trg_account_roles_no_truncate
    BEFORE TRUNCATE ON public.account_roles
    FOR EACH STATEMENT EXECUTE FUNCTION public.block_truncate();

CREATE TRIGGER trg_user_accounts_no_truncate
    BEFORE TRUNCATE ON public.user_accounts
    FOR EACH STATEMENT EXECUTE FUNCTION public.block_truncate();

-- ============================================================================
-- 4. public.student_applications  (review / decision extension)
-- ============================================================================
-- All new columns are NULLable or have safe defaults, so the existing
-- POST /api/v1/applications/ insert (which never sends these columns) keeps
-- working unchanged. Existing rows become 'submitted'.
--
-- NOTE: no applicant_auth_user_id column. The identity chain is
--   student_applications.account_id -> user_accounts.id -> user_accounts.auth_user_id
ALTER TABLE public.student_applications
    ADD COLUMN status                 text        NOT NULL DEFAULT 'submitted',
    ADD COLUMN application_category   text        NOT NULL DEFAULT 'student_applicant',
    ADD COLUMN target_pod_id          uuid        NULL
                                      REFERENCES public.pods(id) ON DELETE SET NULL,
    ADD COLUMN status_updated_at      timestamptz NULL,
    ADD COLUMN review_recommendation  text        NULL,
    ADD COLUMN review_notes           text        NULL,
    ADD COLUMN reviewed_by_account_id uuid        NULL
                                      REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    ADD COLUMN reviewed_at            timestamptz NULL,
    ADD COLUMN decided_by_account_id  uuid        NULL
                                      REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    ADD COLUMN decided_at             timestamptz NULL,
    ADD COLUMN decision_notes         text        NULL,
    ADD COLUMN rejection_reason       text        NULL,
    -- Set only after successful provisioning (separate from the decision).
    ADD COLUMN account_id             uuid        NULL
                                      REFERENCES public.user_accounts(id) ON DELETE RESTRICT;

ALTER TABLE public.student_applications
    ADD CONSTRAINT chk_student_applications_status
        CHECK (status IN ('submitted', 'under_review', 'shortlisted', 'approved', 'rejected')),
    ADD CONSTRAINT chk_student_applications_category
        CHECK (application_category IN ('student_applicant', 'research_applicant')),
    ADD CONSTRAINT chk_student_applications_recommendation
        CHECK (review_recommendation IS NULL
               OR review_recommendation IN ('recommend_approve', 'recommend_reject', 'needs_followup')),
    ADD CONSTRAINT chk_student_applications_review_notes
        CHECK (review_notes IS NULL OR char_length(review_notes) <= 2000),
    ADD CONSTRAINT chk_student_applications_review_pair
        CHECK ((reviewed_at IS NULL) = (reviewed_by_account_id IS NULL)),
    ADD CONSTRAINT chk_student_applications_decision_notes
        CHECK (decision_notes IS NULL OR char_length(decision_notes) <= 2000),
    ADD CONSTRAINT chk_student_applications_rejection_reason
        CHECK (rejection_reason IS NULL OR char_length(btrim(rejection_reason)) BETWEEN 1 AND 1000),
    -- Decided iff terminal; decider and timestamp always recorded together.
    ADD CONSTRAINT chk_student_applications_decision_pair
        CHECK ((status IN ('approved', 'rejected'))
               = (decided_at IS NOT NULL AND decided_by_account_id IS NOT NULL)),
    ADD CONSTRAINT chk_student_applications_decision_fields
        CHECK ((decided_at IS NULL) = (decided_by_account_id IS NULL)),
    ADD CONSTRAINT chk_student_applications_rejection_required
        CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL),
    ADD CONSTRAINT chk_student_applications_rejection_only_when_rejected
        CHECK (status = 'rejected' OR rejection_reason IS NULL),
    -- Account link only for approved applications.
    ADD CONSTRAINT chk_student_applications_account_link
        CHECK (account_id IS NULL OR status = 'approved');

CREATE INDEX idx_student_applications_status
    ON public.student_applications (status, submitted_at DESC);
CREATE INDEX idx_student_applications_target_pod
    ON public.student_applications (target_pod_id, status);
CREATE INDEX idx_student_applications_account_id
    ON public.student_applications (account_id)
    WHERE account_id IS NOT NULL;

-- 4.1 Server-enforced status transitions (role checks stay in FastAPI, since
--     the backend writes with service_role and the DB cannot see the caller).
CREATE FUNCTION public.enforce_application_status_transition()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'submitted'
           OR NEW.reviewed_by_account_id IS NOT NULL
           OR NEW.decided_by_account_id IS NOT NULL
           OR NEW.account_id IS NOT NULL THEN
            RAISE EXCEPTION 'new applications must start as submitted with no review/decision/account';
        END IF;
        RETURN NEW;
    END IF;

    -- Terminal applications: decision record is frozen.
    IF OLD.status IN ('approved', 'rejected') THEN
        IF NEW.status IS DISTINCT FROM OLD.status
           OR NEW.decided_by_account_id IS DISTINCT FROM OLD.decided_by_account_id
           OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
           OR NEW.decision_notes IS DISTINCT FROM OLD.decision_notes
           OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
            RAISE EXCEPTION 'application decision is final (status %)', OLD.status;
        END IF;
        -- account_id may be set once (provisioning), never changed afterwards.
        IF OLD.account_id IS NOT NULL
           AND NEW.account_id IS DISTINCT FROM OLD.account_id THEN
            RAISE EXCEPTION 'application account link is immutable once set';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.status IS DISTINCT FROM OLD.status THEN
        IF NOT ((OLD.status, NEW.status) IN (
                ('submitted',    'under_review'),
                ('under_review', 'shortlisted'),
                ('under_review', 'approved'),
                ('under_review', 'rejected'),
                ('shortlisted',  'approved'),
                ('shortlisted',  'rejected'))) THEN
            RAISE EXCEPTION 'invalid application status transition % -> %',
                OLD.status, NEW.status;
        END IF;
        NEW.status_updated_at := pg_catalog.now();
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_student_applications_status_transition
    BEFORE INSERT OR UPDATE ON public.student_applications
    FOR EACH ROW EXECUTE FUNCTION public.enforce_application_status_transition();

-- ============================================================================
-- 5. public.account_provisioning_requests  (idempotent provisioning tracking)
-- ============================================================================
-- Persistent, retry-safe record of each approved application's provisioning.
-- Replaces the generic Phase 7A auth_sync_outbox for this phase: authorization
-- never reads JWT app_metadata, so no metadata-sync outbox is required yet.
CREATE TABLE public.account_provisioning_requests (
    id                          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id              uuid        NOT NULL
                                            REFERENCES public.student_applications(id) ON DELETE RESTRICT,
    idempotency_key             uuid        NOT NULL DEFAULT gen_random_uuid(),
    requested_by_account_id     uuid        NOT NULL
                                            REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    normalized_email            text        NOT NULL,
    -- Provisioning from an application can never create an admin (7B.4).
    requested_role              text        NOT NULL DEFAULT 'student',
    status                      text        NOT NULL DEFAULT 'requested',
    -- UUID snapshot, no FK: compensation may legitimately delete an orphan
    -- identity this workflow created; the audit log keeps the history.
    auth_user_id                uuid        NULL,
    auth_identity_created_by_us boolean     NOT NULL DEFAULT false,
    account_id                  uuid        NULL
                                            REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    invitation_status           text        NOT NULL DEFAULT 'not_sent',
    invitation_attempt_count    integer     NOT NULL DEFAULT 0,
    invitation_sent_at          timestamptz NULL,
    attempt_count               integer     NOT NULL DEFAULT 0,
    max_attempts                integer     NOT NULL DEFAULT 5,
    next_attempt_at             timestamptz NULL,
    last_error_code             text        NULL,   -- short code only, never raw errors / PII
    lease_token                 uuid        NULL,
    lease_expires_at            timestamptz NULL,
    created_at                  timestamptz NOT NULL DEFAULT now(),
    updated_at                  timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT uq_provisioning_application  UNIQUE (application_id),
    CONSTRAINT uq_provisioning_idempotency  UNIQUE (idempotency_key),
    CONSTRAINT uq_provisioning_auth_user_id UNIQUE (auth_user_id),
    CONSTRAINT uq_provisioning_account_id   UNIQUE (account_id),

    CONSTRAINT chk_provisioning_email
        CHECK (normalized_email = lower(btrim(normalized_email))
               AND char_length(normalized_email) BETWEEN 3 AND 254),
    CONSTRAINT chk_provisioning_role
        CHECK (requested_role IN ('student', 'scholar', 'pod_lead', 'faculty')),
    CONSTRAINT chk_provisioning_status CHECK (status IN (
        'requested', 'auth_identity_created', 'account_created',
        'completed', 'failed', 'needs_reconciliation', 'cancelled'
    )),
    CONSTRAINT chk_provisioning_identity_required
        CHECK (status NOT IN ('auth_identity_created', 'account_created', 'completed')
               OR auth_user_id IS NOT NULL),
    CONSTRAINT chk_provisioning_account_required
        CHECK (status NOT IN ('account_created', 'completed') OR account_id IS NOT NULL),
    CONSTRAINT chk_provisioning_invitation_status
        CHECK (invitation_status IN ('not_sent', 'sent', 'failed')),
    CONSTRAINT chk_provisioning_attempts
        CHECK (attempt_count >= 0 AND max_attempts BETWEEN 1 AND 20
               AND invitation_attempt_count >= 0),
    CONSTRAINT chk_provisioning_error_code
        CHECK (last_error_code IS NULL OR last_error_code ~ '^[A-Z0-9_]{1,64}$'),
    CONSTRAINT chk_provisioning_lease_pair
        CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))
);

-- At most one in-flight provisioning per email (duplicate identity prevention).
CREATE UNIQUE INDEX uq_provisioning_inflight_email
    ON public.account_provisioning_requests (normalized_email)
    WHERE status IN ('requested', 'auth_identity_created', 'account_created', 'needs_reconciliation');

CREATE INDEX idx_provisioning_due
    ON public.account_provisioning_requests (status, next_attempt_at);

CREATE TRIGGER trg_account_provisioning_requests_set_updated_at
    BEFORE UPDATE ON public.account_provisioning_requests
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Provisioning may only be requested for an APPROVED application.
CREATE FUNCTION public.provisioning_requires_approved_application()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF NEW.application_id IS DISTINCT FROM OLD.application_id THEN
            RAISE EXCEPTION 'provisioning application_id is immutable';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.student_applications
        WHERE id = NEW.application_id AND status = 'approved'
    ) THEN
        RAISE EXCEPTION 'provisioning requires an approved application';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER trg_provisioning_requires_approved_application
    BEFORE INSERT OR UPDATE OF application_id ON public.account_provisioning_requests
    FOR EACH ROW EXECUTE FUNCTION public.provisioning_requires_approved_application();

-- ============================================================================
-- 6. [APPROVAL REQUIRED: ACCESS CONTROL]  New objects ONLY
-- ============================================================================
-- Supabase applies default privileges that GRANT ALL on new public tables to
-- anon, authenticated and service_role, and EXECUTE on new functions to
-- PUBLIC. These statements remove that default exposure for the NEW objects
-- created above. No existing table, grant or RLS policy is touched.
--
-- Result: new private tables are reachable only by the FastAPI backend via
-- service_role, which applies the live account / role / status checks.
-- RLS is enabled with ZERO policies (default deny for anon / authenticated).

ALTER TABLE public.user_accounts                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_roles                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rbac_audit_logs               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_provisioning_requests ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
    public.user_accounts,
    public.account_roles,
    public.rbac_audit_logs,
    public.account_provisioning_requests
FROM PUBLIC, anon, authenticated, service_role;

-- No DELETE / TRUNCATE for the backend: lifecycle is status-based (Decision 7).
GRANT SELECT, INSERT, UPDATE ON TABLE
    public.user_accounts,
    public.account_roles,
    public.account_provisioning_requests
TO service_role;

-- Audit: insert + read only.
GRANT SELECT, INSERT ON TABLE public.rbac_audit_logs TO service_role;

REVOKE EXECUTE ON FUNCTION
    public.account_roles_block_account_id_change(),
    public.enforce_exactly_one_account_role(),
    public.rbac_audit_logs_block_mutation(),
    public.block_truncate(),
    public.enforce_application_status_transition(),
    public.provisioning_requires_approved_application()
FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 7. Phase 7B.3 ADDITIONS: application review history + atomic admin mutations
-- ============================================================================
-- Every administrative application mutation runs inside ONE PostgreSQL
-- function call (one transaction): row lock -> authorization re-check ->
-- idempotency check -> state change -> review row -> audit row. Any failure
-- (including the audit insert) rolls back everything. The FastAPI backend
-- calls these via PostgREST RPC with the service_role client; it never
-- emulates a transaction with several independent HTTP requests.
--
-- Error contract (custom SQLSTATEs, short non-PII messages):
--   AC403 FORBIDDEN | AC404 APPLICATION_NOT_FOUND | AC409 <reason> | AC422 <reason>

-- 7.1 Append-only review history (multiple reviewers per application)
CREATE TABLE public.application_reviews (
    id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id      uuid        NOT NULL
                                    REFERENCES public.student_applications(id) ON DELETE RESTRICT,
    reviewer_account_id uuid        NOT NULL
                                    REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    reviewer_role       text        NOT NULL,
    recommendation      text        NOT NULL,
    notes               text        NOT NULL,
    created_at          timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT chk_application_reviews_role
        CHECK (reviewer_role IN ('admin', 'faculty', 'pod_lead')),
    CONSTRAINT chk_application_reviews_recommendation
        CHECK (recommendation IN ('recommend_approve', 'recommend_reject', 'needs_followup')),
    CONSTRAINT chk_application_reviews_notes
        CHECK (char_length(btrim(notes)) BETWEEN 5 AND 2000)
);

CREATE INDEX idx_application_reviews_application
    ON public.application_reviews (application_id, created_at DESC);
CREATE INDEX idx_application_reviews_reviewer
    ON public.application_reviews (reviewer_account_id, created_at DESC);

CREATE TRIGGER trg_application_reviews_no_update_delete
    BEFORE UPDATE OR DELETE ON public.application_reviews
    FOR EACH ROW EXECUTE FUNCTION public.rbac_audit_logs_block_mutation();

CREATE TRIGGER trg_application_reviews_no_truncate
    BEFORE TRUNCATE ON public.application_reviews
    FOR EACH STATEMENT EXECUTE FUNCTION public.rbac_audit_logs_block_mutation();

-- 7.2 Record a review / recommendation (INITIAL RELEASE: admin only; scoped branches dormant)
--   * admin / faculty: a review of a 'submitted' application moves it to 'under_review'.
--   * pod_lead: recommendation only; NEVER changes application status.
--   * non-admin callers must have the application's target_pod_id inside the
--     pod scope computed by the backend (NULL / empty scope => denied).
CREATE FUNCTION public.admin_record_application_review(
    p_actor_account_id uuid,
    p_application_id   uuid,
    p_recommendation   text,
    p_notes            text,
    p_scope_pod_ids    uuid[],
    p_idempotency_key  uuid,
    p_request_id       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_role       text;
    v_status     text;
    v_auth_user  uuid;
    v_app        public.student_applications%ROWTYPE;
    v_existing   public.rbac_audit_logs%ROWTYPE;
    v_new_status text;
    v_review_id  uuid;
    v_now        timestamptz := pg_catalog.now();
    v_result     jsonb;
BEGIN
    IF p_idempotency_key IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'IDEMPOTENCY_KEY_REQUIRED';
    END IF;

    SELECT ua.account_status, ar.role, ua.auth_user_id
      INTO v_status, v_role, v_auth_user
      FROM public.user_accounts ua
      JOIN public.account_roles ar ON ar.account_id = ua.id
     WHERE ua.id = p_actor_account_id
       FOR SHARE OF ua;
    -- INITIAL RELEASE (7B.4): application administration is Admin-only. The
    -- scoped branches below are retained for a future, explicitly approved release.
    IF NOT FOUND OR v_status <> 'active' OR v_role <> 'admin' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC403', MESSAGE = 'FORBIDDEN';
    END IF;

    SELECT * INTO v_app FROM public.student_applications
     WHERE id = p_application_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'AC404', MESSAGE = 'APPLICATION_NOT_FOUND';
    END IF;

    IF v_role <> 'admin' AND (v_app.target_pod_id IS NULL
                             OR p_scope_pod_ids IS NULL
                             OR NOT (v_app.target_pod_id = ANY (p_scope_pod_ids))) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC403', MESSAGE = 'FORBIDDEN';
    END IF;

    -- Idempotent replay (row lock above serialises concurrent retries).
    SELECT * INTO v_existing FROM public.rbac_audit_logs
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.action <> 'application_reviewed'
           OR v_existing.target_id <> p_application_id
           OR v_existing.actor_account_id IS DISTINCT FROM p_actor_account_id THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'IDEMPOTENCY_KEY_REUSED';
        END IF;
        RETURN v_existing.new_value || jsonb_build_object('replayed', true);
    END IF;

    IF v_app.status IN ('approved', 'rejected') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'APPLICATION_FINALIZED';
    END IF;
    IF p_recommendation IS NULL
       OR p_recommendation NOT IN ('recommend_approve', 'recommend_reject', 'needs_followup') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_RECOMMENDATION';
    END IF;
    IF p_notes IS NULL OR char_length(btrim(p_notes)) NOT BETWEEN 5 AND 2000 THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_REVIEW_NOTES';
    END IF;

    v_new_status := v_app.status;
    IF v_role IN ('admin', 'faculty') AND v_app.status = 'submitted' THEN
        v_new_status := 'under_review';
    END IF;

    INSERT INTO public.application_reviews
        (application_id, reviewer_account_id, reviewer_role, recommendation, notes)
    VALUES (p_application_id, p_actor_account_id, v_role, p_recommendation, btrim(p_notes))
    RETURNING id INTO v_review_id;

    UPDATE public.student_applications
       SET status                 = v_new_status,
           review_recommendation  = p_recommendation,
           review_notes           = btrim(p_notes),
           reviewed_by_account_id = p_actor_account_id,
           reviewed_at            = v_now
     WHERE id = p_application_id;

    v_result := jsonb_build_object(
        'application_id', p_application_id,
        'review_id', v_review_id,
        'status', v_new_status,
        'previous_status', v_app.status,
        'review_recommendation', p_recommendation,
        'reviewed_at', v_now,
        'replayed', false
    );

    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id,
         target_account_id, old_value, new_value, request_id, idempotency_key)
    VALUES
        (p_actor_account_id, v_auth_user, 'application_reviewed', 'student_application',
         p_application_id, v_app.account_id,
         jsonb_build_object('status', v_app.status,
                            'review_recommendation', v_app.review_recommendation),
         v_result, p_request_id, p_idempotency_key);

    RETURN v_result;
END;
$$;

-- 7.3 Change application status (INITIAL RELEASE: admin only)
--   * submitted -> under_review, under_review -> shortlisted : admin, faculty (scoped)
--   * under_review|shortlisted -> approved|rejected         : admin only
--   * pod_lead: no status changes (pending Member 1 confirmation)
--   * approval never provisions an account or changes any role.
CREATE FUNCTION public.admin_set_application_status(
    p_actor_account_id uuid,
    p_application_id   uuid,
    p_new_status       text,
    p_expected_status  text,
    p_decision_notes   text,
    p_rejection_reason text,
    p_scope_pod_ids    uuid[],
    p_idempotency_key  uuid,
    p_request_id       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_role        text;
    v_status      text;
    v_auth_user   uuid;
    v_app         public.student_applications%ROWTYPE;
    v_existing    public.rbac_audit_logs%ROWTYPE;
    v_is_decision boolean := p_new_status IN ('approved', 'rejected');
    v_now         timestamptz := pg_catalog.now();
    v_prov        text;
    v_result      jsonb;
BEGIN
    IF p_idempotency_key IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'IDEMPOTENCY_KEY_REQUIRED';
    END IF;
    IF p_new_status IS NULL
       OR p_new_status NOT IN ('under_review', 'shortlisted', 'approved', 'rejected') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_STATUS';
    END IF;

    SELECT ua.account_status, ar.role, ua.auth_user_id
      INTO v_status, v_role, v_auth_user
      FROM public.user_accounts ua
      JOIN public.account_roles ar ON ar.account_id = ua.id
     WHERE ua.id = p_actor_account_id
       FOR SHARE OF ua;
    -- INITIAL RELEASE (7B.4): Admin-only (see admin_record_application_review).
    IF NOT FOUND OR v_status <> 'active' OR v_role <> 'admin' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC403', MESSAGE = 'FORBIDDEN';
    END IF;
    IF v_is_decision AND v_role <> 'admin' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC403', MESSAGE = 'FORBIDDEN';
    END IF;

    SELECT * INTO v_app FROM public.student_applications
     WHERE id = p_application_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'AC404', MESSAGE = 'APPLICATION_NOT_FOUND';
    END IF;

    IF v_role <> 'admin' AND (v_app.target_pod_id IS NULL
                             OR p_scope_pod_ids IS NULL
                             OR NOT (v_app.target_pod_id = ANY (p_scope_pod_ids))) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC403', MESSAGE = 'FORBIDDEN';
    END IF;

    SELECT * INTO v_existing FROM public.rbac_audit_logs
     WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.action NOT IN ('application_status_changed', 'application_decided')
           OR v_existing.target_id <> p_application_id
           OR v_existing.actor_account_id IS DISTINCT FROM p_actor_account_id
           OR (v_existing.new_value ->> 'status') IS DISTINCT FROM p_new_status THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'IDEMPOTENCY_KEY_REUSED';
        END IF;
        RETURN v_existing.new_value || jsonb_build_object('replayed', true);
    END IF;

    IF v_app.status IN ('approved', 'rejected') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'APPLICATION_FINALIZED';
    END IF;
    IF p_expected_status IS NOT NULL AND p_expected_status <> v_app.status THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'STALE_STATUS';
    END IF;
    IF NOT ((v_app.status, p_new_status) IN (
            ('submitted',    'under_review'),
            ('under_review', 'shortlisted'),
            ('under_review', 'approved'),
            ('under_review', 'rejected'),
            ('shortlisted',  'approved'),
            ('shortlisted',  'rejected'))) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'INVALID_TRANSITION';
    END IF;

    IF p_new_status = 'rejected' THEN
        IF p_rejection_reason IS NULL
           OR char_length(btrim(p_rejection_reason)) NOT BETWEEN 5 AND 1000 THEN
            RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'REJECTION_REASON_REQUIRED';
        END IF;
    ELSIF p_rejection_reason IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'REJECTION_REASON_NOT_ALLOWED';
    END IF;
    IF p_decision_notes IS NOT NULL AND (NOT v_is_decision
                                        OR char_length(p_decision_notes) > 2000) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_DECISION_NOTES';
    END IF;

    UPDATE public.student_applications
       SET status                = p_new_status,
           decided_by_account_id = CASE WHEN v_is_decision THEN p_actor_account_id END,
           decided_at            = CASE WHEN v_is_decision THEN v_now END,
           decision_notes        = CASE WHEN v_is_decision THEN btrim(p_decision_notes) END,
           rejection_reason      = CASE WHEN p_new_status = 'rejected'
                                        THEN btrim(p_rejection_reason) END
     WHERE id = p_application_id;

    SELECT status INTO v_prov FROM public.account_provisioning_requests
     WHERE application_id = p_application_id;

    v_result := jsonb_build_object(
        'application_id', p_application_id,
        'status', p_new_status,
        'previous_status', v_app.status,
        'decided_at', CASE WHEN v_is_decision THEN v_now END,
        'account_id', v_app.account_id,
        'provisioning_status', COALESCE(v_prov, 'not_requested'),
        'replayed', false
    );

    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id,
         target_account_id, old_value, new_value, reason, request_id, idempotency_key)
    VALUES
        (p_actor_account_id, v_auth_user,
         CASE WHEN v_is_decision THEN 'application_decided' ELSE 'application_status_changed' END,
         'student_application', p_application_id, v_app.account_id,
         jsonb_build_object('status', v_app.status),
         v_result,
         CASE WHEN p_new_status = 'rejected' THEN btrim(p_rejection_reason) END,
         p_request_id, p_idempotency_key);

    RETURN v_result;
END;
$$;

-- 7.4 [APPROVAL REQUIRED: ACCESS CONTROL]  7B.3 objects ONLY
ALTER TABLE public.application_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.application_reviews FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.application_reviews TO service_role;

-- RPC functions are exposed by PostgREST: only the backend (service_role)
-- may execute them. SECURITY INVOKER => they also run with service_role's
-- own (least-privilege) table rights, never with elevated owner rights.
REVOKE EXECUTE ON FUNCTION
    public.admin_record_application_review(uuid, uuid, text, text, uuid[], uuid, text),
    public.admin_set_application_status(uuid, uuid, text, text, text, text, uuid[], uuid, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    public.admin_record_application_review(uuid, uuid, text, text, uuid[], uuid, text),
    public.admin_set_application_status(uuid, uuid, text, text, text, text, uuid[], uuid, text)
TO service_role;

-- ============================================================================
-- 8. Phase 7B.4 ADDITIONS: provisioning steps, user management, pod assignment
-- ============================================================================
-- INITIAL RELEASE POLICY: every function below requires an ACTIVE account
-- whose canonical role is 'admin' (re-checked under lock inside the function),
-- mirroring the FastAPI dependencies. All errors use the AC4xx contract.

-- 8.1 Shared actor check
CREATE FUNCTION public.aiac_require_active_admin(p_actor_account_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_status text;
    v_role   text;
    v_auth   uuid;
BEGIN
    SELECT ua.account_status, ar.role, ua.auth_user_id
      INTO v_status, v_role, v_auth
      FROM public.user_accounts ua
      JOIN public.account_roles ar ON ar.account_id = ua.id
     WHERE ua.id = p_actor_account_id
       FOR SHARE OF ua;
    IF NOT FOUND OR v_status <> 'active' OR v_role <> 'admin' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC403', MESSAGE = 'FORBIDDEN';
    END IF;
    RETURN v_auth;
END;
$$;

-- 8.2 Private account -> pod association (basic pod assignment)
-- Smallest privacy-preserving link: institutional account -> existing pod.
-- It does NOT create or modify public.people / public.person_pods, so no
-- applicant data is ever published to the public directory. One pod per
-- member in the initial release (account_id is the primary key).
CREATE TABLE public.account_pod_assignments (
    account_id             uuid        PRIMARY KEY
                                       REFERENCES public.user_accounts(id) ON DELETE CASCADE,
    -- CASCADE: never blocks Member 1's pod management; history stays in audit.
    pod_id                 uuid        NOT NULL
                                       REFERENCES public.pods(id) ON DELETE CASCADE,
    assigned_by_account_id uuid        NOT NULL
                                       REFERENCES public.user_accounts(id) ON DELETE RESTRICT,
    assigned_at            timestamptz NOT NULL DEFAULT now(),
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_account_pod_assignments_pod ON public.account_pod_assignments (pod_id);

CREATE TRIGGER trg_account_pod_assignments_set_updated_at
    BEFORE UPDATE ON public.account_pod_assignments
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 8.3 Provisioning state helper (no secrets, no tokens)
CREATE FUNCTION public.aiac_provisioning_state(p_req public.account_provisioning_requests)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
    SELECT jsonb_build_object(
        'request_id', p_req.id,
        'application_id', p_req.application_id,
        'status', p_req.status,
        'normalized_email', p_req.normalized_email,
        'requested_role', p_req.requested_role,
        'auth_user_id', p_req.auth_user_id,
        'account_id', p_req.account_id,
        'invitation_status', p_req.invitation_status,
        'attempt_count', p_req.attempt_count,
        'last_error_code', p_req.last_error_code,
        'lease_token', p_req.lease_token
    );
$$;

-- 8.4 Begin / resume provisioning for an APPROVED application and take a lease.
CREATE FUNCTION public.admin_begin_provisioning(
    p_actor_account_id uuid,
    p_application_id   uuid,
    p_role             text,
    p_lease_seconds    integer DEFAULT 120
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_auth  uuid;
    v_app   public.student_applications%ROWTYPE;
    v_req   public.account_provisioning_requests%ROWTYPE;
    v_lease integer := LEAST(GREATEST(COALESCE(p_lease_seconds, 120), 30), 600);
BEGIN
    v_auth := public.aiac_require_active_admin(p_actor_account_id);

    IF p_role IS NULL OR p_role NOT IN ('student', 'scholar', 'pod_lead', 'faculty') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_PROVISIONING_ROLE';
    END IF;

    SELECT * INTO v_app FROM public.student_applications
     WHERE id = p_application_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'AC404', MESSAGE = 'APPLICATION_NOT_FOUND';
    END IF;
    IF v_app.status <> 'approved' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'APPLICATION_NOT_APPROVED';
    END IF;

    SELECT * INTO v_req FROM public.account_provisioning_requests
     WHERE application_id = p_application_id FOR UPDATE;

    IF NOT FOUND THEN
        IF v_app.account_id IS NOT NULL
           OR EXISTS (SELECT 1 FROM public.user_accounts
                       WHERE email = v_app.college_email
                          OR usn_or_employee_id = v_app.usn) THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'ACCOUNT_ALREADY_EXISTS';
        END IF;
        BEGIN
            INSERT INTO public.account_provisioning_requests
                (application_id, requested_by_account_id, normalized_email, requested_role)
            VALUES (p_application_id, p_actor_account_id, v_app.college_email, p_role)
            RETURNING * INTO v_req;
        EXCEPTION WHEN unique_violation THEN
            -- Another in-flight provisioning already targets this email.
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'PROVISIONING_IN_PROGRESS';
        END;
        INSERT INTO public.rbac_audit_logs
            (actor_account_id, actor_auth_user_id, action, target_type, target_id, new_value)
        VALUES (p_actor_account_id, v_auth, 'provisioning_requested', 'provisioning_request',
                v_req.id, jsonb_build_object('application_id', p_application_id,
                                             'requested_role', p_role));
    ELSIF v_req.requested_role <> p_role THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'PROVISIONING_ROLE_MISMATCH';
    END IF;

    IF v_req.status IN ('failed', 'needs_reconciliation', 'cancelled') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'PROVISIONING_REQUIRES_REVIEW';
    END IF;
    IF v_req.lease_token IS NOT NULL AND v_req.lease_expires_at > pg_catalog.now() THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'PROVISIONING_IN_PROGRESS';
    END IF;
    IF v_req.status <> 'completed' AND v_req.attempt_count >= v_req.max_attempts THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'PROVISIONING_ATTEMPTS_EXHAUSTED';
    END IF;

    UPDATE public.account_provisioning_requests
       SET lease_token      = gen_random_uuid(),
           lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => v_lease),
           attempt_count    = attempt_count + CASE WHEN status = 'completed' THEN 0 ELSE 1 END
     WHERE id = v_req.id
    RETURNING * INTO v_req;

    RETURN public.aiac_provisioning_state(v_req);
END;
$$;

-- Lease-fenced lock of a provisioning request (internal helper).
CREATE FUNCTION public.aiac_lock_provisioning(p_request_id uuid, p_lease_token uuid)
RETURNS public.account_provisioning_requests
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_req public.account_provisioning_requests%ROWTYPE;
BEGIN
    SELECT * INTO v_req FROM public.account_provisioning_requests
     WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'AC404', MESSAGE = 'PROVISIONING_NOT_FOUND';
    END IF;
    IF p_lease_token IS NULL OR v_req.lease_token IS DISTINCT FROM p_lease_token
       OR v_req.lease_expires_at < pg_catalog.now() THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'PROVISIONING_LEASE_LOST';
    END IF;
    RETURN v_req;
END;
$$;

-- 8.5 Record the Supabase Auth identity created (or verified) for a request.
CREATE FUNCTION public.admin_record_provisioning_identity(
    p_actor_account_id uuid,
    p_request_id       uuid,
    p_lease_token      uuid,
    p_auth_user_id     uuid,
    p_reconciled       boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_auth uuid;
    v_req  public.account_provisioning_requests%ROWTYPE;
BEGIN
    v_auth := public.aiac_require_active_admin(p_actor_account_id);
    v_req := public.aiac_lock_provisioning(p_request_id, p_lease_token);

    IF v_req.status = 'auth_identity_created' AND v_req.auth_user_id = p_auth_user_id THEN
        RETURN public.aiac_provisioning_state(v_req);
    END IF;
    IF v_req.status <> 'requested' OR p_auth_user_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'INVALID_PROVISIONING_STATE';
    END IF;
    IF EXISTS (SELECT 1 FROM public.user_accounts WHERE auth_user_id = p_auth_user_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'AUTH_IDENTITY_IN_USE';
    END IF;

    BEGIN
        UPDATE public.account_provisioning_requests
           SET status = 'auth_identity_created',
               auth_user_id = p_auth_user_id,
               auth_identity_created_by_us = true,
               last_error_code = NULL
         WHERE id = v_req.id
        RETURNING * INTO v_req;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'AUTH_IDENTITY_IN_USE';
    END;

    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id, new_value)
    VALUES (p_actor_account_id, v_auth,
            CASE WHEN p_reconciled THEN 'provisioning_reconciled'
                 ELSE 'provisioning_auth_identity_created' END,
            'provisioning_request', v_req.id,
            jsonb_build_object('auth_user_id', p_auth_user_id));

    RETURN public.aiac_provisioning_state(v_req);
END;
$$;

-- 8.6 Create the institutional account (pending) + role + application link, atomically.
CREATE FUNCTION public.admin_complete_provisioning(
    p_actor_account_id uuid,
    p_request_id       uuid,
    p_lease_token      uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_auth    uuid;
    v_req     public.account_provisioning_requests%ROWTYPE;
    v_app     public.student_applications%ROWTYPE;
    v_account uuid;
BEGIN
    v_auth := public.aiac_require_active_admin(p_actor_account_id);
    v_req := public.aiac_lock_provisioning(p_request_id, p_lease_token);

    IF v_req.status = 'completed' THEN
        RETURN public.aiac_provisioning_state(v_req);
    END IF;
    IF v_req.status <> 'auth_identity_created' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'INVALID_PROVISIONING_STATE';
    END IF;

    SELECT * INTO v_app FROM public.student_applications
     WHERE id = v_req.application_id FOR UPDATE;
    IF v_app.status <> 'approved' OR v_app.account_id IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'APPLICATION_NOT_PROVISIONABLE';
    END IF;

    BEGIN
        INSERT INTO public.user_accounts
            (auth_user_id, full_name, email, usn_or_employee_id, account_category, account_status)
        VALUES
            (v_req.auth_user_id, v_app.full_name, v_app.college_email, v_app.usn,
             v_app.application_category, 'pending')
        RETURNING id INTO v_account;

        INSERT INTO public.account_roles (account_id, role, assigned_by_account_id, reason)
        VALUES (v_account, v_req.requested_role, p_actor_account_id, 'Initial role at provisioning');
    EXCEPTION
        WHEN unique_violation THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'ACCOUNT_ALREADY_EXISTS';
        WHEN foreign_key_violation THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'AUTH_IDENTITY_MISSING';
    END;

    UPDATE public.student_applications SET account_id = v_account WHERE id = v_app.id;

    UPDATE public.account_provisioning_requests
       SET status = 'completed', account_id = v_account, last_error_code = NULL
     WHERE id = v_req.id
    RETURNING * INTO v_req;

    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id,
         target_account_id, new_value)
    VALUES (p_actor_account_id, v_auth, 'account_created', 'user_account', v_account, v_account,
            jsonb_build_object('role', v_req.requested_role, 'account_status', 'pending',
                               'application_id', v_app.id, 'provisioning_request_id', v_req.id));

    RETURN public.aiac_provisioning_state(v_req);
END;
$$;

-- 8.7 Record step outcomes (invitation result, retryable error, reconciliation,
--     compensation) and optionally release the lease. Error codes only.
CREATE FUNCTION public.admin_record_provisioning_outcome(
    p_actor_account_id uuid,
    p_request_id       uuid,
    p_lease_token      uuid,
    p_outcome          text,
    p_error_code       text DEFAULT NULL,
    p_release          boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_auth   uuid;
    v_req    public.account_provisioning_requests%ROWTYPE;
    v_action text;
BEGIN
    v_auth := public.aiac_require_active_admin(p_actor_account_id);
    v_req := public.aiac_lock_provisioning(p_request_id, p_lease_token);

    IF p_error_code IS NOT NULL AND p_error_code !~ '^[A-Z0-9_]{1,64}$' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_ERROR_CODE';
    END IF;

    IF p_outcome IN ('invitation_sent', 'invitation_failed') THEN
        IF v_req.status <> 'completed' THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'INVALID_PROVISIONING_STATE';
        END IF;
        UPDATE public.account_provisioning_requests
           SET invitation_status = CASE WHEN p_outcome = 'invitation_sent' THEN 'sent' ELSE 'failed' END,
               invitation_sent_at = CASE WHEN p_outcome = 'invitation_sent'
                                         THEN pg_catalog.now() ELSE invitation_sent_at END,
               invitation_attempt_count = invitation_attempt_count + 1,
               last_error_code = p_error_code
         WHERE id = v_req.id RETURNING * INTO v_req;
        v_action := p_outcome;
    ELSIF p_outcome = 'retryable_error' THEN
        UPDATE public.account_provisioning_requests
           SET last_error_code = COALESCE(p_error_code, 'RETRYABLE_ERROR'),
               next_attempt_at = pg_catalog.now() + interval '1 minute'
         WHERE id = v_req.id RETURNING * INTO v_req;
        v_action := 'provisioning_failed';
    ELSIF p_outcome = 'needs_reconciliation' THEN
        IF v_req.status = 'completed' THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'INVALID_PROVISIONING_STATE';
        END IF;
        UPDATE public.account_provisioning_requests
           SET status = 'needs_reconciliation',
               last_error_code = COALESCE(p_error_code, 'NEEDS_RECONCILIATION')
         WHERE id = v_req.id RETURNING * INTO v_req;
        v_action := 'provisioning_failed';
    ELSIF p_outcome = 'compensated' THEN
        IF v_req.status <> 'auth_identity_created' OR NOT v_req.auth_identity_created_by_us
           OR EXISTS (SELECT 1 FROM public.user_accounts WHERE auth_user_id = v_req.auth_user_id) THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'COMPENSATION_NOT_ALLOWED';
        END IF;
        UPDATE public.account_provisioning_requests
           SET status = 'failed', last_error_code = COALESCE(p_error_code, 'COMPENSATED')
         WHERE id = v_req.id RETURNING * INTO v_req;
        v_action := 'provisioning_compensated';
    ELSIF p_outcome = 'release' THEN
        v_action := NULL;
    ELSE
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_OUTCOME';
    END IF;

    IF p_release THEN
        UPDATE public.account_provisioning_requests
           SET lease_token = NULL, lease_expires_at = NULL
         WHERE id = v_req.id RETURNING * INTO v_req;
    END IF;

    IF v_action IS NOT NULL THEN
        INSERT INTO public.rbac_audit_logs
            (actor_account_id, actor_auth_user_id, action, target_type, target_id,
             target_account_id, new_value)
        VALUES (p_actor_account_id, v_auth, v_action, 'provisioning_request', v_req.id,
                v_req.account_id,
                jsonb_build_object('status', v_req.status,
                                   'invitation_status', v_req.invitation_status,
                                   'error_code', p_error_code));
    END IF;

    RETURN public.aiac_provisioning_state(v_req);
END;
$$;

-- 8.8 Assign / change an institutional role (never 'admin' via this path).
CREATE FUNCTION public.admin_set_account_role(
    p_actor_account_id uuid,
    p_account_id       uuid,
    p_role             text,
    p_reason           text,
    p_idempotency_key  uuid,
    p_request_id       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_auth     uuid;
    v_account  public.user_accounts%ROWTYPE;
    v_old_role text;
    v_existing public.rbac_audit_logs%ROWTYPE;
    v_result   jsonb;
BEGIN
    v_auth := public.aiac_require_active_admin(p_actor_account_id);
    IF p_idempotency_key IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'IDEMPOTENCY_KEY_REQUIRED';
    END IF;
    IF p_role = 'admin' THEN
        RAISE EXCEPTION USING ERRCODE = 'AC403', MESSAGE = 'ADMIN_ASSIGNMENT_NOT_PERMITTED';
    END IF;
    IF p_role IS NULL OR p_role NOT IN ('faculty', 'pod_lead', 'scholar', 'student') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_ROLE';
    END IF;
    IF p_reason IS NOT NULL AND char_length(p_reason) > 300 THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_REASON';
    END IF;

    -- Serialise every change that can affect the set of active admins.
    PERFORM pg_catalog.pg_advisory_xact_lock(7243001);

    SELECT * INTO v_account FROM public.user_accounts WHERE id = p_account_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'AC404', MESSAGE = 'ACCOUNT_NOT_FOUND';
    END IF;
    SELECT role INTO v_old_role FROM public.account_roles WHERE account_id = p_account_id FOR UPDATE;

    SELECT * INTO v_existing FROM public.rbac_audit_logs WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.action <> 'role_changed' OR v_existing.target_id <> p_account_id
           OR v_existing.actor_account_id IS DISTINCT FROM p_actor_account_id
           OR (v_existing.new_value ->> 'role') IS DISTINCT FROM p_role THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'IDEMPOTENCY_KEY_REUSED';
        END IF;
        RETURN v_existing.new_value || jsonb_build_object('replayed', true);
    END IF;

    IF p_account_id = p_actor_account_id THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'SELF_MODIFICATION_NOT_ALLOWED';
    END IF;
    IF v_old_role = p_role THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'ROLE_UNCHANGED';
    END IF;
    IF v_old_role = 'admin' AND v_account.account_status = 'active' AND NOT EXISTS (
        SELECT 1 FROM public.user_accounts ua JOIN public.account_roles ar ON ar.account_id = ua.id
         WHERE ar.role = 'admin' AND ua.account_status = 'active' AND ua.id <> p_account_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'LAST_ACTIVE_ADMIN';
    END IF;

    UPDATE public.account_roles
       SET role = p_role, assigned_by_account_id = p_actor_account_id,
           assigned_at = pg_catalog.now(), reason = p_reason
     WHERE account_id = p_account_id;
    UPDATE public.user_accounts SET state_version = state_version + 1 WHERE id = p_account_id;

    v_result := jsonb_build_object('user_id', p_account_id, 'role', p_role,
                                   'previous_role', v_old_role, 'replayed', false);
    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id, target_account_id,
         old_value, new_value, reason, request_id, idempotency_key)
    VALUES (p_actor_account_id, v_auth, 'role_changed', 'user_account', p_account_id, p_account_id,
            jsonb_build_object('role', v_old_role), v_result, p_reason, p_request_id, p_idempotency_key);
    RETURN v_result;
END;
$$;

-- 8.9 Account status lifecycle (activate / suspend / deactivate / reactivate).
CREATE FUNCTION public.admin_set_account_status(
    p_actor_account_id uuid,
    p_account_id       uuid,
    p_status           text,
    p_reason           text,
    p_idempotency_key  uuid,
    p_request_id       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_auth     uuid;
    v_account  public.user_accounts%ROWTYPE;
    v_role     text;
    v_existing public.rbac_audit_logs%ROWTYPE;
    v_result   jsonb;
BEGIN
    v_auth := public.aiac_require_active_admin(p_actor_account_id);
    IF p_idempotency_key IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'IDEMPOTENCY_KEY_REQUIRED';
    END IF;
    IF p_status IS NULL OR p_status NOT IN ('active', 'suspended', 'inactive') THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_ACCOUNT_STATUS';
    END IF;
    IF p_status IN ('suspended', 'inactive')
       AND (p_reason IS NULL OR char_length(btrim(p_reason)) NOT BETWEEN 5 AND 300) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'REASON_REQUIRED';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(7243001);

    SELECT * INTO v_account FROM public.user_accounts WHERE id = p_account_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'AC404', MESSAGE = 'ACCOUNT_NOT_FOUND';
    END IF;
    SELECT role INTO v_role FROM public.account_roles WHERE account_id = p_account_id;

    SELECT * INTO v_existing FROM public.rbac_audit_logs WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.action <> 'account_status_changed' OR v_existing.target_id <> p_account_id
           OR v_existing.actor_account_id IS DISTINCT FROM p_actor_account_id
           OR (v_existing.new_value ->> 'account_status') IS DISTINCT FROM p_status THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'IDEMPOTENCY_KEY_REUSED';
        END IF;
        RETURN v_existing.new_value || jsonb_build_object('replayed', true);
    END IF;

    IF p_account_id = p_actor_account_id THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'SELF_MODIFICATION_NOT_ALLOWED';
    END IF;
    IF NOT ((v_account.account_status, p_status) IN (
            ('pending', 'active'), ('pending', 'inactive'),
            ('active', 'suspended'), ('active', 'inactive'),
            ('suspended', 'active'), ('suspended', 'inactive'),
            ('inactive', 'active'))) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'INVALID_STATUS_TRANSITION';
    END IF;
    IF v_role = 'admin' AND v_account.account_status = 'active' AND p_status <> 'active'
       AND NOT EXISTS (
        SELECT 1 FROM public.user_accounts ua JOIN public.account_roles ar ON ar.account_id = ua.id
         WHERE ar.role = 'admin' AND ua.account_status = 'active' AND ua.id <> p_account_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'LAST_ACTIVE_ADMIN';
    END IF;

    UPDATE public.user_accounts
       SET account_status = p_status,
           state_version = state_version + 1,
           activated_by_account_id = CASE WHEN v_account.account_status = 'pending' AND p_status = 'active'
                                          THEN p_actor_account_id ELSE activated_by_account_id END,
           activated_at = CASE WHEN v_account.account_status = 'pending' AND p_status = 'active'
                               THEN pg_catalog.now() ELSE activated_at END
     WHERE id = p_account_id;

    v_result := jsonb_build_object('user_id', p_account_id, 'account_status', p_status,
                                   'previous_status', v_account.account_status, 'replayed', false);
    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id, target_account_id,
         old_value, new_value, reason, request_id, idempotency_key)
    VALUES (p_actor_account_id, v_auth, 'account_status_changed', 'user_account', p_account_id,
            p_account_id, jsonb_build_object('account_status', v_account.account_status), v_result,
            NULLIF(btrim(p_reason), ''), p_request_id, p_idempotency_key);
    RETURN v_result;
END;
$$;

-- 8.10 Assign, change (p_pod_id = new pod) or remove (p_pod_id = NULL) a member's pod.
CREATE FUNCTION public.admin_set_account_pod(
    p_actor_account_id uuid,
    p_account_id       uuid,
    p_pod_id           uuid,
    p_idempotency_key  uuid,
    p_request_id       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    v_auth     uuid;
    v_old_pod  uuid;
    v_existing public.rbac_audit_logs%ROWTYPE;
    v_result   jsonb;
BEGIN
    v_auth := public.aiac_require_active_admin(p_actor_account_id);
    IF p_idempotency_key IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'IDEMPOTENCY_KEY_REQUIRED';
    END IF;

    PERFORM 1 FROM public.user_accounts WHERE id = p_account_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'AC404', MESSAGE = 'ACCOUNT_NOT_FOUND';
    END IF;
    IF p_pod_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.pods WHERE id = p_pod_id) THEN
        RAISE EXCEPTION USING ERRCODE = 'AC422', MESSAGE = 'INVALID_POD';
    END IF;

    SELECT * INTO v_existing FROM public.rbac_audit_logs WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        IF v_existing.action NOT IN ('pod_assigned', 'pod_unassigned')
           OR v_existing.target_id <> p_account_id
           OR v_existing.actor_account_id IS DISTINCT FROM p_actor_account_id
           OR (v_existing.new_value ->> 'pod_id') IS DISTINCT FROM p_pod_id::text THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'IDEMPOTENCY_KEY_REUSED';
        END IF;
        RETURN v_existing.new_value || jsonb_build_object('replayed', true);
    END IF;

    SELECT pod_id INTO v_old_pod FROM public.account_pod_assignments
     WHERE account_id = p_account_id FOR UPDATE;

    IF p_pod_id IS NULL THEN
        IF v_old_pod IS NULL THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'NO_POD_ASSIGNMENT';
        END IF;
        DELETE FROM public.account_pod_assignments WHERE account_id = p_account_id;
    ELSE
        IF v_old_pod = p_pod_id THEN
            RAISE EXCEPTION USING ERRCODE = 'AC409', MESSAGE = 'POD_ALREADY_ASSIGNED';
        END IF;
        INSERT INTO public.account_pod_assignments (account_id, pod_id, assigned_by_account_id)
        VALUES (p_account_id, p_pod_id, p_actor_account_id)
        ON CONFLICT (account_id) DO UPDATE
           SET pod_id = EXCLUDED.pod_id,
               assigned_by_account_id = EXCLUDED.assigned_by_account_id,
               assigned_at = pg_catalog.now();
    END IF;

    v_result := jsonb_build_object('user_id', p_account_id, 'pod_id', p_pod_id,
                                   'previous_pod_id', v_old_pod, 'replayed', false);
    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id, target_account_id,
         old_value, new_value, request_id, idempotency_key)
    VALUES (p_actor_account_id, v_auth,
            CASE WHEN p_pod_id IS NULL THEN 'pod_unassigned' ELSE 'pod_assigned' END,
            'pod_assignment', p_account_id, p_account_id,
            jsonb_build_object('pod_id', v_old_pod), v_result, p_request_id, p_idempotency_key);
    RETURN v_result;
END;
$$;

-- 8.11 [APPROVAL REQUIRED: ACCESS CONTROL]  7B.4 objects ONLY
ALTER TABLE public.account_pod_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_pod_assignments FROM PUBLIC, anon, authenticated, service_role;
-- DELETE is needed only to remove a pod assignment (never an account).
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.account_pod_assignments TO service_role;

REVOKE EXECUTE ON FUNCTION
    public.aiac_require_active_admin(uuid),
    public.aiac_provisioning_state(public.account_provisioning_requests),
    public.aiac_lock_provisioning(uuid, uuid),
    public.admin_begin_provisioning(uuid, uuid, text, integer),
    public.admin_record_provisioning_identity(uuid, uuid, uuid, uuid, boolean),
    public.admin_complete_provisioning(uuid, uuid, uuid),
    public.admin_record_provisioning_outcome(uuid, uuid, uuid, text, text, boolean),
    public.admin_set_account_role(uuid, uuid, text, text, uuid, text),
    public.admin_set_account_status(uuid, uuid, text, text, uuid, text),
    public.admin_set_account_pod(uuid, uuid, uuid, uuid, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
    public.aiac_require_active_admin(uuid),
    public.aiac_provisioning_state(public.account_provisioning_requests),
    public.aiac_lock_provisioning(uuid, uuid),
    public.admin_begin_provisioning(uuid, uuid, text, integer),
    public.admin_record_provisioning_identity(uuid, uuid, uuid, uuid, boolean),
    public.admin_complete_provisioning(uuid, uuid, uuid),
    public.admin_record_provisioning_outcome(uuid, uuid, uuid, text, text, boolean),
    public.admin_set_account_role(uuid, uuid, text, text, uuid, text),
    public.admin_set_account_status(uuid, uuid, text, text, uuid, text),
    public.admin_set_account_pod(uuid, uuid, uuid, uuid, text)
TO service_role;

COMMIT;

-- ============================================================================
-- ROLLBACK CONSIDERATIONS (manual, review before use; NOT part of the up-path)
-- ============================================================================
-- Safe only BEFORE real accounts / decisions exist. After go-live, rolling back
-- destroys security audit history and decision records: prefer a forward fix.
--
-- BEGIN;
--   -- 7B.4 objects:
--   DROP FUNCTION IF EXISTS public.admin_set_account_pod(uuid, uuid, uuid, uuid, text);
--   DROP FUNCTION IF EXISTS public.admin_set_account_status(uuid, uuid, text, text, uuid, text);
--   DROP FUNCTION IF EXISTS public.admin_set_account_role(uuid, uuid, text, text, uuid, text);
--   DROP FUNCTION IF EXISTS public.admin_record_provisioning_outcome(uuid, uuid, uuid, text, text, boolean);
--   DROP FUNCTION IF EXISTS public.admin_complete_provisioning(uuid, uuid, uuid);
--   DROP FUNCTION IF EXISTS public.admin_record_provisioning_identity(uuid, uuid, uuid, uuid, boolean);
--   DROP FUNCTION IF EXISTS public.admin_begin_provisioning(uuid, uuid, text, integer);
--   DROP FUNCTION IF EXISTS public.aiac_lock_provisioning(uuid, uuid);
--   DROP FUNCTION IF EXISTS public.aiac_provisioning_state(public.account_provisioning_requests);
--   DROP FUNCTION IF EXISTS public.aiac_require_active_admin(uuid);
--   DROP TABLE IF EXISTS public.account_pod_assignments;
--   DROP FUNCTION IF EXISTS public.admin_set_application_status(uuid, uuid, text, text, text, text, uuid[], uuid, text);
--   DROP FUNCTION IF EXISTS public.admin_record_application_review(uuid, uuid, text, text, uuid[], uuid, text);
--   DROP TABLE IF EXISTS public.application_reviews;
--   DROP TRIGGER IF EXISTS trg_student_applications_status_transition ON public.student_applications;
--   DROP FUNCTION IF EXISTS public.enforce_application_status_transition();
--   DROP TABLE IF EXISTS public.account_provisioning_requests;
--   DROP FUNCTION IF EXISTS public.provisioning_requires_approved_application();
--   ALTER TABLE public.student_applications
--       DROP COLUMN IF EXISTS account_id, DROP COLUMN IF EXISTS rejection_reason,
--       DROP COLUMN IF EXISTS decision_notes, DROP COLUMN IF EXISTS decided_at,
--       DROP COLUMN IF EXISTS decided_by_account_id, DROP COLUMN IF EXISTS reviewed_at,
--       DROP COLUMN IF EXISTS reviewed_by_account_id, DROP COLUMN IF EXISTS review_notes,
--       DROP COLUMN IF EXISTS review_recommendation, DROP COLUMN IF EXISTS status_updated_at,
--       DROP COLUMN IF EXISTS target_pod_id, DROP COLUMN IF EXISTS application_category,
--       DROP COLUMN IF EXISTS status;
--   -- rbac_audit_logs blocks TRUNCATE/DELETE by design; DROP TABLE is still possible
--   -- for the table owner and must be an explicit, approved decision.
--   DROP TABLE IF EXISTS public.rbac_audit_logs;
--   DROP TABLE IF EXISTS public.account_roles;
--   DROP TABLE IF EXISTS public.user_accounts;
--   DROP FUNCTION IF EXISTS public.rbac_audit_logs_block_mutation();
--   DROP FUNCTION IF EXISTS public.block_truncate();
--   DROP FUNCTION IF EXISTS public.enforce_exactly_one_account_role();
--   DROP FUNCTION IF EXISTS public.account_roles_block_account_id_change();
-- COMMIT;
