/**
 * Phase 7B.6 unit tests: api-client.js + session-guard.js (Node 18+).
 * Mocked Supabase SDK and mocked fetch only; no network, no credentials.
 *
 *   node tests/frontend/test_api_client_unit.mjs
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const authDir = path.join(repoRoot, 'assets', 'js', 'auth');

const store = new Map();
const memoryStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  key: (i) => [...store.keys()][i],
  get length() { return store.size; }
};

const sdk = { session: null, refreshResult: null, refreshCalls: 0 };
globalThis.window = {
  AIAC_SUPABASE_CONFIG: { url: 'https://unit-test.supabase.co', anonKey: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.sig' },
  AIAC_API_BASE: 'http://api.test',
  localStorage: memoryStorage,
  sessionStorage: memoryStorage,
  __AIAC_SUPABASE_SDK__: {
    createClient() {
      return {
        auth: {
          async getSession() { return { data: { session: sdk.session }, error: null }; },
          async refreshSession() {
            sdk.refreshCalls++;
            if (sdk.refreshResult) { sdk.session = sdk.refreshResult; return { data: { session: sdk.session, user: sdk.session.user }, error: null }; }
            return { data: { session: null }, error: { message: 'Refresh Token Not Found', code: 'refresh_token_not_found' } };
          },
          async signOut() { sdk.session = null; return { error: null }; },
          onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; }
        }
      };
    }
  }
};

const api = await import(pathToFileURL(path.join(authDir, 'api-client.js')).href);
const guard = await import(pathToFileURL(path.join(authDir, 'session-guard.js')).href);

let calls = [];
let responder = null;
globalThis.fetch = async (url, init) => {
  calls.push({ url, init });
  return responder(url, init);
};
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const session = (token) => ({ access_token: token, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'u1', email: 'admin@bmsit.in' } });
const ADMIN = { user_id: '11111111-1111-4111-8111-111111111111', full_name: 'Asha Admin', email: 'admin@bmsit.in', role: 'admin', account_status: 'active', pod_scope: 'global', pods: [], permissions: [] };

let passed = 0;
async function test(name, fn) {
  calls = [];
  sdk.refreshCalls = 0;
  sdk.refreshResult = null;
  await fn();
  passed++;
  console.log('PASS:', name);
}

await test('1. Idempotency keys are RFC 4122 v4 and unique', () => {
  const a = api.newIdempotencyKey();
  const b = api.newIdempotencyKey();
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(a, b);
});

await test('2. buildQuery drops empty/"all" values and encodes the rest', () => {
  assert.equal(api.buildQuery({ page: 1, status: 'all', search: 'a b', role: '', x: null }), '?page=1&search=a+b');
  assert.equal(api.buildQuery({}), '');
});

await test('3. Bearer token comes from the SDK session; mutation sends Idempotency-Key', async () => {
  sdk.session = session('tok-1');
  responder = () => json(200, { ok: true });
  await api.apiRequest('/api/v1/x', { method: 'PATCH', body: { a: 1 }, idempotencyKey: 'key-1' });
  assert.equal(calls[0].url, 'http://api.test/api/v1/x');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer tok-1');
  assert.equal(calls[0].init.headers['Idempotency-Key'], 'key-1');
  assert.equal(calls[0].init.body, '{"a":1}');
  assert.equal(calls[0].init.credentials, 'omit');
});

await test('4. 401 refreshes once and retries with the SAME Idempotency-Key', async () => {
  sdk.session = session('old');
  sdk.refreshResult = session('new');
  responder = (_u, init) => init.headers.Authorization === 'Bearer old' ? json(401, { detail: { code: 'INVALID_TOKEN', message: 'x' } }) : json(200, { done: 1 });
  const res = await api.apiRequest('/api/v1/y', { method: 'POST', body: {}, idempotencyKey: 'same-key' });
  assert.deepEqual(res, { done: 1 });
  assert.equal(calls.length, 2);
  assert.equal(sdk.refreshCalls, 1);
  assert.equal(calls[1].init.headers['Idempotency-Key'], 'same-key');
});

await test('5. 401 with failed refresh -> SESSION_EXPIRED', async () => {
  sdk.session = session('dead');
  responder = () => json(401, { detail: { code: 'INVALID_TOKEN', message: 'x' } });
  await assert.rejects(api.apiRequest('/api/v1/z'), (e) => e.status === 401 && e.code === 'SESSION_EXPIRED');
});

await test('6. Network failure -> BACKEND_UNAVAILABLE (status 0)', async () => {
  sdk.session = session('tok');
  responder = () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(api.apiRequest('/api/v1/z'), (e) => e.status === 0 && e.code === 'BACKEND_UNAVAILABLE');
});

await test('7. Structured backend errors and 422 validation messages are surfaced', async () => {
  sdk.session = session('tok');
  responder = () => json(409, { detail: { code: 'LAST_ACTIVE_ADMIN', message: 'The last active administrator cannot be demoted.' } });
  await assert.rejects(api.apiRequest('/a'), (e) => e.code === 'LAST_ACTIVE_ADMIN' && /last active/.test(e.message));
  responder = () => json(422, { detail: [{ loc: ['body', 'rejection_reason'], msg: 'Value error, rejection_reason is required' }] });
  await assert.rejects(api.apiRequest('/a'), (e) => e.code === 'VALIDATION_ERROR' && e.message === 'rejection_reason: rejection_reason is required');
});

await test('8. No session -> NOT_SIGNED_IN without calling the backend', async () => {
  sdk.session = null;
  responder = () => json(200, {});
  await assert.rejects(api.apiRequest('/a'), (e) => e.code === 'NOT_SIGNED_IN');
  assert.equal(calls.length, 0);
});

await test('9. resolveAccess: active admin comes only from /auth/me', async () => {
  sdk.session = session('tok');
  responder = () => json(200, ADMIN);
  const r = await guard.resolveAccess();
  assert.equal(r.state, 'active');
  assert.equal(r.me.role, 'admin');
});

await test('10. resolveAccess: pending / disabled / unprovisioned / unknown role / backend down / signed out', async () => {
  sdk.session = session('tok');
  responder = () => json(200, { ...ADMIN, role: 'student', account_status: 'pending' });
  assert.equal((await guard.resolveAccess()).state, 'pending');
  responder = () => json(403, { detail: { code: 'ACCOUNT_DISABLED', message: 'x' } });
  let r = await guard.resolveAccess();
  assert.equal(r.state, 'denied');
  assert.equal(r.code, 'ACCOUNT_DISABLED');
  responder = () => json(403, { detail: { code: 'ACCOUNT_PROVISIONING_REQUIRED', message: 'x' } });
  r = await guard.resolveAccess();
  assert.equal(r.state, 'denied');
  assert.match(r.message, /no AIAC institutional account/);
  responder = () => json(200, { ...ADMIN, role: 'superuser' });
  assert.equal((await guard.resolveAccess()).state, 'denied');
  responder = () => { throw new TypeError('Failed to fetch'); };
  assert.equal((await guard.resolveAccess()).state, 'unavailable');
  sdk.session = null;
  assert.equal((await guard.resolveAccess()).state, 'signed_out');
});

await test('11. All five institutional roles are recognised; only admin maps to the Admin Portal', () => {
  assert.deepEqual(guard.INSTITUTIONAL_ROLES, ['admin', 'faculty', 'pod_lead', 'scholar', 'student']);
  assert.equal(guard.ROLE_HOME.admin, 'admin/index.html');
  ['faculty', 'pod_lead', 'scholar', 'student'].forEach((role) => assert.ok(!guard.ROLE_HOME[role].startsWith('admin/'), role));
});

await test('12. No tokens, roles or passwords are written to browser storage by the client', () => {
  const keys = [...store.keys()];
  assert.ok(keys.every((k) => !/token|role|password/i.test(k) || /^sb-/.test(k)), JSON.stringify(keys));
});

console.log(`ALL ${passed} API CLIENT / GUARD UNIT TESTS PASSED`);
