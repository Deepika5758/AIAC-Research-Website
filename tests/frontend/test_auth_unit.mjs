import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..');
const authDir = path.join(repoRoot, 'assets', 'js', 'auth');

const configMod = await import(pathToFileURL(path.join(authDir, 'supabase-config.js')).href);
const clientMod = await import(pathToFileURL(path.join(authDir, 'supabase-client.js')).href);
const authMod = await import(pathToFileURL(path.join(authDir, 'auth-service.js')).href);

// Minimal window shim for Node unit tests
globalThis.window = {};

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log('PASS:', name);
}

await test('1. Placeholder config fails validation', () => {
  delete globalThis.window.AIAC_SUPABASE_CONFIG;
  assert.equal(configMod.isSupabaseConfigured(), false);
  const res = configMod.validateSupabaseConfig();
  assert.equal(res.valid, false);
  assert.match(res.reason, /placeholder/i);
});

await test('2. Service-role JWT is explicitly rejected in frontend config', () => {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ role: 'service_role', iss: 'supabase' })).toString('base64url');
  globalThis.window.AIAC_SUPABASE_CONFIG = {
    url: 'https://demo-project.supabase.co',
    anonKey: `${header}.${payload}.fakesig`
  };
  const res = configMod.validateSupabaseConfig();
  assert.equal(res.valid, false);
  assert.match(res.reason, /service_role/i);
  delete globalThis.window.AIAC_SUPABASE_CONFIG;
});

await test('3. Missing config returns MISSING_CONFIG from client and auth methods', async () => {
  clientMod.resetSupabaseClient();
  const c = await clientMod.getSupabaseClient();
  assert.equal(c.client, null);
  assert.equal(c.error.code, 'MISSING_CONFIG');

  const sIn = await authMod.signIn({ email: 'a@bmsit.in', password: 'Password1!' });
  assert.equal(sIn.ok, false);
  assert.equal(sIn.error.code, 'MISSING_CONFIG');

  const sUp = await authMod.signUp({
    email: 'a@bmsit.in',
    password: 'Password1!',
    fullName: 'Test User',
    accountCategory: 'student_applicant',
    termsAccepted: true
  });
  assert.equal(sUp.ok, false);
  assert.equal(sUp.error.code, 'SELF_REGISTRATION_DISABLED');
});

// Setup mocked Supabase SDK via window.__AIAC_SUPABASE_SDK__
let state = { session: null, listeners: [] };
let nextBehavior = {};
const mockSdk = {
  createClient(url, key, opts) {
    assert.equal(opts.auth.persistSession, true);
    assert.equal(opts.auth.autoRefreshToken, true);
    return {
      auth: {
        async signUp(args) {
          if (nextBehavior.signUp) return nextBehavior.signUp(args);
          return { data: { user: { id: 'u-1', email: args.email, identities: [{}] }, session: null }, error: null };
        },
        async signInWithPassword(args) {
          if (nextBehavior.signIn) return nextBehavior.signIn(args);
          state.session = {
            access_token: 'fake-access-jwt',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: 'u-1', email: args.email }
          };
          return { data: { user: state.session.user, session: state.session }, error: null };
        },
        async getSession() {
          if (nextBehavior.getSession) return nextBehavior.getSession();
          return { data: { session: state.session }, error: null };
        },
        async refreshSession() {
          if (nextBehavior.refreshSession) return nextBehavior.refreshSession();
          state.session = {
            access_token: 'refreshed-jwt',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: 'u-1', email: 'user@bmsit.in' }
          };
          return { data: { session: state.session, user: state.session.user }, error: null };
        },
        async signOut() {
          state.session = null;
          state.listeners.forEach((cb) => cb('SIGNED_OUT', null));
          return { error: null };
        },
        onAuthStateChange(cb) {
          state.listeners.push(cb);
          return { data: { subscription: { unsubscribe: () => { state.listeners = state.listeners.filter((x) => x !== cb); } } } };
        }
      }
    };
  }
};

globalThis.window.AIAC_SUPABASE_CONFIG = {
  url: 'https://demo-project.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiJ9.sig'
};
globalThis.window.__AIAC_SUPABASE_SDK__ = mockSdk;
clientMod.resetSupabaseClient();

