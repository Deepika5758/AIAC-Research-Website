# Phase 7A — Live Dev Schema Comparison (`AIAC-Research-Lab-Dev` vs. Migration `001_initial_schema.sql`)

**Document Type:** Read-Only Schema Audit & Comparison  
**Baseline Migration File:** `backend/migrations/001_initial_schema.sql` (708 lines, 13 tables)  
**Target Live Environment:** `AIAC-Research-Lab-Dev` (Supabase PostgreSQL)  
**Git Branch Inspected:** `member2-admin`  
**Status:** Live Dev schema **UNVERIFIED** — Migration `002` remains **unapproved and uncreated** until live verification completes.

---

## 1. Evidence Separation & Read-Only Access Limitation

Claims in this document fall into three distinct categories:

1. **Verified from existing migration file:** Definitions read directly from `backend/migrations/001_initial_schema.sql`.
2. **Observed in local project code:** Patterns read directly from `backend/app/*`, `backend/requirements.txt`, `backend/.env.example`, `assets/js/*`, and `application.html`.
3. **Unverified in live `AIAC-Research-Lab-Dev`:** Actual database objects, policies, grants, triggers, and Auth settings running on the shared Dev project.

Safe read-only inspection of live `AIAC-Research-Lab-Dev` could **not** be performed in this session because:
- `backend/.env` does not exist locally (`Test-Path backend\.env` returned `False`), and `.env` secrets must not be read or exposed.
- No `supabase` CLI, `psql`, `pg_dump`, or Supabase MCP tool is installed or connected in this workspace.
- Terminal execution runs without external Dev network access.

Every live Dev column in Section 2 is therefore marked **Unable to verify**. No live schema details are assumed or invented.

---

## 2. Schema Comparison Table

