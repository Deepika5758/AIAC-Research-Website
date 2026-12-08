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
   WHERE table_schema='public' AND table_name NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests','application_reviews','account_pod_assignments')
  UNION ALL
  SELECT 'policy', tablename::text, policyname::text, coalesce(qual,'')||'|'||coalesce(with_check,'')||'|'||cmd FROM pg_policies WHERE schemaname='public'
  UNION ALL
  SELECT 'rls', relname::text, '', relrowsecurity::text FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind='r'
     AND relname NOT IN ('user_accounts','account_roles','rbac_audit_logs','account_provisioning_requests','application_reviews','account_pod_assignments')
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

// INITIAL RELEASE (7B.4): application administration is Admin-only inside the functions.
for (const [who, id] of [["faculty", FAC], ["pod_lead", PL]]) {
  await expectCode(`${who} review denied even in scope (admin-only release)`, review(id, R1, P1, K(1)), "AC403");
  await expectCode(`${who} status change denied even in scope`, setStatus(id, R1, "under_review", { scope: P1, key: K(2) }), "AC403");
}
await expectCode("faculty review with no scope denied", review(FAC, R1, "NULL", K(1)), "AC403");
await expectCode("unknown application -> AC404", review(A, "gen_random_uuid()", "NULL", K(1)), "AC404");
await expectCode("suspended admin denied", review(SUS, R1, "NULL", K(1)), "AC403");
await expectCode("invalid recommendation rejected", review(A, R1, "NULL", K(1), "approve_now"), "AC422");
await expectCode("short review notes rejected", review(A, R1, "NULL", K(1), "needs_followup", "ok"), "AC422");

let a0 = await audits(), r0 = await reviews();
await expectOk("admin review", review(A, R1, "NULL", K(3)));
(await st(R1)) === "under_review" ? ok("admin review moves submitted -> under_review") : bad("admin review status");
(await audits()) === a0 + 1 && (await reviews()) === r0 + 1 ? ok("one review row + one audit row per review") : bad("review/audit counts");
const replay = Object.values((await db.query(review(A, R1, "NULL", K(3)))).rows[0])[0];
replay.replayed === true ? ok("review retry with same idempotency key is replayed") : bad("replay flag", JSON.stringify(replay));
(await audits()) === a0 + 1 && (await reviews()) === r0 + 1 ? ok("replay creates no duplicate review/audit") : bad("replay duplicated");
await expectCode("idempotency key reused on another application", review(A, R2, "NULL", K(3)), "AC409", "IDEMPOTENCY_KEY_REUSED");

await expectCode("faculty cannot approve", setStatus(FAC, R1, "approved", { scope: P1, key: K(11) }), "AC403");
await expectCode("pod_lead cannot reject", setStatus(PL, R1, "rejected", { reason: "'Not a fit for the cohort'", scope: P1, key: K(12) }), "AC403");
await expectCode("invalid transition under_review -> submitted", setStatus(A, R1, "submitted", { key: K(14) }), "AC422");
await expectCode("stale expected_status -> conflict", setStatus(A, R1, "shortlisted", { exp: "'submitted'", key: K(15) }), "AC409", "STALE_STATUS");
await expectOk("admin under_review -> shortlisted", setStatus(A, R1, "shortlisted", { exp: "'under_review'", key: K(16) }));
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

// --- Phase 7B.4: provisioning, user management, pod assignment ----------------
const val = async (sql) => Object.values((await db.query(sql)).rows[0])[0];
const NEWU = "00000000-0000-4000-8000-00000000aa01", NEWU2 = "00000000-0000-4000-8000-00000000aa02";
await db.exec(`INSERT INTO auth.users VALUES ('${NEWU}','r1@example.com'),('${NEWU2}','r3@example.com')`);
const begin = (actor, app, role = "student") => `SELECT public.admin_begin_provisioning('${actor}', ${app}, '${role}', 120)`;
const ident = (req, lease, uid, rec = "false") => `SELECT public.admin_record_provisioning_identity('${A}', '${req}', ${lease}, '${uid}', ${rec})`;
const complete = (req, lease) => `SELECT public.admin_complete_provisioning('${A}', '${req}', ${lease})`;
const outcome = (req, lease, o, code = "NULL", rel = "true") => `SELECT public.admin_record_provisioning_outcome('${A}', '${req}', ${lease}, '${o}', ${code}, ${rel})`;
const q = (v) => v ? `'${v}'::uuid` : "NULL";