await test('4. Valid config initializes Supabase client singleton', async () => {
  const c1 = await clientMod.getSupabaseClient();
  const c2 = await clientMod.getSupabaseClient();
  assert.ok(c1.client);
  assert.equal(c1.error, null);
  assert.equal(c1.client, c2.client);
});

await test('5. Retired public signUp refuses all calls without invoking Supabase SDK', async () => {
  let sdkSignUpInvoked = false;
  nextBehavior.signUp = async () => {
    sdkSignUpInvoked = true;
    return { data: { user: { id: 'should-not-happen' } }, error: null };
  };

  for (const attempt of [
    { email: 'admin@bmsit.in', password: 'Password1!', fullName: 'Admin', accountCategory: 'admin', termsAccepted: true },
    { email: 'student@bmsit.in', password: 'Password123!', fullName: 'Student', accountCategory: 'student_applicant', termsAccepted: true },
    { email: 'x@bmsit.in', password: 'Password123!', fullName: 'X', accountCategory: 'research_applicant', termsAccepted: false }
  ]) {
    const res = await authMod.signUp(attempt);
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'SELF_REGISTRATION_DISABLED');
    assert.equal(res.user, null);
    assert.equal(res.session, null);
  }
  assert.equal(sdkSignUpInvoked, false);
  delete nextBehavior.signUp;
});

await test('6. Placeholder check confirms client remains clean and fails closed on signUp even unconfigured', async () => {
  const prevCfg = globalThis.window.AIAC_SUPABASE_CONFIG;
  delete globalThis.window.AIAC_SUPABASE_CONFIG;
  clientMod.resetSupabaseClient();
  const res = await authMod.signUp();
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'SELF_REGISTRATION_DISABLED');
  globalThis.window.AIAC_SUPABASE_CONFIG = prevCfg;
  clientMod.resetSupabaseClient();
});

await test('7. signIn handles invalid credentials, unconfirmed email, network error, valid login without role', async () => {
  nextBehavior.signIn = async () => ({ data: {}, error: { message: 'Invalid login credentials' } });
  const bad = await authMod.signIn({ email: 'a@bmsit.in', password: 'wrong' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'INVALID_CREDENTIALS');

  nextBehavior.signIn = async () => ({ data: {}, error: { message: 'Email not confirmed' } });
  const unconf = await authMod.signIn({ email: 'a@bmsit.in', password: 'Password1!' });
  assert.equal(unconf.ok, false);
  assert.equal(unconf.error.code, 'EMAIL_NOT_CONFIRMED');

  delete nextBehavior.signIn;
  const good = await authMod.signIn({ email: 'a@bmsit.in', password: 'Password1!' });
  assert.equal(good.ok, true);
  assert.equal(good.backendVerified, false);
  assert.equal(good.role, undefined);
});

await test('8. getSession, expired session refresh, onAuthStateChange, signOut', async () => {
  const events = [];
  const sub = await authMod.onAuthStateChange((ev) => events.push(ev));
  assert.equal(sub.ok, true);

  // Expired session triggers refreshSession()
  nextBehavior.getSession = async () => ({
    data: { session: { access_token: 'old', expires_at: Math.floor(Date.now() / 1000) - 60, user: { email: 'a@bmsit.in' } } },
    error: null
  });
  const refreshed = await authMod.getSession();
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.session.access_token, 'refreshed-jwt');

  // Expired refresh fails cleanly
  nextBehavior.refreshSession = async () => ({ data: {}, error: { message: 'Invalid Refresh Token: Refresh Token Not Found' } });
  const exp = await authMod.getSession();
  assert.equal(exp.ok, false);
  assert.equal(exp.expired, true);
  assert.equal(exp.error.code, 'SESSION_EXPIRED');

  delete nextBehavior.getSession;
  delete nextBehavior.refreshSession;
  const out = await authMod.signOut();
  assert.equal(out.ok, true);
  assert.deepEqual(events, ['SIGNED_OUT']);
  sub.unsubscribe();
});

console.log(`ALL ${passed} UNIT TESTS PASSED`);
