// Disposable in-memory PostgreSQL (PGlite) verification of the PROPOSED 002 migration.
// Never connects to Supabase or any shared database.
// Setup (outside the repo):  mkdir pgcheck && cd pgcheck && npm init -y && npm i @electric-sql/pglite@0.6.2
// Run:  cp <repo>/docs/phase7b/proposed-migrations/verify_002_pglite.mjs pgcheck/ && node pgcheck/verify_002_pglite.mjs <repo>
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repo = process.argv[2];
const sql001 = readFileSync(join(repo, "backend/migrations/001_initial_schema.sql"), "utf8");
const sql002 = readFileSync(join(repo, "docs/phase7b/proposed-migrations/002_member2_auth_rbac.sql"), "utf8");

const db = new PGlite({ extensions: { pgcrypto } });
let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log("PASS", name); };
const bad = (name, e) => { fail++; console.log("FAIL", name, e ? String(e.message || e) : ""); };

async function expectOk(name, sql) {
  try { await db.exec(sql); ok(name); } catch (e) { await db.exec("ROLLBACK").catch(() => {}); bad(name, e); }
}
async function expectError(name, sql, pattern) {
  try { await db.exec(sql); bad(name, "expected an error but statement succeeded"); }
  catch (e) {
    await db.exec("ROLLBACK").catch(() => {});
    if (pattern && !new RegExp(pattern, "i").test(e.message)) bad(name, "wrong error: " + e.message);
    else ok(name);
  }
}
async function scalar(sql) { const r = await db.query(sql); return Object.values(r.rows[0])[0]; }

// --- Supabase platform stubs (roles, auth schema, default privileges) -------
await db.exec(`
  CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
  -- Emulate Supabase default privileges on new public objects.
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
`);

await db.exec(sql001);
ok("001_initial_schema applied");

const snapshot = async () => JSON.stringify((await db.query(`
  SELECT 'grant' k, table_name::text t, grantee::text g, privilege_type::text p FROM information_schema.role_table_grants
   WHERE table_schema='public' AND table_name NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests')
  UNION ALL
  SELECT 'policy', tablename::text, policyname::text, coalesce(qual,'')||'|'||coalesce(with_check,'')||'|'||cmd FROM pg_policies WHERE schemaname='public'
  UNION ALL
  SELECT 'rls', relname::text, '', relrowsecurity::text FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
     AND relname NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests')
  ORDER BY 1,2,3,4`)).rows);
const before = await snapshot();

// Pre-existing application row (as inserted by today's backend).
const appInsert = (ref, usn, email) => `INSERT INTO public.student_applications
  (application_ref, full_name, usn, college_email, phone, college, program, study_year, github_url,
   research_interest, experience, motivation, weekly_hours, evaluation_acknowledged)
  VALUES ('${ref}','Test Student','${usn}','${email}','9876543210','BMSIT','CSE','3rd year',
   'https://github.com/test','AI','Some experience','I want to learn and contribute to research.','8–10 hours', true)`;
await expectOk("pre-existing application inserted before 002", appInsert("AIAC-OLD", "USN0", "old@example.com"));

await expectOk("002 migration applies in one transaction", sql002);

const after = await snapshot();
before === after ? ok("existing grants, RLS flags and policies unchanged") : bad("existing grants/policies changed");

await expectError("002 re-run blocked by prerequisite guard", sql002, "prerequisite failed");

// --- Existing data & insert compatibility ------------------------------------
(await scalar(`SELECT status FROM public.student_applications WHERE application_ref='AIAC-OLD'`)) === "submitted"
  ? ok("existing row defaults to status=submitted") : bad("existing row status");
await expectOk("unchanged backend insert still works", appInsert("AIAC-1", "USN1", "a1@example.com"));
await expectError("insert cannot start as approved",
  appInsert("AIAC-X", "USNX", "x@example.com").replace("evaluation_acknowledged)", "evaluation_acknowledged, status)").replace("true)", "true, 'approved')"),
  "must start as submitted");