await expectCode("faculty cannot begin provisioning", begin(FAC, R1), "AC403");
await expectCode("unapproved application cannot be provisioned", begin(A, R2), "AC409", "APPLICATION_NOT_APPROVED");
await expectCode("provisioning cannot assign admin", begin(A, R1, "admin"), "AC422", "INVALID_PROVISIONING_ROLE");
let st1 = await val(begin(A, R1));
st1.status === "requested" && st1.lease_token && st1.attempt_count === 1 ? ok("begin provisioning takes a lease") : bad("begin", JSON.stringify(st1));
await expectCode("concurrent begin blocked by lease", begin(A, R1), "AC409", "PROVISIONING_IN_PROGRESS");
await expectCode("complete before identity rejected", complete(st1.request_id, q(st1.lease_token)), "AC409", "INVALID_PROVISIONING_STATE");
await expectCode("stale lease fenced out", ident(st1.request_id, q("00000000-0000-4000-8000-000000000999"), NEWU), "AC409", "PROVISIONING_LEASE_LOST");
await expectCode("identity already linked to an account rejected", ident(st1.request_id, q(st1.lease_token), A), "AC409", "AUTH_IDENTITY_IN_USE");
let st2 = await val(ident(st1.request_id, q(st1.lease_token), NEWU));
st2.status === "auth_identity_created" && st2.auth_user_id === NEWU ? ok("identity recorded") : bad("identity", JSON.stringify(st2));
await expectOk("identity record is idempotent", ident(st1.request_id, q(st1.lease_token), NEWU));
await expectOk("retryable error recorded + lease released", outcome(st1.request_id, q(st1.lease_token), "retryable_error", "'DB_UNAVAILABLE'"));
await expectCode("role mismatch on resume rejected", begin(A, R1, "scholar"), "AC409", "PROVISIONING_ROLE_MISMATCH");
const st3 = await val(begin(A, R1));
st3.status === "auth_identity_created" && st3.attempt_count === 2 ? ok("resume after failure keeps state") : bad("resume", JSON.stringify(st3));
const st4 = await val(complete(st3.request_id, q(st3.lease_token)));
const newAcct = st4.account_id;
st4.status === "completed" && newAcct ? ok("account created atomically") : bad("complete", JSON.stringify(st4));
(await scalar(`SELECT account_status || ':' || (SELECT role FROM public.account_roles WHERE account_id='${newAcct}') FROM public.user_accounts WHERE id='${newAcct}'`)) === "pending:student"
  ? ok("new account is pending with assigned role (no protected access yet)") : bad("account state");
(await scalar(`SELECT account_id::text FROM public.student_applications WHERE id=${R1}`)) === newAcct ? ok("application linked to account") : bad("app link");
(await scalar(`SELECT status FROM public.student_applications WHERE id=${R1}`)) === "approved" ? ok("application stays approved") : bad("app status");
await expectOk("complete is idempotent", complete(st3.request_id, q(st3.lease_token)));
await expectOk("invitation failure recorded separately", outcome(st3.request_id, q(st3.lease_token), "invitation_failed", "'INVITE_DELIVERY_FAILED'", "false"));
(await scalar(`SELECT status || ':' || invitation_status FROM public.account_provisioning_requests WHERE id='${st3.request_id}'`)) === "completed:failed"
  ? ok("provisioning completed while invitation failed") : bad("invitation outcome");
await expectOk("invitation retry recorded", outcome(st3.request_id, q(st3.lease_token), "invitation_sent"));
const st6 = await val(begin(A, R1));
st6.status === "completed" && st6.lease_token ? ok("completed request can be re-leased for invitation resend") : bad("resend lease");
await expectCode("raw error text rejected (codes only)", outcome(st6.request_id, q(st6.lease_token), "retryable_error", "'Some raw error with an@email'"), "AC422", "INVALID_ERROR_CODE");
await expectOk("release lease", outcome(st6.request_id, q(st6.lease_token), "release"));

// DB failure after Auth success: account insert conflicts -> full rollback, then compensation.
await db.exec(appInsert("AIAC-R3", "USNR3", "r3@example.com"));
const R3 = `(SELECT id FROM public.student_applications WHERE application_ref='AIAC-R3')`;
await db.exec(`${setStatus(A, R3, "under_review", { key: K(50) })}; ${setStatus(A, R3, "approved", { key: K(51) })};`);
const s5 = await val(begin(A, R3));
await db.exec(ident(s5.request_id, q(s5.lease_token), NEWU2));
const X = "00000000-0000-4000-8000-00000000aa03";
await db.exec(`INSERT INTO auth.users VALUES ('${X}','other@example.com'); BEGIN;
  INSERT INTO public.user_accounts (id, auth_user_id, full_name, email) VALUES ('${X}','${X}','Racer','r3@example.com');
  INSERT INTO public.account_roles (account_id, role) VALUES ('${X}','student'); COMMIT;`);
