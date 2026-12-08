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
   WHERE table_schema='public' AND table_name NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests','application_reviews')
  UNION ALL
  SELECT 'policy', tablename::text, policyname::text, coalesce(qual,'')||'|'||coalesce(with_check,'')||'|'||cmd FROM pg_policies WHERE schemaname='public'
  UNION ALL
  SELECT 'rls', relname::text, '', relrowsecurity::text FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
     AND relname NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests','application_reviews')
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

// --- Phase 7B.3: atomic admin mutation functions -----------------------------
async function expectCode(name, sql, code, msg) {
  try { await db.exec(sql); bad(name, "expected " + code + " but succeeded"); }
  catch (e) {
    await db.exec("ROLLBACK").catch(() => {});
    if (e.code !== code || (msg && e.message !== msg)) bad(name, `got ${e.code} ${e.message}`); else ok(name);
  }
}
const FAC = "00000000-0000-4000-8000-0000000000f1", PL = "00000000-0000-4000-8000-0000000000c1",
      SUS = "00000000-0000-4000-8000-0000000000e1";
await db.exec(`
  INSERT INTO auth.users VALUES ('${FAC}','fac@example.com'),('${PL}','pl@example.com'),('${SUS}','sus@example.com');
  BEGIN;
  INSERT INTO public.user_accounts (id, auth_user_id, full_name, email, account_status) VALUES
    ('${FAC}','${FAC}','Faculty','fac@example.com','active'),
    ('${PL}','${PL}','Pod Lead','pl@example.com','active'),
    ('${SUS}','${SUS}','Suspended Admin','sus@example.com','suspended');
  INSERT INTO public.account_roles (account_id, role) VALUES ('${FAC}','faculty'),('${PL}','pod_lead'),('${SUS}','admin');
  COMMIT;
  INSERT INTO public.pods (id, slug, number, badge, name, short_focus, description, icon_svg) VALUES
    ('11111111-0000-4000-8000-000000000001','p1','01','POD 01','Pod One','f','d','<svg/>'),
    ('22222222-0000-4000-8000-000000000002','p2','02','POD 02','Pod Two','f','d','<svg/>');
`);
await db.exec(appInsert("AIAC-R1", "USNR1", "r1@example.com") + ";" + appInsert("AIAC-R2", "USNR2", "r2@example.com"));
await db.exec(`UPDATE public.student_applications SET target_pod_id='11111111-0000-4000-8000-000000000001' WHERE application_ref IN ('AIAC-R1','AIAC-R2')`);
const R1 = `(SELECT id FROM public.student_applications WHERE application_ref='AIAC-R1')`;
const R2 = `(SELECT id FROM public.student_applications WHERE application_ref='AIAC-R2')`;
const P1 = `ARRAY['11111111-0000-4000-8000-000000000001']::uuid[]`, P2 = `ARRAY['22222222-0000-4000-8000-000000000002']::uuid[]`;
const K = (n) => `'00000000-0000-4000-9000-${String(n).padStart(12, "0")}'::uuid`;
const review = (actor, app, scope, key, rec = "recommend_approve", notes = "Strong technical submission.", req = "NULL") =>
  `SELECT public.admin_record_application_review('${actor}', ${app}, '${rec}', '${notes}', ${scope}, ${key}, ${req})`;
const setStatus = (actor, app, st, { exp = "NULL", notes = "NULL", reason = "NULL", scope = "NULL", key } = {}) =>
  `SELECT public.admin_set_application_status('${actor}', ${app}, '${st}', ${exp}, ${notes}, ${reason}, ${scope}, ${key}, NULL)`;
const audits = () => scalar(`SELECT count(*)::int FROM public.rbac_audit_logs`);
const reviews = () => scalar(`SELECT count(*)::int FROM public.application_reviews`);
const st = (app) => scalar(`SELECT status FROM public.student_applications WHERE id=${app}`);

await expectCode("faculty review outside pod scope denied", review(FAC, R1, P2, K(1)), "AC403");
await expectCode("faculty review with no scope denied", review(FAC, R1, "NULL", K(1)), "AC403");
await expectCode("unknown application -> AC404", review(A, "gen_random_uuid()", "NULL", K(1)), "AC404");
await expectCode("suspended admin denied", review(SUS, R1, "NULL", K(1)), "AC403");
await expectCode("invalid recommendation rejected", review(A, R1, "NULL", K(1), "approve_now"), "AC422");
await expectCode("short review notes rejected", review(A, R1, "NULL", K(1), "needs_followup", "ok"), "AC422");

let a0 = await audits(), r0 = await reviews();
await expectOk("pod_lead scoped review records recommendation", review(PL, R1, P1, K(2), "needs_followup"));
(await st(R1)) === "submitted" ? ok("pod_lead review does NOT change status") : bad("pod_lead changed status");
await expectOk("faculty scoped review", review(FAC, R1, P1, K(3)));
(await st(R1)) === "under_review" ? ok("faculty review moves submitted -> under_review") : bad("faculty review status");
(await audits()) === a0 + 2 && (await reviews()) === r0 + 2 ? ok("one review row + one audit row per review") : bad("review/audit counts");
const replay = await db.query(review(FAC, R1, P1, K(3)));
JSON.stringify(replay.rows[0]).includes('"replayed": true') || JSON.stringify(replay.rows[0]).includes('"replayed":true')
  ? ok("review retry with same idempotency key is replayed") : bad("replay flag", JSON.stringify(replay.rows[0]));
