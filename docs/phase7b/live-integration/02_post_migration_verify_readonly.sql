-- ============================================================================
-- 02_post_migration_verify_readonly.sql  --  READ-ONLY checks AFTER 002
-- ============================================================================
-- Run one numbered query at a time ("Run selected"). Compare V5-V7 with the
-- CSVs saved from 01_preflight (Q7-Q9): existing tables must be identical.
-- ============================================================================

-- V1. All new objects exist (all true)
SELECT to_regclass('public.user_accounts')                 IS NOT NULL AS user_accounts,
       to_regclass('public.account_roles')                 IS NOT NULL AS account_roles,
       to_regclass('public.rbac_audit_logs')               IS NOT NULL AS rbac_audit_logs,
       to_regclass('public.account_provisioning_requests') IS NOT NULL AS provisioning_requests,
       to_regclass('public.application_reviews')           IS NOT NULL AS application_reviews,
       to_regclass('public.account_pod_assignments')       IS NOT NULL AS account_pod_assignments,
       (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname LIKE 'admin\_%') AS admin_functions;  -- expect 9

-- V2. New tables: RLS on, zero policies, no anon/authenticated privileges
SELECT c.relname, c.relrowsecurity AS rls_enabled,
       (SELECT count(*) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies,
       has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')          AS anon_any,
       has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS authenticated_any,
       has_table_privilege('service_role', c.oid, 'DELETE')                       AS service_role_delete
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace
   AND c.relname IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests',
                     'application_reviews','account_pod_assignments')
 ORDER BY 1;
-- expect: rls_enabled true, policies 0, anon_any false, authenticated_any false,
--         service_role_delete true ONLY for account_pod_assignments

-- V3. Admin functions: only service_role may execute; search_path pinned; invoker rights
SELECT p.proname,
       has_function_privilege('anon', p.oid, 'EXECUTE')          AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE')  AS service_role_exec,
       p.prosecdef AS security_definer, p.proconfig::text AS config
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND (p.proname LIKE 'admin\_%' OR p.proname LIKE 'aiac\_%')
 ORDER BY 1;
-- expect: anon_exec false, authenticated_exec false, service_role_exec true,
--         security_definer false, config {search_path=""}

-- V4. Existing applications got safe defaults and nothing else changed
SELECT status, application_category, count(*) AS rows,
       count(*) FILTER (WHERE account_id IS NOT NULL OR decided_at IS NOT NULL) AS unexpected
  FROM public.student_applications GROUP BY 1, 2;
-- expect: only status 'submitted', unexpected = 0

-- V5. (compare with Q7) RLS flags of the pre-existing tables
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
   AND c.relname NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests',
                         'application_reviews','account_pod_assignments')
 ORDER BY 1;

-- V6. (compare with Q8) policies - the new tables have none, so this must equal Q8
SELECT tablename, policyname, permissive, roles::text, cmd, qual, with_check
  FROM pg_policies WHERE schemaname = 'public' ORDER BY 1, 2;

-- V7. (compare with Q9) grants on pre-existing tables
SELECT table_name, grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privileges
  FROM information_schema.role_table_grants
 WHERE table_schema = 'public' AND grantee IN ('anon','authenticated','service_role','PUBLIC')
   AND table_name NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests',
                          'application_reviews','account_pod_assignments')
 GROUP BY 1, 2 ORDER BY 1, 2;

-- V8. FK names used by the backend's PostgREST embeds (expect 2 rows)
SELECT conname FROM pg_constraint
 WHERE conname IN ('account_roles_account_id_fkey', 'account_pod_assignments_account_id_fkey');

-- V9. No accounts yet (expect 0 / 0 before the first-admin bootstrap)
SELECT (SELECT count(*) FROM public.user_accounts) AS accounts,
       (SELECT count(*) FROM public.rbac_audit_logs) AS audit_rows;
