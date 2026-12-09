/**
 * TEST-ONLY mock environment for the Phase 7B.6 browser integration tests.
 *
 * Injected ONLY into a temporary sandbox copy of the site built by
 * run_integration_tests.py - it is never referenced by real pages.
 * Provides a fake Supabase Auth SDK and a fake in-browser AIAC backend
 * (state kept in localStorage so it survives page navigations).
 *
 * The scenario is read from window.name (set as the iframe name by the test
 * runner); with no scenario this file does nothing.
 */
(function () {
  'use strict';
  var scenario;
  try { scenario = JSON.parse(window.name || '{}'); } catch (_e) { scenario = {}; }
  if (!scenario || !scenario.mock) return;

  var API = 'http://api.test';
  var LS = window.localStorage;
  var now = function () { return new Date().toISOString(); };
  var uid = function (n) { return '00000000-0000-4000-8000-' + String(n).padStart(12, '0'); };

  // ------------------------------------------------------------- Fixtures
  var ACCOUNTS = {
    'admin@bmsit.in': { user_id: uid(1), full_name: 'Asha Admin', role: 'admin', account_status: 'active' },
    'admin2@bmsit.in': { user_id: uid(2), full_name: 'Bharath Admin', role: 'admin', account_status: 'active' },
    'faculty@bmsit.in': { user_id: uid(3), full_name: 'Farah Faculty', role: 'faculty', account_status: 'active' },
    'lead@bmsit.in': { user_id: uid(4), full_name: 'Lokesh Lead', role: 'pod_lead', account_status: 'active' },
    'scholar@bmsit.in': { user_id: uid(5), full_name: 'Sana Scholar', role: 'scholar', account_status: 'active' },
    'student@bmsit.in': { user_id: uid(6), full_name: 'Sid Student', role: 'student', account_status: 'active' },
    'pending@bmsit.in': { user_id: uid(7), full_name: 'Pavan Pending', role: 'student', account_status: 'pending' },
    'suspended@bmsit.in': { user_id: uid(8), full_name: 'Suma Suspended', role: 'student', account_status: 'suspended' }
  };
  function app(n, ref, name, status, extra) {
    return Object.assign({
      application_id: uid(100 + n), application_ref: ref, intake_cycle: '2026.1', full_name: name,
      college_email: name.toLowerCase().replace(/[^a-z]+/g, '.') + '@bmsit.in', usn: '1BY23CS' + String(n).padStart(3, '0'),
      program: 'B.E. CSE', study_year: '3rd Year', research_interest: 'Indic NLP', application_category: 'student_applicant',
      status: status, target_pod_id: null, account_id: null, provisioning_status: 'not_requested',
      review_recommendation: null, review_notes: null, reviewed_at: null, rejection_reason: null,
      submitted_at: '2026-11-0' + n + 'T10:00:00Z', decided_at: null,
      phone: '9000000000', college: 'BMSIT&M', github_url: 'https://github.com/example', experience: 'Python',
      motivation: 'Research', weekly_hours: '10-15', evaluation_acknowledged: true, status_updated_at: null,
      reviewed_by_account_id: null, decided_by_account_id: null, decision_notes: null, updated_at: '2026-11-01T10:00:00Z',
      reviews: []
    }, extra || {});
  }
  function freshDb() {
    var users = Object.keys(ACCOUNTS).map(function (email, i) {
      var a = ACCOUNTS[email];
      return { user_id: a.user_id, full_name: a.full_name, email: email, usn_or_employee_id: 'EMP' + i, department: 'Department of CSE',
        account_category: 'institutional', account_status: a.account_status, role: a.role, assigned_pod: null,
        created_at: '2026-10-0' + (i + 1) + 'T09:00:00Z', activated_at: null, updated_at: null, linked_directory_profile: false };
    });
    return {
      apps: [
        app(1, 'AIAC-2026-0001', 'Kavya Submitted', 'submitted'),
        app(2, 'AIAC-2026-0002', 'Rohan Review', 'under_review'),
        app(3, 'AIAC-2026-0003', 'Diya Approved', 'approved', { decided_at: '2026-11-05T10:00:00Z' })
      ],
      users: users,
      pods: scenario.pods ? [
        { pod_id: uid(900), badge: 'POD 01', name: 'Regional NLP', number: '01' },
        { pod_id: uid(901), badge: 'POD 02', name: 'Edge AI', number: '02' }
      ] : [],
      idem: {},
      log: []
    };
  }
  function db() {
    var raw = LS.getItem('__mock_db');
    if (!raw) { var d = freshDb(); LS.setItem('__mock_db', JSON.stringify(d)); return d; }
    return JSON.parse(raw);
  }
  function save(d) { LS.setItem('__mock_db', JSON.stringify(d)); }

  // ------------------------------------------------------------- Fake SDK
  window.AIAC_SUPABASE_CONFIG = { url: 'https://mock-project.supabase.co', anonKey: 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.mock' };
  window.AIAC_API_BASE = API;
  var listeners = [];
  function getSession() { var raw = LS.getItem('__mock_session'); return raw ? JSON.parse(raw) : null; }
  function setSession(s) { if (s) LS.setItem('__mock_session', JSON.stringify(s)); else LS.removeItem('__mock_session'); }
  function makeSession(email, gen) {
    return { access_token: 'mock.' + email + '.' + (gen || 1), refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'auth-' + email, email: email } };
  }
  window.__AIAC_SUPABASE_SDK__ = {
    createClient: function () {
      // Simulates detectSessionInUrl: an invitation redirect carries the session in the fragment.
      var frag = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
      if (frag.get('access_token')) {
        var tok = frag.get('access_token');
        var em = tok.split('.').slice(1, -1).join('.');
        setSession({ access_token: tok, refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'auth-' + em, email: em } });
        window.history.replaceState(null, '', window.location.pathname);
      }
      return { auth: {
        updateUser: async function (attrs) {
          if (!getSession()) return { data: {}, error: { message: 'Auth session missing!', code: 'session_not_found' } };
          if (scenario.weakPasswordRejected) return { data: {}, error: { message: 'Password should be at least 12 characters.', code: 'weak_password' } };
          LS.setItem('__mock_password_set', String(!!(attrs && attrs.password)));
          return { data: { user: getSession().user }, error: null };
        },
        signInWithPassword: async function (c) {
          if (c.password !== 'GoodPass1!') return { data: {}, error: { message: 'Invalid login credentials', code: 'invalid_credentials' } };
          var s = makeSession(c.email, 1);
          setSession(s);
          listeners.forEach(function (cb) { cb('SIGNED_IN', s); });
          return { data: { session: s, user: s.user }, error: null };
        },
        getSession: async function () { return { data: { session: getSession() }, error: null }; },
        refreshSession: async function () {
          var s = getSession();
          if (!s || scenario.refreshFails) return { data: { session: null }, error: { message: 'Refresh Token Not Found', code: 'refresh_token_not_found' } };
          var email = s.user.email;
          var n = makeSession(email, 2);
          setSession(n);
          return { data: { session: n, user: n.user }, error: null };
        },
        signOut: async function () {
          setSession(null);
          listeners.forEach(function (cb) { cb('SIGNED_OUT', null); });
          return { error: null };
        },
        onAuthStateChange: function (cb) { listeners.push(cb); return { data: { subscription: { unsubscribe: function () {} } } }; }
      } };
    }
  };

  // --------------------------------------------------------- Fake backend
  function reply(status, body) {
    return Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status: status, headers: { 'Content-Type': 'application/json' } }));
  }
  function err(status, code, message) { return reply(status, { detail: { code: code, message: message || code } }); }
  function listItem(a) {
    var o = {};
    ['application_id', 'application_ref', 'intake_cycle', 'full_name', 'college_email', 'usn', 'program', 'study_year', 'research_interest',
      'application_category', 'status', 'target_pod_id', 'account_id', 'provisioning_status', 'review_recommendation', 'review_notes',
      'reviewed_at', 'rejection_reason', 'submitted_at', 'decided_at'].forEach(function (k) { o[k] = a[k]; });
    return o;
  }
  var TRANSITIONS = { submitted: ['under_review'], under_review: ['shortlisted', 'approved', 'rejected'], shortlisted: ['approved', 'rejected'] };
  var USER_TRANSITIONS = { pending: ['active', 'inactive'], active: ['suspended', 'inactive'], suspended: ['active', 'inactive'], inactive: ['active'] };

  function handle(url, init) {
    var u = new URL(url);
    var method = (init.method || 'GET').toUpperCase();
    var headers = init.headers || {};
    var body = init.body ? JSON.parse(init.body) : null;
    var d = db();
    d.log.push({ method: method, path: u.pathname, idem: headers['Idempotency-Key'] || null, auth: !!headers.Authorization, body: body });
    save(d);

    if (scenario.backendDown) return Promise.reject(new TypeError('Failed to fetch'));
    var token = String(headers.Authorization || '').replace(/^Bearer /, '');
    if (!token) return err(401, 'INVALID_TOKEN');
    if (scenario.expireTokenGen1 && /\.1$/.test(token)) return err(401, 'INVALID_TOKEN');
    var email = token.split('.').slice(1, -1).join('.');
    var me = d.users.find(function (x) { return x.email === email; });
    if (!me) return err(403, 'ACCOUNT_PROVISIONING_REQUIRED');
    if (me.account_status === 'suspended' || me.account_status === 'inactive') return err(403, 'ACCOUNT_DISABLED');
    var p = u.pathname;

    if (p === '/api/v1/auth/me' && method === 'GET') {
      var ap = me.assigned_pod ? {
        pod_id: me.assigned_pod.pod_id,
        pod_badge: me.assigned_pod.pod_badge || me.assigned_pod.badge || null,
        pod_name: me.assigned_pod.pod_name || me.assigned_pod.name || null
      } : null;
      return reply(200, { user_id: me.user_id, person_id: null, full_name: me.full_name, email: me.email, usn_or_employee_id: me.usn_or_employee_id,
        department: me.department, account_category: me.account_category, account_status: me.account_status, role: me.role,
        pod_scope: me.role === 'admin' ? 'global' : (ap ? 'assigned' : 'none'), pods: [], assigned_pod: ap, permissions: [] });
    }
    if (me.account_status !== 'active') return err(403, 'ACCOUNT_PENDING');
    if (p === '/api/v1/auth/me' && method === 'PATCH') {
      // Mirrors the backend allowlist: only `department`, own account only.
      if (scenario.profileWriteFails) return err(503, 'AUTH_UNAVAILABLE', 'Profile service is temporarily unavailable.');
      if (!body || typeof body !== 'object' || Object.keys(body).some(function (k) { return k !== 'department'; })) {
        return err(422, 'PROFILE_FIELD_NOT_EDITABLE', 'Only these profile fields can be edited: department.');
      }
      me.department = body.department;
      save(d);
      return handle(url, { headers: init.headers });
    }
    if (me.role !== 'admin') return err(403, 'INSUFFICIENT_ROLE', 'Insufficient role.');

    function idem(action, target, result) {
      var key = headers['Idempotency-Key'];
      if (!key) return null;
      if (d.idem[key]) return d.idem[key].action === action + target ? Object.assign({}, d.idem[key].result, { replayed: true }) : 'REUSED';
      if (result) { d.idem[key] = { action: action + target, result: result }; }
      return null;
    }

    if (p === '/api/v1/admin/provisioning/config') return reply(200, { provisioning_enabled: !!scenario.provisioningEnabled });
    if (p === '/api/v1/admin/pods') return reply(200, { items: d.pods });

    var m;
    if (p === '/api/v1/admin/applications' && method === 'GET') {
      var q = u.searchParams;
      var items = d.apps.filter(function (a) {
        if (q.get('status') && a.status !== q.get('status')) return false;
        if (q.get('category') && a.application_category !== q.get('category')) return false;
        var s = (q.get('search') || '').toLowerCase();
        return !s || (a.full_name + a.college_email + a.application_ref + a.usn).toLowerCase().indexOf(s) !== -1;
      });
      if ((q.get('sort') || 'date_desc') === 'name_asc') items.sort(function (a, b) { return a.full_name.localeCompare(b.full_name); });
      else items.sort(function (a, b) { return b.submitted_at.localeCompare(a.submitted_at); });
      var page = +(q.get('page') || 1), size = +(q.get('page_size') || 20);
      var summary = { total: d.apps.length, submitted: 0, under_review: 0, shortlisted: 0, approved: 0, rejected: 0 };
      d.apps.forEach(function (a) { summary[a.status]++; });
      return reply(200, { items: items.slice((page - 1) * size, page * size).map(listItem), total: items.length, page: page, page_size: size, summary: summary, scope: 'global' });
    }
    if ((m = p.match(/^\/api\/v1\/admin\/applications\/([^/]+)(\/[a-z]+)?$/))) {
      var a = d.apps.find(function (x) { return x.application_id === m[1]; });
      if (!a) return err(404, 'APPLICATION_NOT_FOUND');
      var sub = m[2] || '';
      if (!sub && method === 'GET') return reply(200, Object.assign({}, a, { provisioning: { status: a.provisioning_status, invitation_status: null } }));
      if (sub === '/provisioning' && method === 'GET') return reply(200, { application_id: a.application_id, provisioning_status: a.provisioning_status,
        requested_role: a.requested_role || null, invitation_status: a.invitation_status || null, invitation_attempt_count: a.invites || 0, attempt_count: 0,
        last_error_code: a.last_error_code || null });
      if (sub === '/provision' && method === 'POST') {
        if (!scenario.provisioningEnabled) return err(503, 'PROVISIONING_NOT_CONFIGURED', 'Account provisioning is not configured on this server.');
        if (a.status !== 'approved') return err(409, 'APPLICATION_NOT_APPROVED');
        if (a.requested_role && a.requested_role !== body.role) return err(409, 'PROVISIONING_ROLE_MISMATCH');
        var resend = !!body.resend_invitation, first = a.provisioning_status !== 'completed';
        a.requested_role = body.role;
        a.provisioning_status = 'completed';
        a.account_id = a.account_id || uid(700);
        if (first || resend || a.invitation_status !== 'sent') {
          a.invites = (a.invites || 0) + 1;
          if (scenario.inviteFails) { a.invitation_status = 'failed'; a.last_error_code = 'AUTH_RATE_LIMITED'; }
          else { a.invitation_status = 'sent'; a.last_error_code = null; }
        }
        save(d);
        return reply(200, { message: a.invitation_status === 'sent' ? (first ? 'Account created (pending activation) and invitation sent.' : 'Invitation re-sent.')
          : 'Account created (pending activation); invitation delivery FAILED - retry with resend_invitation.',
          application_id: a.application_id, provisioning_status: 'completed', requested_role: a.requested_role, account_id: a.account_id,
          invitation_status: a.invitation_status, invitation_attempt_count: a.invites, attempt_count: 1, last_error_code: a.last_error_code || null });
      }
      if (sub === '/review' && method === 'POST') {
        var rep = idem('review', a.application_id);
        if (rep === 'REUSED') return err(409, 'IDEMPOTENCY_KEY_REUSED');
        if (rep) return reply(200, rep);
        if (a.status === 'approved' || a.status === 'rejected') return err(409, 'APPLICATION_FINALIZED');
        if (!body || !body.review_notes || body.review_notes.length < 5) return reply(422, { detail: [{ loc: ['body', 'review_notes'], msg: 'too short' }] });
        var prev = a.status;
        if (a.status === 'submitted') a.status = 'under_review';
        a.review_recommendation = body.recommendation; a.review_notes = body.review_notes; a.reviewed_at = now();
        a.reviews.push({ review_id: uid(500 + a.reviews.length), reviewer_account_id: me.user_id, reviewer_role: 'admin', recommendation: body.recommendation, notes: body.review_notes, created_at: now() });
        var result = { message: 'Review recorded.', application_id: a.application_id, review_id: uid(500), status: a.status, previous_status: prev, review_recommendation: body.recommendation, reviewed_at: now(), replayed: false };
        idem('review', a.application_id, result); save(d);
        return reply(200, result);
      }
      if (sub === '/status' && method === 'PATCH') {
        var rep2 = idem('status', a.application_id);
        if (rep2 === 'REUSED') return err(409, 'IDEMPOTENCY_KEY_REUSED');
        if (rep2) return reply(200, rep2);
        if (a.status === 'approved' || a.status === 'rejected') return err(409, 'APPLICATION_FINALIZED');
        if (body.expected_status && body.expected_status !== a.status) return err(409, 'STALE_STATUS', 'The application status changed; reload and try again.');
        if ((TRANSITIONS[a.status] || []).indexOf(body.status) === -1) return err(409, 'INVALID_TRANSITION');
        if (body.status === 'rejected' && (!body.rejection_reason || body.rejection_reason.length < 5)) return reply(422, { detail: [{ loc: ['body'], msg: 'Value error, rejection_reason is required when rejecting an application.' }] });
        var prev2 = a.status;
        a.status = body.status;
        if (body.status === 'approved' || body.status === 'rejected') { a.decided_at = now(); a.decision_notes = body.decision_notes || null; }
        if (body.status === 'rejected') a.rejection_reason = body.rejection_reason;
        var result2 = { message: 'Application status updated.', application_id: a.application_id, status: a.status, previous_status: prev2, decided_at: a.decided_at, account_id: null, provisioning_status: a.provisioning_status, replayed: false };
        idem('status', a.application_id, result2); save(d);
        return reply(200, result2);
      }
    }

    if (p === '/api/v1/admin/users' && method === 'GET') {
      var uq = u.searchParams;
      var users = d.users.filter(function (x) {
        if (uq.get('role') && x.role !== uq.get('role')) return false;
        if (uq.get('status') && x.account_status !== uq.get('status')) return false;
        var s2 = (uq.get('search') || '').toLowerCase();
        return !s2 || (x.full_name + x.email).toLowerCase().indexOf(s2) !== -1;
      });
      var up = +(uq.get('page') || 1), us = +(uq.get('page_size') || 20);
      var res = { items: users.slice((up - 1) * us, up * us), total: users.length, page: up, page_size: us, summary: null };
      if (uq.get('summary') === 'true') {
        res.summary = { total: d.users.length, pending: 0, active: 0, inactive: 0, suspended: 0 };
        d.users.forEach(function (x) { res.summary[x.account_status]++; });
      }
      return reply(200, res);
    }
    if ((m = p.match(/^\/api\/v1\/admin\/users\/([^/]+)(\/[a-z]+)?$/))) {
      var t = d.users.find(function (x) { return x.user_id === m[1]; });
      if (!t) return err(404, 'ACCOUNT_NOT_FOUND');
      var us2 = m[2] || '';
      if (!us2 && method === 'GET') return reply(200, t);
      var key = us2 + method;
      var rp = idem(key, t.user_id);
      if (rp === 'REUSED') return err(409, 'IDEMPOTENCY_KEY_REUSED');
      if (rp) return reply(200, rp);
      var activeAdmins = d.users.filter(function (x) { return x.role === 'admin' && x.account_status === 'active'; }).length;
      var r;
      if (us2 === '/role' && method === 'PATCH') {
        if (t.user_id === me.user_id) return err(409, 'SELF_MODIFICATION_NOT_ALLOWED', 'Administrators cannot change their own role or status.');
        if (body.role === 'admin') return err(403, 'ADMIN_ASSIGNMENT_NOT_PERMITTED');
        if (t.role === body.role) return err(409, 'ROLE_UNCHANGED', 'The account already has this role.');
        if (t.role === 'admin' && t.account_status === 'active' && activeAdmins <= 1) return err(409, 'LAST_ACTIVE_ADMIN', 'The last active administrator cannot be demoted, suspended or deactivated.');
        var pr = t.role; t.role = body.role;
        r = { message: 'Role updated.', user_id: t.user_id, role: t.role, previous_role: pr, replayed: false };
      } else if (us2 === '/status' && method === 'PATCH') {
        if (t.user_id === me.user_id) return err(409, 'SELF_MODIFICATION_NOT_ALLOWED', 'Administrators cannot change their own role or status.');
        if ((body.status === 'suspended' || body.status === 'inactive') && (!body.reason || body.reason.length < 5)) return err(422, 'REASON_REQUIRED', 'A reason (5-300 characters) is required.');
        if ((USER_TRANSITIONS[t.account_status] || []).indexOf(body.status) === -1) return err(409, 'INVALID_STATUS_TRANSITION');
        if (t.role === 'admin' && t.account_status === 'active' && activeAdmins <= 1) return err(409, 'LAST_ACTIVE_ADMIN', 'The last active administrator cannot be demoted, suspended or deactivated.');
        var ps = t.account_status; t.account_status = body.status;
        r = { message: 'Account status updated.', user_id: t.user_id, account_status: t.account_status, previous_status: ps, replayed: false };
      } else if (us2 === '/pod' && (method === 'PUT' || method === 'DELETE')) {
        var prevPod = t.assigned_pod ? t.assigned_pod.pod_id : null;
        if (method === 'DELETE') {
          if (!t.assigned_pod) return err(409, 'NO_POD_ASSIGNMENT');
          t.assigned_pod = null;
        } else {
          var pod = d.pods.find(function (x) { return x.pod_id === body.pod_id; });
          if (!pod) return err(422, 'INVALID_POD', 'Unknown pod.');
          if (prevPod === pod.pod_id) return err(409, 'POD_ALREADY_ASSIGNED');
          t.assigned_pod = { pod_id: pod.pod_id, pod_badge: pod.badge, pod_name: pod.name, assigned_at: now() };
        }
        r = { message: method === 'DELETE' ? 'Pod assignment removed.' : 'Pod assigned.', user_id: t.user_id, pod_id: t.assigned_pod ? t.assigned_pod.pod_id : null, previous_pod_id: prevPod, assigned_pod: t.assigned_pod, replayed: false };
      } else {
        return err(405, 'METHOD_NOT_ALLOWED');
      }
      idem(key, t.user_id, r); save(d);
      return reply(200, r);
    }
    return err(404, 'NOT_FOUND');
  }

  var realFetch = window.fetch.bind(window);
  window.fetch = function (url, init) {
    if (String(url).indexOf(API) === 0) return handle(String(url), init || {});
    return realFetch(url, init);
  };
  window.__AIAC_MOCK__ = { db: db, reset: function () { LS.removeItem('__mock_db'); LS.removeItem('__mock_session'); }, setSession: setSession, makeSession: makeSession };
})();
