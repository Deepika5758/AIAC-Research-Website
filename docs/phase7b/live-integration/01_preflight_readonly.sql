-- ============================================================================
-- 01_preflight_readonly.sql  --  READ-ONLY checks BEFORE applying migration 002
-- ============================================================================
-- Every statement is a SELECT. Nothing is created, changed or locked.
-- In the Supabase SQL Editor the result grid shows only the LAST statement:
-- highlight ONE numbered query at a time and use "Run selected".
-- Save (Export -> CSV) the outputs of Q7, Q8 and Q9: they are the "before"
-- snapshot compared by 02_post_migration_verify_readonly.sql.
-- ============================================================================

-- Q1. Server version / role (expect PostgreSQL 15+; role postgres in SQL Editor)
SELECT current_setting('server_version') AS server_version, current_user AS run_as,
       to_regprocedure('pg_catalog.gen_random_uuid()') IS NOT NULL AS has_gen_random_uuid;

-- Q2. Prerequisites (ALL must be true)
SELECT to_regclass('public.student_applications') IS NOT NULL AS has_student_applications,
       to_regclass('public.pods')                 IS NOT NULL AS has_pods,
       to_regclass('public.people')               IS NOT NULL AS has_people,
       to_regclass('public.person_pods')          IS NOT NULL AS has_person_pods,
       to_regclass('auth.users')                  IS NOT NULL AS has_auth_users,
       to_regprocedure('public.set_updated_at()') IS NOT NULL AS has_set_updated_at,
       (SELECT count(*) FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')) = 3 AS has_supabase_roles,
       (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'service_role')  AS service_role_bypasses_rls;

-- Q3. Conflicts: new objects must NOT exist yet (expect ZERO rows)
SELECT 'relation' AS kind, c.relname AS name
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relname IN (
       'user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests',
       'application_reviews','account_pod_assignments')
UNION ALL
SELECT 'function', p.proname
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.proname IN (
       'account_roles_block_account_id_change','enforce_exactly_one_account_role',
       'rbac_audit_logs_block_mutation','block_truncate','enforce_application_status_transition',
       'provisioning_requires_approved_application','admin_record_application_review',
       'admin_set_application_status','aiac_require_active_admin','aiac_provisioning_state',
       'aiac_lock_provisioning','admin_begin_provisioning','admin_record_provisioning_identity',
       'admin_complete_provisioning','admin_record_provisioning_outcome','admin_set_account_role',
       'admin_set_account_status','admin_set_account_pod')
UNION ALL
SELECT 'column', a.attname
  FROM pg_attribute a
 WHERE a.attrelid = 'public.student_applications'::regclass AND NOT a.attisdropped
   AND a.attname IN ('status','application_category','target_pod_id','status_updated_at',
       'review_recommendation','review_notes','reviewed_by_account_id','reviewed_at',
       'decided_by_account_id','decided_at','decision_notes','rejection_reason','account_id')
UNION ALL
SELECT 'constraint', conname FROM pg_constraint
 WHERE conrelid = 'public.student_applications'::regclass AND conname LIKE 'chk_student_applications_%'
   AND conname IN ('chk_student_applications_status','chk_student_applications_category',
       'chk_student_applications_recommendation','chk_student_applications_review_notes',
       'chk_student_applications_review_pair','chk_student_applications_decision_notes',
       'chk_student_applications_rejection_reason','chk_student_applications_decision_pair',
       'chk_student_applications_decision_fields','chk_student_applications_rejection_required',
       'chk_student_applications_rejection_only_when_rejected','chk_student_applications_account_link')
UNION ALL
SELECT 'index', indexname FROM pg_indexes
 WHERE schemaname = 'public' AND indexname IN ('idx_student_applications_status',
       'idx_student_applications_target_pod','idx_student_applications_account_id')
UNION ALL
SELECT 'trigger', tgname FROM pg_trigger
 WHERE tgrelid = 'public.student_applications'::regclass
   AND tgname = 'trg_student_applications_status_transition';

-- Q4. Current student_applications columns (expect the 18 columns of 001; none of Q3's)
SELECT ordinal_position, column_name, data_type, is_nullable, column_default
  FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'student_applications'
 ORDER BY ordinal_position;

-- Q5. Existing triggers on student_applications (anything unexpected must be reviewed)
SELECT tgname, pg_get_triggerdef(oid) AS definition
  FROM pg_trigger WHERE tgrelid = 'public.student_applications'::regclass AND NOT tgisinternal;

-- Q6. Data that provisioning would reject later (expect all zeros).
--     user_accounts requires lower-case email, upper-case USN, name <= 120 chars.
SELECT count(*)                                                    AS applications,
       count(*) FILTER (WHERE college_email <> lower(btrim(college_email))) AS email_not_normalized,
       count(*) FILTER (WHERE usn <> upper(btrim(usn)))            AS usn_not_normalized,
       count(*) FILTER (WHERE char_length(btrim(full_name)) NOT BETWEEN 1 AND 120) AS name_out_of_range
  FROM public.student_applications;

-- Q7. SNAPSHOT (save as CSV): RLS flags of existing public tables
SELECT c.relname AS table_name, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
  FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
 ORDER BY 1;

-- Q8. SNAPSHOT (save as CSV): existing policies
SELECT tablename, policyname, permissive, roles::text, cmd, qual, with_check
  FROM pg_policies WHERE schemaname = 'public' ORDER BY 1, 2;

-- Q9. SNAPSHOT (save as CSV): grants on existing public tables for API roles
SELECT table_name, grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) AS privileges
  FROM information_schema.role_table_grants
 WHERE table_schema = 'public' AND grantee IN ('anon','authenticated','service_role','PUBLIC')
 GROUP BY 1, 2 ORDER BY 1, 2;

-- Q10. Privileges the backend (service_role) needs on EXISTING tables (all true)
SELECT has_table_privilege('service_role', 'public.student_applications', 'SELECT') AS sa_select,
       has_table_privilege('service_role', 'public.student_applications', 'INSERT') AS sa_insert,
       has_table_privilege('service_role', 'public.student_applications', 'UPDATE') AS sa_update,
       has_table_privilege('service_role', 'public.pods', 'SELECT')                 AS pods_select,
       has_table_privilege('service_role', 'public.person_pods', 'SELECT')          AS person_pods_select,
       has_schema_privilege('service_role', 'public', 'USAGE')                      AS public_usage;

-- Q11. Auth state: users, and whether any carries app_metadata.role
--      (existing student_applications policies read it; expect with_role = 0)
SELECT count(*) AS auth_users,
       count(*) FILTER (WHERE raw_app_meta_data ? 'role') AS with_app_metadata_role
  FROM auth.users;