(await audits()) === a0 + 2 && (await reviews()) === r0 + 2 ? ok("replay creates no duplicate review/audit") : bad("replay duplicated");
await expectCode("idempotency key reused on another application", review(FAC, R2, P1, K(3)), "AC409", "IDEMPOTENCY_KEY_REUSED");

await expectCode("pod_lead cannot change status", setStatus(PL, R1, "shortlisted", { scope: P1, key: K(10) }), "AC403");
await expectCode("faculty cannot approve", setStatus(FAC, R1, "approved", { scope: P1, key: K(11) }), "AC403");
await expectCode("faculty cannot reject", setStatus(FAC, R1, "rejected", { reason: "'Not a fit for the cohort'", scope: P1, key: K(12) }), "AC403");
await expectCode("faculty status change outside scope denied", setStatus(FAC, R1, "shortlisted", { scope: P2, key: K(13) }), "AC403");
await expectCode("invalid transition under_review -> submitted", setStatus(A, R1, "submitted", { key: K(14) }), "AC422");
await expectCode("stale expected_status -> conflict", setStatus(A, R1, "shortlisted", { exp: "'submitted'", key: K(15) }), "AC409", "STALE_STATUS");
await expectOk("faculty scoped under_review -> shortlisted", setStatus(FAC, R1, "shortlisted", { exp: "'under_review'", scope: P1, key: K(16) }));
await expectCode("reject requires reason", setStatus(A, R1, "rejected", { key: K(17) }), "AC422", "REJECTION_REASON_REQUIRED");
await expectCode("rejection reason only with rejected", setStatus(A, R1, "approved", { reason: "'should not be here'", key: K(18) }), "AC422");

a0 = await audits();
const apr = await db.query(setStatus(A, R1, "approved", { notes: "'Approved for Pod 01'", key: K(19) }));
const aprRes = Object.values(apr.rows[0])[0];
aprRes.status === "approved" && aprRes.provisioning_status === "not_requested" && aprRes.account_id === null
  ? ok("admin approval: approved, provisioning not_requested, no account") : bad("approval result", JSON.stringify(aprRes));
(await scalar(`SELECT decided_by_account_id::text FROM public.student_applications WHERE id=${R1}`)) === A ? ok("decision metadata recorded") : bad("decider");
(await scalar(`SELECT count(*)::int FROM public.rbac_audit_logs WHERE action='application_decided' AND target_id=${R1}`)) === 1 ? ok("decision audit row written") : bad("decision audit");
await expectCode("conflicting second decision blocked", setStatus(A, R1, "rejected", { reason: "'Changed mind about it'", key: K(20) }), "AC409", "APPLICATION_FINALIZED");
await expectCode("review after final decision blocked", review(A, R1, "NULL", K(21)), "AC409", "APPLICATION_FINALIZED");
const rep2 = Object.values((await db.query(setStatus(A, R1, "approved", { notes: "'Approved for Pod 01'", key: K(19) }))).rows[0])[0];
rep2.replayed === true && (await audits()) === a0 + 1 ? ok("decision retry replayed without duplicate audit") : bad("decision replay", JSON.stringify(rep2));
await expectCode("same key with different target status rejected", setStatus(A, R1, "rejected", { reason: "'Some valid reason'", key: K(19) }), "AC409", "IDEMPOTENCY_KEY_REUSED");
(await scalar(`SELECT count(*)::int FROM public.account_roles WHERE role <> 'student' AND account_id NOT IN ('${A}','${FAC}','${PL}','${SUS}')`)) === 0
  ? ok("approval does not assign roles") : bad("roles changed");

// Atomicity: an audit insert failure must roll back the status change and review.
a0 = await audits(); r0 = await reviews();
await expectCode("audit failure aborts the whole review", review(A, R2, "NULL", K(30), "recommend_reject", "Weak alignment with pods.", `'${"x".repeat(200)}'`), "23514");
(await st(R2)) === "submitted" && (await audits()) === a0 && (await reviews()) === r0
  ? ok("no partial state after audit failure") : bad("partial state persisted");

// Execution rights: PostgREST roles cannot call the RPC functions.
for (const role of ["anon", "authenticated"]) {
  await expectCode(`${role} cannot EXECUTE review function`, `SET ROLE ${role}; ${review(A, R2, "NULL", K(40))}`, "42501");
  await db.exec("RESET ROLE");
}
await expectOk("service_role (SECURITY INVOKER) can run the review function",
  `SET ROLE service_role; ${review(A, R2, "NULL", K(41), "needs_followup", "Please clarify GitHub work.")}; RESET ROLE;`);
await db.exec("RESET ROLE");
await expectCode("service_role cannot UPDATE review history", `SET ROLE service_role; UPDATE public.application_reviews SET notes='tampered'`, "42501");
await db.exec("RESET ROLE");
await expectCode("review history is append-only (owner)", `UPDATE public.application_reviews SET notes='tampered notes'`, "P0001");

// --- Least privilege on NEW objects -------------------------------------------
const priv = async (role, table, p) => scalar(`SELECT has_table_privilege('${role}','public.${table}','${p}')`);
let leaks = [];
for (const t of ["user_accounts", "account_roles", "rbac_audit_logs", "account_provisioning_requests", "application_reviews"]) {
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
  'rbac_audit_logs_block_mutation','account_roles_block_account_id_change','provisioning_requires_approved_application',
  'admin_record_application_review','admin_set_application_status')
  AND (has_function_privilege('anon', oid, 'EXECUTE') OR has_function_privilege('authenticated', oid, 'EXECUTE'))`);
fnLeak === 0 ? ok("new functions not executable by anon/authenticated") : bad("function EXECUTE leak", fnLeak);

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