| Object Name | Verified Migration Definition (`001_initial_schema.sql`) | Live Dev Definition (`AIAC-Research-Lab-Dev`) | Status | Impact on Proposed Architecture |
| :--- | :--- | :--- | :--- | :--- |
| **`public.pods`** | 10 cols (`id` uuid PK, `slug`, `number` char(2), `badge`, `name`, `short_focus`, `description`, `icon_svg`, `completed_milestones`, timestamps); unique `slug`, `number`, `badge`; `updated_at` trigger; RLS enabled (`anon` SELECT, `admin`/`faculty` writes). | Not queried | **Unable to verify** | Referenced by `person_pods.pod_id`, `projects.pod_id`, and proposed `student_applications.target_pod_id`. |
| **`public.milestone_definitions`** | `stage_index` smallint PK (`1..5`), `percentage` (`20..100`), `stage`, `description`; RLS enabled (`anon` SELECT, `admin`/`faculty` writes). | Not queried | **Unable to verify** | Pod Lead milestone rules depend on `pods` and `person_pods`. |
| **`public.resources`** | `id` uuid PK, `name`, `url` (unique, `https?://`), `domain`, `logo_url`, timestamps + trigger; RLS enabled. | Not queried | **Unable to verify** | Scoped pod resource editing requires confirming live RLS policies. |
| **`public.pod_resources`** | Composite PK `(pod_id, resource_id)` → `pods`/`resources`; rank/order checks; index `idx_pod_resources_resource_id`; RLS enabled. | Not queried | **Unable to verify** | Depends on pod-scoping rules for `faculty` and `pod_lead`. |
| **`public.people`** | 12 cols (`id` uuid PK, `slug` unique, `name`, `category`, `affiliation`, `assigned_pod_label`, `interests`, `bio`, `github_url`, `links`, timestamps); trigger `trg_people_set_updated_at`; RLS enabled (`anon` SELECT `true`, `admin`/`faculty` writes). Marked public directory only, zero private PII. | Not queried | **Unable to verify** | **Confirmed kept public directory only.** `user_accounts.person_id` and `person_pods.person_id` reference `people.id`. Must confirm live Dev has not already added private columns. |
| **`public.person_roles`** | `id` uuid PK, `person_id` FK → `people(id)`, `role_type` (`CHECK IN ('leadership','council_lead','pod_anchor','researcher')`), `role_title`, `is_primary`, `created_at`; unique `(person_id, role_type, role_title)` & partial unique `(person_id) WHERE is_primary = true`; RLS enabled (`anon` SELECT `true`). | Not queried | **Unable to verify** | **Confirmed kept for directory roles only.** Separate `account_roles` table proposed for RBAC. |
| **`public.person_pods`** | Composite PK `(person_id, pod_id, assignment_role)` → `people(id)` & `pods(id)`; `assignment_role` (`CHECK IN ('oversight','council_liaison','pod_anchor','researcher')`); index `idx_person_pods_pod_id`; RLS enabled. | Not queried | **Unable to verify** | Existing `assignment_role` constraint must stay unchanged. Non-PII check of live `assignment_role` usage is required before finalizing pod-scope mapping. |
| **`public.councils`** | `id` uuid PK, `slug` & `council_name` unique, `lead_person_id` FK → `people(id)`, `primary_pod_id` FK → `pods(id)`, `assigned_pod_label`, `mandate`, `interests`, timestamps + trigger; RLS enabled. | Not queried | **Unable to verify** | Helps clarify `council_liaison` semantics when reviewed with Member 1. |
| **`public.projects`** | `id` uuid PK, `slug` unique, `title`, `pod_id` FK → `pods(id) ON DELETE RESTRICT`, `status` (`CHECK IN ('Proposed','Active','Validating','Completed','Published')`), `objective`, `tech_stack`, `cycle`, URLs, timestamps + trigger; RLS enabled. | Not queried | **Unable to verify** | `Proposed` status already exists for Pod Lead project proposals; live RLS still grants global `faculty` writes in `001`. |
| **`public.outputs`** | `id` uuid PK, `slug` unique, `project_id` FK → `projects(id)`, `type` (7-value check), `title`, `authors_display`, `display_date`, `published_date`, `status` (unconstrained `text`), `summary`, URLs, timestamps + trigger; RLS enabled. | Not queried | **Unable to verify** | Output publication workflow requires confirming live `outputs.status` values and policies. |
| **`public.output_authors`** | Composite PK `(output_id, person_id)` → `outputs`/`people`; unique `(output_id, author_order)`; RLS enabled. | Not queried | **Unable to verify** | Ties authorship to `people.id`; draft ownership rules depend on whether `scholar` accounts link `person_id`. |
| **`public.updates`** | `id` uuid PK, `slug` unique, `display_date`, `published_date`, `category` (6-value check), `title`, `description`, `pod_id` FK → `pods(id)`, `tag`, timestamps + trigger; RLS enabled. | Not queried | **Unable to verify** | Live RLS in `001` grants global `faculty` writes. |
| **`public.student_applications`** | 18 cols (`id` uuid PK, `application_ref` unique, `intake_cycle`, `full_name`, `usn`, `college_email`, `phone`, `college`, `program`, `study_year`, `github_url`, `research_interest`, `experience`, `motivation`, `weekly_hours`, `evaluation_acknowledged`, `submitted_at`, `updated_at`); unique `(intake_cycle, usn)` & `(intake_cycle, college_email)`; trigger; RLS enabled (`PUBLIC`/`anon` revoked; `admin`/`faculty` SELECT/UPDATE/DELETE; INSERT via `service_role`). | Not queried | **Unable to verify** | `001` lacks `status`, review/decision fields, `target_pod_id`, and `account_id`. Must verify whether live Dev added any of these before creating Migration `002`. |
| **`public.set_updated_at()`** | Trigger function (`plpgsql`, `SET search_path = ''`, sets `NEW.updated_at = pg_catalog.now()`). | Not queried | **Unable to verify** | Proposed for reuse by `user_accounts`, `account_roles`, and `auth_sync_outbox`. |
| **New Auth/RBAC tables (`user_accounts`, `account_roles`, `rbac_audit_logs`, `auth_sync_outbox`)** | **Not present** in `001_initial_schema.sql`. | Not queried | **Unable to verify** | Must verify no conflicting tables (`users`, `profiles`, `user_roles`, etc.) were created directly on Dev. |
| **Supabase `auth.users` & JWT signing config** | External `auth` schema; `001` RLS reads `auth.jwt() -> 'app_metadata' ->> 'role'`. | Not queried | **Unable to verify** | Must confirm email verification setting, JWT expiry, signing algorithm/JWKS URL, and any Auth hooks on Dev. |