const ac0 = await scalar(`SELECT count(*)::int FROM public.user_accounts`);
await expectCode("account creation conflict aborts atomically", complete(s5.request_id, q(s5.lease_token)), "AC409", "ACCOUNT_ALREADY_EXISTS");
(await scalar(`SELECT count(*)::int FROM public.user_accounts`)) === ac0
  && (await scalar(`SELECT status FROM public.account_provisioning_requests WHERE id='${s5.request_id}'`)) === "auth_identity_created"
  && (await scalar(`SELECT account_id IS NULL FROM public.student_applications WHERE id=${R3}`))
  ? ok("no partial account/role/link after DB failure") : bad("partial provisioning state");
await expectOk("compensation recorded", outcome(s5.request_id, q(s5.lease_token), "compensated", "'DUPLICATE_ACCOUNT'"));
await expectCode("failed request needs admin review before retry", begin(A, R3), "AC409", "PROVISIONING_REQUIRES_REVIEW");

// --- User management ---------------------------------------------------------
const setRole = (actor, acct, role, key, reason = "NULL") => `SELECT public.admin_set_account_role('${actor}', '${acct}', '${role}', ${reason}, ${key}, NULL)`;
const setAcct = (actor, acct, s, key, reason = "NULL") => `SELECT public.admin_set_account_status('${actor}', '${acct}', '${s}', ${reason}, ${key}, NULL)`;
await expectCode("faculty cannot change roles", setRole(FAC, newAcct, "scholar", K(60)), "AC403");
await expectCode("admin role cannot be assigned via role API", setRole(A, newAcct, "admin", K(61)), "AC403", "ADMIN_ASSIGNMENT_NOT_PERMITTED");
await expectCode("unknown role rejected", setRole(A, newAcct, "superuser", K(62)), "AC422", "INVALID_ROLE");
const sv0 = await scalar(`SELECT state_version::int FROM public.user_accounts WHERE id='${newAcct}'`);
await expectOk("admin assigns scholar role", setRole(A, newAcct, "scholar", K(63), "'Joined Pod 01'"));
(await scalar(`SELECT role FROM public.account_roles WHERE account_id='${newAcct}'`)) === "scholar"
  && (await scalar(`SELECT state_version::int FROM public.user_accounts WHERE id='${newAcct}'`)) === sv0 + 1
  ? ok("role updated and state_version bumped") : bad("role update");
const rr = await val(setRole(A, newAcct, "scholar", K(63), "'Joined Pod 01'"));
rr.replayed === true ? ok("role change replay is idempotent") : bad("role replay");
await expectCode("unchanged role rejected", setRole(A, newAcct, "scholar", K(64)), "AC409", "ROLE_UNCHANGED");
await expectCode("admin cannot change own role", setRole(A, A, "faculty", K(65)), "AC409", "SELF_MODIFICATION_NOT_ALLOWED");
await expectCode("only active admin cannot suspend self", setAcct(A, A, "suspended", K(66), "'Testing self suspend'"), "AC409", "SELF_MODIFICATION_NOT_ALLOWED");
await expectOk("activate pending account", setAcct(A, newAcct, "active", K(67)));
(await scalar(`SELECT activated_by_account_id::text FROM public.user_accounts WHERE id='${newAcct}'`)) === A ? ok("activation metadata recorded") : bad("activation");
await expectCode("suspension requires reason", setAcct(A, newAcct, "suspended", K(68)), "AC422", "REASON_REQUIRED");
await expectOk("suspend account", setAcct(A, newAcct, "suspended", K(69), "'Policy violation review'"));
await expectOk("reactivate account", setAcct(A, newAcct, "active", K(70)));
await expectOk("deactivate account", setAcct(A, newAcct, "inactive", K(71), "'Left the programme'"));
await expectCode("invalid lifecycle transition", setAcct(A, newAcct, "suspended", K(72), "'Not allowed from inactive'"), "AC409", "INVALID_STATUS_TRANSITION");
await expectOk("reactivate inactive account", setAcct(A, newAcct, "active", K(73)));
// Last active admin: promote via SQL a second admin, demote it, then the remaining admin is protected.
const A2 = "00000000-0000-4000-8000-0000000000a2";
await db.exec(`INSERT INTO auth.users VALUES ('${A2}','a2@example.com'); BEGIN;
  INSERT INTO public.user_accounts (id, auth_user_id, full_name, email, account_status) VALUES ('${A2}','${A2}','Admin Two','a2@example.com','active');
  INSERT INTO public.account_roles (account_id, role) VALUES ('${A2}','admin'); COMMIT;`);
