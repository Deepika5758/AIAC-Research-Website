-- ============================================================================
-- 003 (PROPOSED - REVIEW BEFORE APPLYING; NOT EXECUTED AUTOMATICALLY)
-- Copy the applicant's Program / branch into user_accounts.department at
-- provisioning time.
-- ============================================================================
--
-- ROOT CAUSE
--   public.admin_complete_provisioning (migration 002, section 8.6) inserts the
--   new user_accounts row WITHOUT a department, so every provisioned member has
--   department = NULL and the Member Dashboard shows "Not recorded".
--   The application form does not collect a field literally named
--   "department"; it collects "Program / branch" (student_applications.program,
--   NOT NULL, max 120 chars, e.g. "B.E. Computer Science"). That is the only
--   applicant-supplied value that maps to department. No values are invented.
--
-- WHAT THIS CHANGES
--   Part A  CREATE OR REPLACE of admin_complete_provisioning: identical to 002
--           except the INSERT also sets department from v_app.program.
--           Signature, SECURITY INVOKER, search_path, error codes, locking and
--           audit behaviour are unchanged. CREATE OR REPLACE keeps the existing
--           EXECUTE grants (service_role only), so no GRANT/REVOKE is needed.
--   Part B  OPTIONAL one-off backfill (commented out) for accounts that were
--           already provisioned and still have department IS NULL.
--
-- NOT CHANGED: tables, columns, constraints, RLS policies, grants, Auth users.
--
-- BEFORE APPLYING
--   1. Confirm the live function still matches 002 (Supabase SQL editor):
--        SELECT pg_get_functiondef('public.admin_complete_provisioning(uuid,uuid,uuid)'::regprocedure);
--      If it differs from 002, merge this one-line change into the live
--      definition instead of applying this file as-is.
--   2. Decide whether "Program / branch" is an acceptable department value.
--   3. Members can already set their own department from the Member Dashboard
--      (PATCH /api/v1/auth/me); that works WITHOUT this migration.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Part A. Provisioning copies Program / branch -> department
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_complete_provisioning(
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
            (auth_user_id, full_name, email, usn_or_employee_id, department,
             account_category, account_status)
        VALUES
            (v_req.auth_user_id, v_app.full_name, v_app.college_email, v_app.usn,
             -- 003: copy the applicant's own "Program / branch" answer
             -- (student_applications.program, NOT NULL, <= 120 chars).
             NULLIF(left(btrim(v_app.program), 120), ''),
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

-- ---------------------------------------------------------------------------
-- Part B. OPTIONAL backfill for already-provisioned accounts (review first).
--   Only fills NULL departments, only from the account's own linked
--   application, never overwrites a value a member has set themselves.
--   Preview first:
--     SELECT ua.id, ua.email, sa.program
--       FROM public.user_accounts ua
--       JOIN public.student_applications sa ON sa.account_id = ua.id
--      WHERE ua.department IS NULL;
-- ---------------------------------------------------------------------------
-- UPDATE public.user_accounts ua
--    SET department = NULLIF(left(btrim(sa.program), 120), '')
--   FROM public.student_applications sa
--  WHERE sa.account_id = ua.id
--    AND ua.department IS NULL;

COMMIT;

-- ROLLBACK (restores the 002 behaviour): re-run the 002 definition of
-- public.admin_complete_provisioning with CREATE OR REPLACE. Backfilled
-- department values are ordinary data and can be cleared by members/admins.
