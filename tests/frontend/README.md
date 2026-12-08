# AIAC Frontend Verification Tests

Local, credential-free test scripts for Member 2 authentication, the Admin Portal and the
Phase 7B.6 frontend ↔ backend integration.

## Prerequisites

- **Unit tests:** Node.js 18+
- **Browser tests:** Python 3.9+ and Microsoft Edge, Google Chrome or Chromium
  (override detection with `AIAC_TEST_BROWSER=/path/to/browser`)

## Running the tests (repository root)

```bash
node tests/frontend/test_auth_unit.mjs            # Supabase config/client/auth-service (mocked SDK)
node tests/frontend/test_api_client_unit.mjs      # API client + session/role guard (mocked fetch/SDK)
python tests/frontend/run_browser_tests.py        # public navigation, login page, admin fail-closed
python tests/frontend/run_integration_tests.py    # Phase 7B.6 login/admin flows against a fake backend
```

## How the integration tests stay isolated

- `run_integration_tests.py` copies the static site into a temporary sandbox **without** the
  git-ignored `assets/js/auth/runtime-config.js`, so the real Supabase project is never used.
- Only the sandbox copies of `auth/login.html` and `admin/*.html` get the TEST-ONLY
  `tests/frontend/mock-env.js`, which provides a fake Supabase Auth SDK and an in-browser fake
  AIAC backend (state in localStorage). Real pages never reference it.
- All mutations (reviews, status changes, role/status/pod changes) hit the fake backend only.
  No real users, invitations, emails, roles or application decisions are touched.

## Covered scenarios (run_integration_tests.py)

Admin login, invalid credentials, session restoration, logout, unauthorized Admin page access
(Faculty / Pod Lead / Student / pending / suspended / unprovisioned), backend unavailable,
expired-token refresh and expiry, application listing / search / filters / empty state /
detail, review and status transitions (with Idempotency-Key and expected_status), mandatory
rejection reason, provisioning disabled state, User Management (self-protection, role change,
suspension reason, reactivation), pod assignment / removal, empty pod list, mobile layout.