await expectOk("admin may demote another admin while one remains", setRole(A, A2, "faculty", K(74), "'Role change'"));
await expectCode("demoted admin can no longer administer", setRole(A2, A, "faculty", K(75)), "AC403");
const adminsActive = await scalar(`SELECT count(*)::int FROM public.user_accounts ua JOIN public.account_roles ar ON ar.account_id=ua.id WHERE ar.role='admin' AND ua.account_status='active'`);
adminsActive === 1 ? ok("exactly one active admin remains (last-admin invariant)") : bad("admin count", adminsActive);

// --- Pod assignment ------------------------------------------------------------
const setPod = (actor, acct, pod, key) => `SELECT public.admin_set_account_pod('${actor}', '${acct}', ${pod}, ${key}, NULL)`;
const POD1U = "'11111111-0000-4000-8000-000000000001'::uuid", POD2U = "'22222222-0000-4000-8000-000000000002'::uuid";
const pp0 = await scalar(`SELECT (SELECT count(*) FROM public.people) + (SELECT count(*) FROM public.person_pods)`);
await expectCode("non-admin cannot assign pods", setPod(FAC, newAcct, POD1U, K(80)), "AC403");
await expectCode("unknown pod rejected", setPod(A, newAcct, "gen_random_uuid()", K(81)), "AC422", "INVALID_POD");
await expectCode("unknown account rejected", setPod(A, "00000000-0000-4000-8000-00000000dead", POD1U, K(82)), "AC404");
await expectOk("assign pod", setPod(A, newAcct, POD1U, K(83)));
await expectCode("duplicate pod assignment rejected", setPod(A, newAcct, POD1U, K(84)), "AC409", "POD_ALREADY_ASSIGNED");
const pr = await val(setPod(A, newAcct, POD1U, K(83)));
pr.replayed === true ? ok("pod assignment replay is idempotent") : bad("pod replay");
const ch = await val(setPod(A, newAcct, POD2U, K(85)));
ch.previous_pod_id === "11111111-0000-4000-8000-000000000001" ? ok("change pod records previous pod") : bad("pod change", JSON.stringify(ch));
(await scalar(`SELECT count(*)::int FROM public.account_pod_assignments WHERE account_id='${newAcct}'`)) === 1 ? ok("one pod per member") : bad("pod rows");
await expectOk("remove pod assignment", setPod(A, newAcct, "NULL", K(86)));
await expectCode("remove with no assignment rejected", setPod(A, newAcct, "NULL", K(87)), "AC409", "NO_POD_ASSIGNMENT");
(await scalar(`SELECT (SELECT count(*) FROM public.people) + (SELECT count(*) FROM public.person_pods)`)) === pp0
  ? ok("no applicant data published to people/person_pods") : bad("directory changed");
(await scalar(`SELECT count(*)::int FROM public.rbac_audit_logs WHERE action IN ('pod_assigned','pod_unassigned') AND target_id='${newAcct}'`)) === 3
  ? ok("pod changes audited") : bad("pod audit count");

// PostgREST embed hints used by the backend must name real FK constraints.
for (const fk of ["account_roles_account_id_fkey", "account_pod_assignments_account_id_fkey"]) {
  (await scalar(`SELECT count(*)::int FROM pg_constraint WHERE conname='${fk}' AND contype='f'`)) === 1
    ? ok(`FK hint ${fk} exists`) : bad(`missing FK ${fk}`);
}
// --- Least privilege for 7B.4 objects -----------------------------------------
for (const r of ["anon", "authenticated"]) for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"])
  if (await scalar(`SELECT has_table_privilege('${r}','public.account_pod_assignments','${p}')`)) bad(`${r} ${p} on account_pod_assignments`);
ok("account_pod_assignments: no anon/authenticated privileges");
for (const fn of ["admin_begin_provisioning", "admin_set_account_role", "admin_set_account_status", "admin_set_account_pod", "aiac_require_active_admin"]) {
  const leak = await scalar(`SELECT bool_or(has_function_privilege('authenticated', oid, 'EXECUTE') OR has_function_privilege('anon', oid, 'EXECUTE')) FROM pg_proc WHERE proname='${fn}'`);
  leak ? bad(`${fn} executable by anon/authenticated`) : ok(`${fn} not executable by anon/authenticated`);
}
await expectOk("service_role can run pod assignment (SECURITY INVOKER rights suffice)",
  `SET ROLE service_role; ${setPod(A, newAcct, POD1U, K(90))}; RESET ROLE;`);
await db.exec("RESET ROLE");
await expectOk("service_role can run provisioning begin", `SET ROLE service_role; ${begin(A, R1)}; RESET ROLE;`);
await db.exec("RESET ROLE");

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
