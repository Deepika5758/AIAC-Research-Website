-- ============================================================================
-- 03_bootstrap_first_admin.sql  --  ONE-TIME, MANUAL, AUDITED  (REVIEW FIRST)
-- ============================================================================
-- Run ONLY after migration 002 has been approved and applied, and ONLY by the
-- authorized database owner in the Supabase SQL Editor.
--
-- PRECONDITIONS (all enforced below; any failure rolls back everything):
--   * The admin's Supabase Auth identity was created MANUALLY in
--     Dashboard -> Authentication -> Users by an authorized person, and its
--     email is CONFIRMED. This script never creates or modifies auth.users and
--     never handles passwords.
--   * No admin role exists yet (this is a first-admin bootstrap only; every
--     later role change goes through the audited Admin API).
--   * No institutional account exists yet for that identity or email.
--
-- REPLACE the four placeholders in the DECLARE section, nothing else.
-- ============================================================================

BEGIN;

DO $bootstrap$
DECLARE
    -- ---- PLACEHOLDERS: replace the text between the quotes -----------------
    p_email        constant text := 'harshithaasha62@gmail.com';           -- must match auth.users.email
    p_full_name    constant text := 'Harshitha M';
    p_employee_id  constant text := '';  -- '' if none
    p_department   constant text := 'Department of CSE';
    -- -------------------------------------------------------------------------
    v_email   text := lower(btrim(p_email));
    v_emp     text := NULLIF(upper(btrim(p_employee_id)), '');
    v_auth    uuid;
    v_user    jsonb;
    v_matches integer;
    v_account uuid := gen_random_uuid();
BEGIN
    IF v_email LIKE '<%' OR p_full_name LIKE '<%' OR p_employee_id LIKE '<%' THEN
        RAISE EXCEPTION 'bootstrap refused: placeholders were not replaced';
    END IF;

    -- Serialise with every admin-set change (same advisory key as migration 002 §8)
    -- and block concurrent bootstraps.
    PERFORM pg_catalog.pg_advisory_xact_lock(7243001);
    LOCK TABLE public.account_roles IN SHARE ROW EXCLUSIVE MODE;

    IF EXISTS (SELECT 1 FROM public.account_roles WHERE role = 'admin') THEN
        RAISE EXCEPTION 'bootstrap refused: an admin account already exists';
    END IF;

    -- Exactly one live, confirmed, non-anonymous, non-banned Auth identity.
    SELECT count(*) INTO v_matches
      FROM auth.users u
     WHERE lower(u.email) = v_email
       AND (to_jsonb(u) ->> 'deleted_at') IS NULL;
    IF v_matches <> 1 THEN
        RAISE EXCEPTION 'bootstrap refused: expected exactly 1 Auth user for the email, found %', v_matches;
    END IF;
    SELECT u.id, to_jsonb(u) INTO v_auth, v_user
      FROM auth.users u
     WHERE lower(u.email) = v_email
       AND (to_jsonb(u) ->> 'deleted_at') IS NULL;
    IF (v_user ->> 'email_confirmed_at') IS NULL THEN
        RAISE EXCEPTION 'bootstrap refused: Auth user email is not confirmed';
    END IF;
    IF COALESCE((v_user ->> 'is_anonymous')::boolean, false) THEN
        RAISE EXCEPTION 'bootstrap refused: anonymous Auth user';
    END IF;
    IF (v_user ->> 'banned_until') IS NOT NULL
       AND (v_user ->> 'banned_until')::timestamptz > now() THEN
        RAISE EXCEPTION 'bootstrap refused: Auth user is banned';
    END IF;

    IF EXISTS (SELECT 1 FROM public.user_accounts
                WHERE auth_user_id = v_auth OR email = v_email
                   OR (v_emp IS NOT NULL AND usn_or_employee_id = v_emp)) THEN
        RAISE EXCEPTION 'bootstrap refused: an institutional account already exists for this identity';
    END IF;

    -- Private institutional account: ACTIVE, self-activated by bootstrap.
    INSERT INTO public.user_accounts
        (id, auth_user_id, full_name, email, usn_or_employee_id, department,
         account_category, account_status, activated_by_account_id, activated_at)
    VALUES
        (v_account, v_auth, btrim(p_full_name), v_email, v_emp, NULLIF(btrim(p_department), ''),
         NULL, 'active', v_account, now());

    -- Canonical admin role (exactly one role row; deferred trigger checks at COMMIT).
    INSERT INTO public.account_roles (account_id, role, assigned_by_account_id, reason)
    VALUES (v_account, 'admin', NULL, 'First-admin bootstrap (manual, audited)');

    -- Audit: system action (actor columns NULL), no secrets / passwords / tokens.
    INSERT INTO public.rbac_audit_logs
        (actor_account_id, actor_auth_user_id, action, target_type, target_id,
         target_account_id, new_value, reason, metadata)
    VALUES
        (NULL, NULL, 'account_created', 'user_account', v_account, v_account,
         jsonb_build_object('account_status', 'active', 'auth_user_id', v_auth),
         'First-admin bootstrap', jsonb_build_object('bootstrap', true, 'script', '03_bootstrap_first_admin.sql')),
        (NULL, NULL, 'role_assigned', 'user_account', v_account, v_account,
         jsonb_build_object('role', 'admin'),
         'First-admin bootstrap', jsonb_build_object('bootstrap', true, 'script', '03_bootstrap_first_admin.sql'));

    RAISE NOTICE 'Bootstrap OK: admin account % created (status active)', v_account;
END
$bootstrap$;

COMMIT;

-- Verify (read-only) afterwards:
-- SELECT ua.id, ua.email, ua.account_status, ar.role
--   FROM public.user_accounts ua JOIN public.account_roles ar ON ar.account_id = ua.id
--  WHERE ar.role = 'admin';
-- SELECT occurred_at, action, target_id, reason FROM public.rbac_audit_logs
--  WHERE metadata ->> 'bootstrap' = 'true' ORDER BY occurred_at;