// --- Accounts & exactly-one-role ---------------------------------------------
const A = "00000000-0000-4000-8000-0000000000a1", B = "00000000-0000-4000-8000-0000000000b1";
await db.exec(`INSERT INTO auth.users VALUES ('${A}','admin@example.com'),('${B}','stud@example.com')`);
await expectError("account without role rejected at COMMIT",
  `BEGIN; INSERT INTO public.user_accounts (auth_user_id, full_name, email) VALUES ('${A}','Admin','admin@example.com'); COMMIT;`,
  "exactly one role");
await expectOk("account + role in one transaction",
  `BEGIN;
   INSERT INTO public.user_accounts (id, auth_user_id, full_name, email, account_status) VALUES ('${A}','${A}','Admin','admin@example.com','active');
   INSERT INTO public.account_roles (account_id, role) VALUES ('${A}','admin');
   COMMIT;`);
await expectError("second role row rejected", `INSERT INTO public.account_roles (account_id, role) VALUES ('${A}','faculty')`, "unique");
await expectError("deleting the only role rejected", `BEGIN; DELETE FROM public.account_roles WHERE account_id='${A}'; COMMIT;`, "exactly one role");
await expectError("account_roles.account_id immutable",
  `UPDATE public.account_roles SET account_id=gen_random_uuid() WHERE account_id='${A}'`, "immutable");
await expectError("invalid role rejected",
  `BEGIN; INSERT INTO public.user_accounts (id, auth_user_id, full_name, email) VALUES ('${B}','${B}','S','stud@example.com');
   INSERT INTO public.account_roles (account_id, role) VALUES ('${B}','superuser'); COMMIT;`, "chk_account_roles_role");
await expectError("invalid account_status rejected", `UPDATE public.user_accounts SET account_status='archived' WHERE id='${A}'`, "chk_user_accounts_status");
await expectError("non-normalized email rejected",
  `BEGIN; INSERT INTO public.user_accounts (auth_user_id, full_name, email) VALUES ('${B}','S','Stud@Example.com'); COMMIT;`, "chk_user_accounts_email");
await expectError("auth identity delete blocked while account exists", `DELETE FROM auth.users WHERE id='${A}'`, "foreign key");
await expectError("TRUNCATE account_roles blocked", `TRUNCATE public.account_roles CASCADE`, "prohibited");

// --- Application transitions -------------------------------------------------
const app = `(SELECT id FROM public.student_applications WHERE application_ref='AIAC-1')`;
await expectError("submitted -> approved blocked", `UPDATE public.student_applications SET status='approved', decided_at=now(), decided_by_account_id='${A}' WHERE id=${app}`, "invalid application status transition");
await expectOk("submitted -> under_review", `UPDATE public.student_applications SET status='under_review' WHERE id=${app}`);
await expectError("under_review -> submitted blocked", `UPDATE public.student_applications SET status='submitted' WHERE id=${app}`, "invalid application status transition");
await expectOk("under_review -> shortlisted", `UPDATE public.student_applications SET status='shortlisted' WHERE id=${app}`);
await expectError("rejected requires rejection_reason",
  `UPDATE public.student_applications SET status='rejected', decided_at=now(), decided_by_account_id='${A}' WHERE id=${app}`, "rejection_required");
await expectError("decision requires decider",
  `UPDATE public.student_applications SET status='approved' WHERE id=${app}`, "decision");
await expectError("archived status not allowed", `UPDATE public.student_applications SET status='archived' WHERE id=${app}`, "chk_student_applications_status|invalid application status transition");
await expectError("account link before approval blocked", `UPDATE public.student_applications SET account_id='${A}' WHERE id=${app}`, "account_link");
await expectOk("shortlisted -> approved (with decider)",
  `UPDATE public.student_applications SET status='approved', decided_at=now(), decided_by_account_id='${A}' WHERE id=${app}`);
(await scalar(`SELECT status_updated_at IS NOT NULL FROM public.student_applications WHERE id=${app}`)) ? ok("status_updated_at maintained") : bad("status_updated_at");
await expectError("approved is terminal", `UPDATE public.student_applications SET status='rejected', rejection_reason='x' WHERE id=${app}`, "decision is final");
await expectError("decision record frozen", `UPDATE public.student_applications SET decision_notes='edited' WHERE id=${app}`, "decision is final");