---

## 3. Observations From Local Project Code

Inspection of local code (outside `001_initial_schema.sql`) identified four integration points:

1. **CORS `PATCH` gap (`backend/app/main.py`, line 27):** `CORSMiddleware` allows `["GET", "POST", "PUT", "DELETE", "OPTIONS"]` and omits `"PATCH"`. This blocks browser preflight requests for `PATCH` admin endpoints until coordinated with Member 1.
2. **Singleton Supabase clients (`backend/app/database/connection.py`):** `_supabase_client` and `_admin_supabase_client` are module-level singletons. Auth verification must never call per-user session mutation methods on the shared singleton.
3. **JWT configuration absent (`backend/app/core/config.py`, `backend/.env.example`, `backend/requirements.txt`):** No `PyJWT`/`cryptography` package, no JWKS URL, and no signing algorithm configuration exist in the repository yet.
4. **Public application submission (`backend/app/services/application_service.py`, `application.html`):** Inserts into `student_applications` without `status` or `target_pod_id` (`application.html` uses free-text `researchInterest`). Proposed `student_applications` additions must default `status = 'pending'` and leave new foreign keys nullable so existing intake submissions keep working.

---

## 4. Structured Live Dev Verification Checklist (Required Before Migration `002`)

Member 1 (or a reviewed read-only Dev inspection session) must capture and compare all eight schema dimensions below (metadata only; zero personal data):

| # | Schema Dimension | Read-Only Inspection Query / Source | Comparison Goal Against `001_initial_schema.sql` |
| :--- | :--- | :--- | :--- |
| 1 | **Tables and columns** | `information_schema.tables` and `information_schema.columns` for `table_schema = 'public'` (names, data types, `is_nullable`, `column_default`). | Confirm exact column parity across all 13 tables and verify no unlisted tables exist. |
| 2 | **Foreign keys** | `information_schema.table_constraints` (`FOREIGN KEY`) + `referential_constraints` (`delete_rule`, `update_rule`). | Verify `ON DELETE` rules on `people`, `person_roles`, `person_pods`, `projects`, `outputs`. |
| 3 | **Constraints** | `pg_constraint` joined to `pg_class` (`contype IN ('p','u','c')` with `pg_get_constraintdef(oid)`). | Verify `CHECK` enums on `person_roles`, `person_pods`, `projects`, `student_applications` match `001`. |
| 4 | **Indexes** | `pg_indexes` where `schemaname = 'public'` (`indexname`, `indexdef`). | Confirm partial unique indexes (`uq_person_roles_one_primary`, etc.) match `001`. |
| 5 | **Triggers and functions** | `pg_trigger` (`tgname`, `pg_get_triggerdef(oid)`) and `pg_proc` (`proname`, `prosecdef`, `proconfig`) in `public` (plus any custom triggers on `auth.users`). | Confirm `set_updated_at()` triggers exist and check if any `auth.users` signup hook already exists. |
| 6 | **RLS enabled status** | `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r';` | Confirm RLS is enabled (`relrowsecurity = true`) on all 13 tables. |
| 7 | **RLS policies** | `SELECT tablename, policyname, permissive, roles, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname;` | Verify exact policy expressions (especially `app_metadata.role` checks on `student_applications`, `pods`, `projects`, `outputs`). |
| 8 | **PostgreSQL grants** | `information_schema.role_table_grants` and `information_schema.column_privileges` for `PUBLIC`, `anon`, `authenticated`, `service_role`. | Verify `anon` has zero privileges on `student_applications` and only `SELECT` on showcase tables. |

**Gate:** Migration `002` must not be created or executed until every item in this checklist is reconciled against `AIAC-Research-Lab-Dev`.
