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
       OR to_regclass('public.account_provisioning_requests') IS NOT NULL THEN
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
    metadata           jsonb       NOT NULL DEFAULT '{}'::jsonb,

    CONSTRAINT chk_rbac_audit_action CHECK (action IN (
        'account_created', 'account_status_changed', 'role_assigned', 'role_changed',
        'application_status_changed', 'application_reviewed', 'application_decided',
        'provisioning_requested', 'provisioning_auth_identity_created',
        'provisioning_account_created', 'provisioning_completed', 'provisioning_failed',
        'provisioning_reconciled', 'provisioning_compensated',
        'invitation_sent', 'invitation_failed',
        'access_denied_inactive_account'
    )),
    CONSTRAINT chk_rbac_audit_target_type CHECK (target_type IN (
        'user_account', 'account_role', 'student_application', 'provisioning_request'
    )),
    CONSTRAINT chk_rbac_audit_actor_pair
        CHECK (actor_account_id IS NOT NULL OR actor_auth_user_id IS NULL),
    CONSTRAINT chk_rbac_audit_reason
        CHECK (reason IS NULL OR char_length(reason) <= 1000),
    CONSTRAINT chk_rbac_audit_request_id
        CHECK (request_id IS NULL OR char_length(request_id) <= 128),
    CONSTRAINT chk_rbac_audit_metadata_size
        CHECK (pg_column_size(metadata) <= 8192)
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
    RAISE EXCEPTION 'rbac_audit_logs is append-only (% blocked)', TG_OP;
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
    -- Provisioning from an application can never create an admin/faculty/pod_lead.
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
        CHECK (requested_role IN ('student', 'scholar')),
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

COMMIT;

-- ============================================================================
-- ROLLBACK CONSIDERATIONS (manual, review before use; NOT part of the up-path)
-- ============================================================================
-- Safe only BEFORE real accounts / decisions exist. After go-live, rolling back
-- destroys security audit history and decision records: prefer a forward fix.
--
-- BEGIN;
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
