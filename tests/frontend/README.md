# AIAC Frontend Verification Tests

Local, credential-free test scripts for Member 2 frontend authentication, application-first navigation, and Admin Portal UI modules.

## Prerequisites

- **Unit tests:** Node.js (v18+ with native ES module support)
- **Browser integration tests:** Python 3.9+ and Microsoft Edge, Google Chrome, or Chromium installed locally (override detection with `AIAC_TEST_BROWSER=/path/to/browser`)

## Running the Tests

From the repository root:

```bash
# 1. Run authentication config/client/service unit tests (mocked SDK, no network)
node tests/frontend/test_auth_unit.mjs

# 2. Run headless browser checks across public navigation, auth pages, and admin UI
python tests/frontend/run_browser_tests.py
```

Optional flags for `run_browser_tests.py`:

```bash
# Save headless captures to a custom directory outside the repository working tree
python tests/frontend/run_browser_tests.py --screenshots-dir /tmp/aiac-shots

# Serve over local HTTP instead of file:// (useful outside restricted sandboxes with CDN access)
python tests/frontend/run_browser_tests.py --http
```

## Test Scope & Limitations

- All tests run strictly against local HTML/CSS/JS modules and fictional mock fixtures (`assets/js/admin/admin-mock-data.js` and `window.__AIAC_SUPABASE_SDK__` test stubs).
- No real Supabase credentials, service-role keys, or live backend endpoints are used.
- Live Supabase Auth sign-in, FastAPI JWT verification (`GET /api/v1/auth/me`), PostgreSQL persistence, and RLS policies must be tested separately once shared Dev credentials and backend integration are connected.