// --- Provisioning ------------------------------------------------------------
const oldApp = `(SELECT id FROM public.student_applications WHERE application_ref='AIAC-OLD')`;
await expectError("provisioning requires approved application",
  `INSERT INTO public.account_provisioning_requests (application_id, requested_by_account_id, normalized_email) VALUES (${oldApp}, '${A}', 'old@example.com')`, "approved application");
await expectError("provisioning cannot request admin role",
  `INSERT INTO public.account_provisioning_requests (application_id, requested_by_account_id, normalized_email, requested_role) VALUES (${app}, '${A}', 'a1@example.com', 'admin')`, "chk_provisioning_role");
await expectOk("provisioning request for approved application",
  `INSERT INTO public.account_provisioning_requests (application_id, requested_by_account_id, normalized_email) VALUES (${app}, '${A}', 'a1@example.com')`);
await expectError("one provisioning request per application",
  `INSERT INTO public.account_provisioning_requests (application_id, requested_by_account_id, normalized_email) VALUES (${app}, '${A}', 'other@example.com')`, "uq_provisioning_application");
await expectError("completed requires identity + account",
  `UPDATE public.account_provisioning_requests SET status='completed' WHERE application_id=${app}`, "chk_provisioning");
await expectError("error codes only (no raw messages)",
  `UPDATE public.account_provisioning_requests SET last_error_code='duplicate key value violates unique constraint' WHERE application_id=${app}`, "chk_provisioning_error_code");

// --- Audit log ---------------------------------------------------------------
await expectOk("audit insert", `INSERT INTO public.rbac_audit_logs (actor_account_id, actor_auth_user_id, action, target_type, target_id, target_account_id, new_value)
  VALUES ('${A}','${A}','application_decided','student_application', ${app}, NULL, '{"status":"approved"}')`);
await expectError("audit UPDATE blocked", `UPDATE public.rbac_audit_logs SET reason='x'`, "append-only");
await expectError("audit DELETE blocked", `DELETE FROM public.rbac_audit_logs`, "append-only");
await expectError("audit TRUNCATE blocked", `TRUNCATE public.rbac_audit_logs`, "append-only");

// --- Least privilege on NEW objects -------------------------------------------
const priv = async (role, table, p) => scalar(`SELECT has_table_privilege('${role}','public.${table}','${p}')`);
let leaks = [];
for (const t of ["user_accounts", "account_roles", "rbac_audit_logs", "account_provisioning_requests"]) {
  for (const r of ["anon", "authenticated"]) for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"])
    if (await priv(r, t, p)) leaks.push(`${r}:${t}:${p}`);
  for (const p of ["DELETE", "TRUNCATE"]) if (await priv("service_role", t, p)) leaks.push(`service_role:${t}:${p}`);
  if (!(await priv("service_role", t, "SELECT")) || !(await priv("service_role", t, "INSERT"))) leaks.push(`service_role missing on ${t}`);
  if (!(await scalar(`SELECT relrowsecurity FROM pg_class WHERE oid='public.${t}'::regclass`))) leaks.push(`RLS off on ${t}`);
  if ((await scalar(`SELECT count(*)::int FROM pg_policies WHERE tablename='${t}'`)) !== 0) leaks.push(`policies on ${t}`);
}
if (await priv("service_role", "rbac_audit_logs", "UPDATE")) leaks.push("service_role can UPDATE audit");
leaks.length === 0 ? ok("new tables: no anon/authenticated access, RLS on, zero policies, service_role least privilege") : bad("privilege leaks", leaks.join(", "));
const fnLeak = await scalar(`SELECT count(*)::int FROM pg_proc WHERE pronamespace='public'::regnamespace
  AND proname IN ('enforce_application_status_transition','enforce_exactly_one_account_role','block_truncate',
  'rbac_audit_logs_block_mutation','account_roles_block_account_id_change','provisioning_requires_approved_application')
  AND (has_function_privilege('anon', oid, 'EXECUTE') OR has_function_privilege('authenticated', oid, 'EXECUTE'))`);
fnLeak === 0 ? ok("new functions not executable by anon/authenticated") : bad("function EXECUTE leak", fnLeak);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
