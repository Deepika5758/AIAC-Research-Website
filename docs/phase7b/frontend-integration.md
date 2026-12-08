# Phase 7B.6 — Real Frontend ↔ Backend Integration (Member 2)

The login page and the three Admin pages now use real Supabase Auth and the FastAPI backend.
No mock data is loaded at runtime.

## 1. Start (Windows PowerShell, from the repo root)

```powershell
# Terminal 1 — backend
cd backend
.\venv\Scripts\Activate.ps1
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# Terminal 2 — frontend config (PUBLIC values only, git-ignored) + static server
python scripts\generate_frontend_config.py          # writes assets/js/auth/runtime-config.js
python -m http.server 5500 --bind 127.0.0.1
```

Open **http://127.0.0.1:5500/auth/login.html**. The origin must be listed in
`ALLOWED_ORIGINS` in `backend/.env` (the default includes `http://127.0.0.1:5500`).

`runtime-config.js` contains only `SUPABASE_URL`, the anon/publishable `SUPABASE_KEY` and the
API base. The generator refuses a `service_role` / `sb_secret_` key. Do not commit it
(it is in `.gitignore`); `runtime-config.example.js` is the committed template.

## 2. Authentication and session behaviour

| Step | Behaviour |
|---|---|
| Sign-in | `supabase.auth.signInWithPassword` (no sign-up, no hardcoded users) |
| Authorization | `GET /api/v1/auth/me` with the access token. Role and status come **only** from this response, never from JWT metadata or storage. |
| Active Admin | redirected to `admin/index.html` |
| Active Faculty / Pod Lead / Scholar / Student | redirected to `pods.html`. There is no member portal yet. |
| Pending | stays on login: "pending administrator activation" |
| Suspended / inactive / unprovisioned / no role | signed out, with the reason shown |
| Backend unreachable | stays on login with "Verification unavailable" and a Retry button; Admin pages show a blocking panel and hide content |
| Restoration | login page and Admin pages re-verify the stored SDK session with `/auth/me` on every load |
| Refresh | SDK auto-refresh; on any API 401 the client refreshes once and retries with the **same** Idempotency-Key |
| Expiry | redirected to login with "session expired" |
| Logout | `supabase.auth.signOut()`, then redirect to the login page; other tabs follow via `SIGNED_OUT` |
| "Remember this browser session" | unchecked → the SDK session is kept in sessionStorage (ends with the tab) |

Every Admin page starts with `<html class="aiac-auth-pending">` (content hidden) and is only
revealed after `/auth/me` confirms an **active admin**. The backend still authorizes every call.

## 3. API usage per page

| Page | Endpoints |
|---|---|
| Dashboard | `GET /admin/applications?page_size=5` (summary + latest 5), `GET /admin/users?summary=true&page_size=1`, `GET /admin/pods` |
| Applications | `GET /admin/applications` (status / category / search / sort / page), `GET /admin/applications/{id}`, `POST …/review`, `PATCH …/status` (with `expected_status`), `GET …/provisioning`, `GET /admin/provisioning/config`; `POST …/provision` only if enabled |
| Users | `GET /admin/users` (role / status / search / sort / page, summary), `GET /admin/users/{id}`, `PATCH …/role`, `PATCH …/status`, `PUT`/`DELETE …/pod`, `GET /admin/pods` |

- All mutations send a fresh UUID `Idempotency-Key`, generated per confirmation dialog.
- Success toasts are shown only after a 2xx response.
- Backend error messages are shown exactly as returned, e.g. `LAST_ACTIVE_ADMIN` or `STALE_STATUS`.
- New backend endpoint: `GET /api/v1/admin/provisioning/config` → `{"provisioning_enabled": bool}`.
  It is Admin-only and does not expose the redirect URL. While `SUPABASE_INVITE_REDIRECT_URL` is
  empty, the **Provision Account** button stays disabled with an explanation.

## 4. Research pods (read-only investigation, 2026-12-08)

- `public.pods` in the Dev project has **0 rows**, as do `person_pods`, `people` and `projects`.
- `GET /api/v1/admin/pods` runs `pods.select(id, badge, name, number).order(number)`; this query is correct.
- The six pods on the public site come only from the static file `assets/js/pods-data.js`.
- The repository contains no pod seed SQL.
- **Coordination needed (Member 1):** seed `public.pods`. Until then the dashboard and User
  Management show an empty-pod state, and pod assignment is unavailable.

## 5. Manual browser test (Dev)

1. Open the login page and sign in with a wrong password. You should see "Invalid email address or password."
2. Sign in as the bootstrapped Admin. You should be redirected to the dashboard.
   - Expect real counts (2 applications, 1 account, 0 pods with the empty-state note).
3. Reload the dashboard: you should stay signed in. Open `auth/login.html`: it should show "Admin · Active" and a Continue button.
4. **Applications:**
   - Search, filter and open a record.
   - Check that the Provisioning section shows the disabled button and its note.
   - **Do not approve or reject real applications** unless you mean to. These decisions are final.
5. **Users:** open your own account. The role and status controls should be disabled ("your own account").
6. **Sign out:** you should land on the login page. Opening `admin/index.html` again should redirect to login.
7. **Backend down:** stop uvicorn and reload an Admin page. You should see the "Backend unavailable" panel and no data.

