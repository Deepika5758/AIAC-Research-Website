// Disposable in-memory PostgreSQL (PGlite) check of 01/02/03 live-integration SQL. Never connects to Supabase.
// Run: copy into the PGlite folder used for verify_002_pglite.mjs, then: node verify_live_sql_pglite.mjs <repo>
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const repo = process.argv[2];
const rd = (p) => readFileSync(join(repo, p), "utf8");
const db = new PGlite({ extensions: { pgcrypto } });
let pass = 0, fail = 0;
const ok = (n) => { pass++; console.log("PASS", n); }, bad = (n, e) => { fail++; console.log("FAIL", n, e ? String(e.message || e) : ""); };
const run = async (n, sql, pat) => { try { await db.exec(sql); pat ? bad(n, "expected error") : ok(n); }
  catch (e) { await db.exec("ROLLBACK").catch(() => {}); pat && new RegExp(pat, "i").test(e.message) ? ok(n) : bad(n, e); } };
await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, email_confirmed_at timestamptz, banned_until timestamptz,
                           deleted_at timestamptz, is_anonymous boolean DEFAULT false, encrypted_password text, raw_app_meta_data jsonb DEFAULT '{}');
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;`);
await db.exec(rd("backend/migrations/001_initial_schema.sql"));
const pre = rd("docs/phase7b/live-integration/01_preflight_readonly.sql");
await run("preflight read-only queries run before 002", pre);
await db.exec(rd("docs/phase7b/proposed-migrations/002_member2_auth_rbac.sql"));
await run("post-migration read-only verification runs", rd("docs/phase7b/live-integration/02_post_migration_verify_readonly.sql"));
const tpl = rd("docs/phase7b/live-integration/03_bootstrap_first_admin.sql");
const fill = (email, name = "Test Admin", emp = "emp-001") => tpl.replace("<ADMIN_EMAIL>", email).replace("<ADMIN_FULL_NAME>", name).replace("<EMPLOYEE_ID_OR_EMPTY>", emp);
await run("placeholders not replaced -> refused", tpl, "placeholders were not replaced");
await run("no auth user -> refused", fill("admin@example.com"), "found 0");
await db.exec(`INSERT INTO auth.users (id, email) VALUES ('00000000-0000-4000-8000-0000000000b1','admin@example.com')`);
await run("unconfirmed email -> refused", fill("admin@example.com"), "not confirmed");
await db.exec(`UPDATE auth.users SET banned_until = now() + interval '1 day', email_confirmed_at = now()`);
await run("banned -> refused", fill("admin@example.com"), "banned");
await db.exec(`UPDATE auth.users SET banned_until = NULL`);
const pw0 = (await db.query(`SELECT count(*)::int c FROM auth.users`)).rows[0].c;
await run("bootstrap succeeds (email case-insensitive)", fill("  Admin@Example.com "));
const r = (await db.query(`SELECT ua.account_status, ua.email, ua.usn_or_employee_id, ar.role, ua.activated_by_account_id = ua.id AS self
  FROM public.user_accounts ua JOIN public.account_roles ar ON ar.account_id = ua.id`)).rows;
r.length === 1 && r[0].account_status === "active" && r[0].role === "admin" && r[0].email === "admin@example.com" && r[0].usn_or_employee_id === "EMP-001" && r[0].self
  ? ok("active admin account + role created") : bad("account state", JSON.stringify(r));
(await db.query(`SELECT count(*)::int c FROM public.rbac_audit_logs WHERE metadata->>'bootstrap'='true'`)).rows[0].c === 2 ? ok("2 audit rows") : bad("audit");
(await db.query(`SELECT count(*)::int c FROM auth.users`)).rows[0].c === pw0 ? ok("auth.users untouched") : bad("auth.users changed");
await run("second run refused (admin exists)", fill("admin@example.com"), "admin account already exists");
await db.exec(`INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ('00000000-0000-4000-8000-0000000000b2','other@example.com', now())`);
await run("second admin bootstrap refused", fill("other@example.com", "Other", ""), "admin account already exists");
await run("audit rows remain append-only", `DELETE FROM public.rbac_audit_logs`, "append-only");
// Admin functions accept the bootstrapped admin as actor.
const id = (await db.query(`SELECT id FROM public.user_accounts`)).rows[0].id;
await run("bootstrapped admin passes aiac_require_active_admin", `SELECT public.aiac_require_active_admin('${id}')`);
console.log(`RESULT: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