## 6. Tests

```bash
cd backend && .\venv\Scripts\python -m pytest -q          # backend
node tests/frontend/test_auth_unit.mjs
node tests/frontend/test_api_client_unit.mjs
python tests/frontend/run_browser_tests.py
python tests/frontend/run_integration_tests.py             # mocked SDK + fake backend
```

---

# Phase 7B.7C — Account Provisioning & Invitation Acceptance

## How it works

1. An Admin approves an application, then clicks **Provision Account…** and picks a role.
   The backend then:
   - creates an **unconfirmed** Supabase Auth user (no password, server-only `app_metadata` marker);
   - creates a **pending** institutional account with that role;
   - calls `invite_user_by_email(email, redirect_to=SUPABASE_INVITE_REDIRECT_URL)`.
2. **Pre-created users and invitations.** GoTrue's `/invite` only rejects an email whose
   identity is already **confirmed** (`email_exists`). An existing *unconfirmed* user, as created
   in step 1, is re-used and sent the invitation. This also makes **Resend** safe until the
   applicant accepts.
3. The applicant opens the email link. Supabase verifies it and redirects to
   `auth/accept-invite.html#access_token=…&type=invite`.
   - The SDK takes the session from the fragment and clears it from the address bar.
   - The applicant chooses a password (at least 10 characters, letters and digits), sent only to Supabase (`updateUser`).
4. The page checks `GET /api/v1/auth/me`. **Pending** accounts are signed out and told to wait for activation.
5. An Admin activates the account in **User Management** (pending → active) and assigns a pod.
   The member can then sign in at `auth/login.html`.

The page never shows a password form without a valid invitation link, and public sign-up stays disabled.

| Situation | Behaviour |
|---|---|
| Invitation email fails (rate limit, SMTP) | Account kept; invitation shown as **delivery failed** with the reason; **Retry Invitation Email** |
| Link expired or already used (`otp_expired`) | Accept page explains it; Admin uses **Resend Invitation** (no new user or account is created) |
| Resend after the applicant already accepted | Not a failure: "Invitation already accepted" (Supabase refuses confirmed identities) |
| Interrupted provisioning (`requested` / `auth_identity_created` / `account_created`) | **Retry Provisioning** resumes from the saved step |
| Duplicate account / foreign Auth identity | `needs_reconciliation` / `failed`; shown for manual review, never auto-retried |

## Configuration for local testing

1. **`backend/.env`** (edit locally; never commit):
   ```
   SUPABASE_INVITE_REDIRECT_URL=http://127.0.0.1:5500/auth/accept-invite.html
   ```
   - `http://` is accepted only for `localhost` / `127.0.0.1` when `ENVIRONMENT` is not `production`.
   - **Restart uvicorn** afterwards: `.env` is read only at startup.
2. **Supabase Dashboard → Authentication → URL Configuration**:
   - **Redirect URLs** → add `http://127.0.0.1:5500/auth/accept-invite.html`. Without it,
     Supabase silently falls back to the Site URL.
   - **Site URL**: `http://127.0.0.1:5500` for local demos (optional but recommended).
3. **Email delivery**:
   - Supabase's built-in email service only delivers to addresses of **members of your Supabase
     organization's team** and is heavily rate-limited (a few emails per hour). Either use a test
     applicant email that belongs to a team member, or configure custom SMTP under
     **Authentication → Emails → SMTP Settings**.
   - The invitation link lifetime is the email OTP expiry (**Authentication → Providers → Email**).
4. Admin UI: click **Refresh** on the Applications page (or reload) so the provisioning switch is re-read.

## Manual end-to-end test (dedicated test applicant)

Use a private/incognito window for the applicant, so the Admin session is not replaced.

1. Open `http://127.0.0.1:5500/application.html` and submit an application with a **dedicated test email you control** (see the email note above).
2. As Admin: **Applications** → open the test application.
   - Record a review, then shortlist or move to under review, then **Approve**.
   - Provisioning panel → **Provision Account…** → role **Student** → confirm.
   - Expect: "Provisioned · Invitation: sent". If delivery failed, the reason is shown → **Retry Invitation Email**.
3. **Users**: the new account appears as **Pending** with role Student.
4. In the private window, open the invitation email link. It should land on **Set Up Your Account** with the email shown.
   - Set a password. Expect: "pending activation by an AIAC Administrator".
5. As Admin: **Users** → open the account.
   - **Activate** it.
   - **Assign Pod…** → pick one of the 6 seeded pods.
   - Optionally **Change Role…**.
6. In the private window: **Member Login** with the test email and the new password.
   - Expect a redirect to `pods.html`; non-admin roles have no Admin access.
   - Opening `admin/index.html` should redirect back to login with "available to active Administrators only".
7. Negative checks:
   - Open the old invitation link again → "expired or has already been used".
   - **Resend Invitation** after acceptance → "Invitation already accepted".
   - Opening `accept-invite.html` directly → no password form.

**Cleanup (optional).** Deactivate the test account in User Management. Deleting the Auth user
is blocked while the institutional account references it (by design).
