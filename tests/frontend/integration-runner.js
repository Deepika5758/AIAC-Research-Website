/**
 * Phase 7B.6 browser integration tests (runs inside the headless runner page).
 * Drives the REAL login/admin pages of a sandbox copy of the site whose only
 * difference is the injected TEST-ONLY mock-env.js (fake SDK + fake backend).
 * Results are written to <pre id="out"> as PASS/FAIL lines.
 */
(async function () {
  'use strict';
  const SITE = window.SITE;
  const results = [];
  const ok = (cond, label, extra) => results.push((cond ? 'PASS ' : 'FAIL ') + label + (cond || extra === undefined ? '' : ' :: ' + extra));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout = 5000) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      try { const v = fn(); if (v) return v; } catch (_e) { /* not ready */ }
      await sleep(50);
    }
    return null;
  }

  function resetMock() {
    Object.keys(localStorage).forEach((k) => localStorage.removeItem(k));
    Object.keys(sessionStorage).forEach((k) => sessionStorage.removeItem(k));
  }
  function setSession(email, gen) {
    localStorage.setItem('__mock_session', JSON.stringify({ access_token: 'mock.' + email + '.' + (gen || 1), refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'auth-' + email, email } }));
  }
  const mockDb = () => JSON.parse(localStorage.getItem('__mock_db') || '{"log":[],"apps":[],"users":[]}');

  let frame = null;
  async function load(path, scenario, width) {
    if (frame) frame.remove();
    frame = document.createElement('iframe');
    frame.name = JSON.stringify(Object.assign({ mock: true }, scenario || {}));
    frame.style.width = (width || 1280) + 'px';
    frame.style.height = '900px';
    frame.style.border = '0';
    const errors = [];
    frame.addEventListener('load', () => {
      try {
        frame.contentWindow.addEventListener('error', (e) => errors.push('err:' + e.message));
        frame.contentWindow.addEventListener('unhandledrejection', (e) => errors.push('rej:' + (e.reason && e.reason.message)));
      } catch (_e) { /* cross-origin */ }
    });
    frame.src = SITE + path;
    document.body.appendChild(frame);
    await waitFor(() => frame.contentDocument && frame.contentDocument.readyState === 'complete');
    await sleep(200);
    return { errors };
  }
  const D = () => frame.contentDocument;
  const W = () => frame.contentWindow;
  const $ = (sel) => D().querySelector(sel);
  const text = (sel) => { const el = $(sel); return el ? el.textContent.trim() : ''; };
  const path = () => W().location.pathname + W().location.search;
  const unlocked = () => !D().documentElement.classList.contains('aiac-auth-pending');

  async function submitLogin(email, password) {
    await waitFor(() => $('#login-form'));
    $('#login-email').value = email;
    $('#login-password').value = password;
    $('#login-form').dispatchEvent(new (W().Event)('submit', { bubbles: true, cancelable: true }));
  }
  async function confirm(values) {
    const modal = await waitFor(() => D().querySelector('#aiac-confirm-modal.open'));
    if (!modal) return false;
    Object.keys(values || {}).forEach((id) => { D().getElementById(id).value = values[id]; });
    D().getElementById('aiac-confirm-form').dispatchEvent(new (W().Event)('submit', { bubbles: true, cancelable: true }));
    return true;
  }
  const confirmClosed = () => waitFor(() => !D().querySelector('#aiac-confirm-modal.open'));
  const clickAction = (action) => { const b = D().querySelector('#view-app-action-buttons button[data-action="' + action + '"]'); if (b) b.click(); return !!b; };
  async function openApp(name) {
    const row = await waitFor(() => [...D().querySelectorAll('#applications-table-body tr')].find((tr) => tr.textContent.includes(name)));
    row.querySelector('button[data-action="view"]').click();
    return waitFor(() => D().getElementById('view-app-name').textContent === name);
  }
  async function openUser(name) {
    const row = await waitFor(() => [...D().querySelectorAll('#users-table-body tr')].find((tr) => tr.textContent.includes(name)));
    row.querySelector('button[data-action="view-user"]').click();
    return waitFor(() => D().getElementById('view-user-name').textContent === name && D().querySelector('#manage-status-buttons button, #manage-status-buttons span'));
  }

  try {
    // ------------------------------------------------------------ Login
    resetMock();
    let r = await load('/auth/login.html');
    await submitLogin('admin@bmsit.in', 'WrongPass');
    ok(await waitFor(() => /Invalid email address or password/i.test(text('#auth-alert'))), 'login: invalid credentials show an error');
    ok(!localStorage.getItem('__mock_session') && path().endsWith('/auth/login.html'), 'login: invalid credentials create no session and stay on login');

    await submitLogin('admin@bmsit.in', 'GoodPass1!');
    ok(await waitFor(() => path().endsWith('/admin/index.html')), 'login: active Admin is redirected to the Admin Dashboard', path());
    ok(await waitFor(() => text('#stat-total-applications') === '3'), 'dashboard: total applications from API', text('#stat-total-applications'));
    ok(text('#stat-submitted') === '1' && text('#stat-under-review') === '1' && text('#stat-approved') === '1' && text('#stat-shortlisted') === '0' && text('#stat-rejected') === '0', 'dashboard: per-status application counts from API');
    ok(await waitFor(() => text('#stat-total-accounts') === '8'), 'dashboard: total accounts from API', text('#stat-total-accounts'));
    ok(text('#stat-active-accounts') === '6' && text('#stat-pending-accounts') === '1' && text('#stat-suspended-accounts') === '1' && text('#stat-inactive-accounts') === '0', 'dashboard: active / pending / inactive / suspended accounts');
    ok(text('#stat-research-pods') === '0' && !!$('#pods-empty-state'), 'dashboard: zero pods shows a meaningful empty state');
    ok(unlocked() && text('.admin-user-name') === 'Asha Admin', 'dashboard: unlocked and identity from /auth/me');
    ok(!/fictional|mock data|demo/i.test(D().body.textContent.replace(/demoted/gi, '')), 'dashboard: no fictional/mock/demo content');
    ok(D().querySelectorAll('#recent-activity li').length === 3, 'dashboard: recent applications from API');

    // ---------------------------------------------- Session restoration
    await load('/auth/login.html');
    ok(await waitFor(() => /Admin · Active/.test(text('#auth-session-badge'))), 'session restore: login page re-verifies the session with /auth/me', text('#auth-session-badge'));
    ok(/admin\/index\.html$/.test($('#auth-continue-link').getAttribute('href')) && !$('#auth-continue-link').classList.contains('hidden'), 'session restore: Continue link to Admin Dashboard');
    await load('/admin/users.html');
    ok(await waitFor(() => unlocked() && D().querySelectorAll('#users-table-body tr').length === 8), 'session restore: admin page opens directly with the restored session');

    // ------------------------------------------------------------- Logout
    $('a[href="#logout"]').click();
    ok(await waitFor(() => /\/auth\/login\.html\?logged_out=1$/.test(path())), 'logout: redirects to login', path());
    ok(!localStorage.getItem('__mock_session'), 'logout: session cleared');
    ok(await waitFor(() => /signed out/i.test(text('#auth-alert'))), 'logout: signed-out message shown');

    // ---------------------------------------- Unauthorized admin access
    resetMock();
    await load('/admin/index.html');
    ok(await waitFor(() => /login\.html\?reason=signin_required/.test(path())), 'guard: no session -> login (signin_required)', path());
    const cases = [
      ['faculty@bmsit.in', 'not_admin', 'Faculty cannot open Admin pages'],
      ['lead@bmsit.in', 'not_admin', 'Pod Lead cannot open Admin pages'],
      ['student@bmsit.in', 'not_admin', 'Student cannot open Admin pages'],
      ['pending@bmsit.in', 'pending', 'pending account is denied'],
      ['suspended@bmsit.in', 'ACCOUNT_DISABLED', 'suspended account is denied'],
      ['nobody@bmsit.in', 'ACCOUNT_PROVISIONING_REQUIRED', 'unprovisioned Auth user is denied']
    ];
    for (const [email, reason, label] of cases) {
      resetMock();
      setSession(email);
      await load('/admin/applications.html');
      ok(await waitFor(() => path().indexOf('reason=' + reason) !== -1), 'guard: ' + label, path());
      const adminCalls = mockDb().log.filter((l) => l.path.indexOf('/api/v1/admin/') === 0);
      ok(adminCalls.length === 0, 'guard: no admin API call before role verification (' + email + ')', JSON.stringify(adminCalls));
    }
    ok(!localStorage.getItem('__mock_session'), 'guard: denied (unprovisioned) session is signed out');
    ok(await waitFor(() => /no AIAC institutional account/i.test(text('#auth-alert'))), 'guard: denial reason explained on login page');

    resetMock();
    await load('/auth/login.html');
    await submitLogin('faculty@bmsit.in', 'GoodPass1!');
    ok(await waitFor(() => path().endsWith('/member/index.html')), 'login: active Faculty goes to the Member Dashboard, not the Admin Portal', path());
    resetMock();
    await load('/auth/login.html');
    await submitLogin('pending@bmsit.in', 'GoodPass1!');
    ok(await waitFor(() => /Pending activation/.test(text('#auth-session-badge'))) && path().endsWith('/auth/login.html'), 'login: pending account is not redirected to a protected page');
    resetMock();
    await load('/auth/login.html');
    await submitLogin('suspended@bmsit.in', 'GoodPass1!');
    ok(await waitFor(() => /suspended or inactive/i.test(text('#auth-alert'))) && !localStorage.getItem('__mock_session'), 'login: suspended account denied and signed out');

    // -------------------------------------------------- Backend unavailable
    resetMock();
    setSession('admin@bmsit.in');
    await load('/admin/index.html', { backendDown: true });
    ok(await waitFor(() => /Backend unavailable/.test(text('#aiac-guard-panel'))), 'backend down: admin page shows a blocking error');
    ok(!unlocked(), 'backend down: admin content stays hidden');
    resetMock();
    await load('/auth/login.html', { backendDown: true });
    await submitLogin('admin@bmsit.in', 'GoodPass1!');
    ok(await waitFor(() => /Verification unavailable/.test(text('#auth-session-badge'))) && path().endsWith('/auth/login.html'), 'backend down: login does not grant access');
    ok(!$('#auth-retry-btn').classList.contains('hidden'), 'backend down: retry offered');

    // ----------------------------------------------------- Expired session
    resetMock();
    setSession('admin@bmsit.in', 1);
    await load('/admin/index.html', { expireTokenGen1: true });
    ok(await waitFor(() => unlocked() && text('#stat-total-applications') === '3'), 'session: expired access token is refreshed transparently');
    resetMock();
    setSession('admin@bmsit.in', 1);
    await load('/admin/index.html', { expireTokenGen1: true, refreshFails: true });
    ok(await waitFor(() => /reason=expired/.test(path())), 'session: unrefreshable session -> login (expired)', path());
    ok(await waitFor(() => /expired/i.test(text('#auth-alert'))), 'session: expiry explained on login page');

    // ------------------------------------------------ Applications listing
    resetMock();
    setSession('admin@bmsit.in');
    r = await load('/admin/applications.html');
    ok(await waitFor(() => D().querySelectorAll('#applications-table-body tr').length === 3), 'applications: real listing renders API rows');
    ok(text('#stat-total-apps') === '3' && text('#stat-submitted-apps') === '1' && text('#stat-approved-apps') === '1', 'applications: summary counts from API');
    ok(!/fictional|demo mode/i.test(D().body.textContent), 'applications: no fictional records or demo notice');
    const search = $('#app-search-input');
    search.value = 'Kavya';
    search.dispatchEvent(new (W().Event)('input', { bubbles: true }));
    ok(await waitFor(() => D().querySelectorAll('#applications-table-body tr').length === 1), 'applications: server-side search');
    ok(mockDb().log.some((l) => l.path === '/api/v1/admin/applications' && l.method === 'GET'), 'applications: list endpoint called');
    search.value = 'zzz-none';
    search.dispatchEvent(new (W().Event)('input', { bubbles: true }));
    ok(await waitFor(() => !$('#applications-empty-state').classList.contains('hidden')), 'applications: empty state');
    $('#empty-reset-btn').click();
    ok(await waitFor(() => D().querySelectorAll('#applications-table-body tr').length === 3), 'applications: reset restores the list');
    $('#status-filter').value = 'approved';
    $('#status-filter').dispatchEvent(new (W().Event)('change', { bubbles: true }));
    ok(await waitFor(() => D().querySelectorAll('#applications-table-body tr').length === 1 && /Diya Approved/.test(text('#applications-table-body'))), 'applications: status filter');
    $('#clear-filters-btn').click();
    await waitFor(() => D().querySelectorAll('#applications-table-body tr').length === 3);

    // ------------------------------------------- Detail, review, transitions
    ok(await openApp('Kavya Submitted'), 'detail: opens with API data');
    ok(/Submitted/.test(text('#view-app-status-badge')) && /Not provisioned/.test(text('#view-app-account-badge')), 'detail: application vs provisioning status shown separately');
    ok(!!$('#view-app-action-buttons [data-action="review"]') && !!$('#view-app-action-buttons [data-action="under_review"]') && !$('#view-app-action-buttons [data-action="approved"]'), 'detail: only permitted transitions offered for Submitted');
    clickAction('review');
    await confirm({ 'review-recommendation': 'recommend_approve', 'review-notes': 'abc' });
    ok(await waitFor(() => /at least 5/.test(text('#aiac-confirm-error'))), 'review: notes validated before sending');
    await confirm({ 'review-notes': 'Strong research fit' });
    await confirmClosed();
    ok(await waitFor(() => /Under Review/.test(text('#view-app-status-badge'))), 'review: recorded and status refreshed (Submitted -> Under Review)');
    const reviewCall = mockDb().log.find((l) => l.method === 'POST' && /\/review$/.test(l.path));
    ok(reviewCall && /^[0-9a-f-]{36}$/.test(reviewCall.idem || ''), 'review: Idempotency-Key header sent', JSON.stringify(reviewCall));
    ok(await waitFor(() => D().querySelector('#admin-toast-container [data-kind="success"]')), 'review: success toast after confirmed API response');
    ok(/Strong research fit/.test(text('#view-app-review-history')), 'review: history refreshed from API');

    clickAction('shortlisted');
    await confirm({});
    await confirmClosed();
    ok(await waitFor(() => /Shortlisted/.test(text('#view-app-status-badge'))), 'transition: Under Review -> Shortlisted');
    clickAction('rejected');
    await confirm({ 'rejection-reason': '' });
    ok(await waitFor(() => /Rejection reason is required/.test(text('#aiac-confirm-error'))), 'reject: reason is mandatory');
    ok(!mockDb().log.some((l) => l.method === 'PATCH' && l.body && l.body.status === 'rejected'), 'reject: nothing sent without a reason');
    await confirm({ 'rejection-reason': 'Not aligned with the current cycle' });
    await confirmClosed();
    ok(await waitFor(() => /Rejected/.test(text('#view-app-status-badge'))), 'transition: Shortlisted -> Rejected with reason');
    ok(!$('#view-app-action-buttons button') && /final decision/.test(text('#view-app-action-buttons')), 'transition: no actions after a final decision');
    const patches = mockDb().log.filter((l) => l.method === 'PATCH');
    ok(patches.length >= 2 && patches.every((l) => l.idem) && new Set(patches.map((l) => l.idem)).size === patches.length, 'transition: every mutation has its own Idempotency-Key');
    ok(patches.every((l) => l.body.expected_status), 'transition: expected_status sent for stale-state protection');
    ok(await waitFor(() => text('#stat-rejected-apps') === '1'), 'transition: list and counts refreshed after mutation');

    W().AIAC_APPLICATIONS_UI.closeDetail();
    ok(await openApp('Rohan Review'), 'detail: second application opens');
    clickAction('approved');
    await confirm({ 'decision-notes': 'Approved by committee' });
    await confirmClosed();
    ok(await waitFor(() => /Approved/.test(text('#view-app-status-badge'))), 'transition: Under Review -> Approved');
    ok(await waitFor(() => /Not provisioned/.test(text('#view-app-account-badge'))), 'approval: does not provision an account');
    ok(await waitFor(() => $('#provisioning-disabled-note') && $('#provision-btn').disabled), 'provisioning: disabled with explanation while not configured');
    ok(!mockDb().log.some((l) => /\/provision$/.test(l.path)), 'provisioning: never called when disabled');

    // -------------------------------------------------- User Management
    resetMock();
    setSession('admin@bmsit.in');
    await load('/admin/users.html');
    ok(await waitFor(() => D().querySelectorAll('#users-table-body tr').length === 8), 'users: real listing');
    ok(text('#stat-total-users') === '8' && text('#stat-active-users') === '6' && text('#stat-suspended-users') === '1', 'users: summary counts from API');
    $('#role-filter').value = 'faculty';
    $('#role-filter').dispatchEvent(new (W().Event)('change', { bubbles: true }));
    ok(await waitFor(() => D().querySelectorAll('#users-table-body tr').length === 1), 'users: role filter');
    $('#clear-filters-btn').click();
    await waitFor(() => D().querySelectorAll('#users-table-body tr').length === 8);

    ok(await openUser('Asha Admin'), 'users: own account opens');
    ok(!$('#view-user-self-note').classList.contains('hidden') && $('#manage-role-btn').disabled &&
      [...D().querySelectorAll('#manage-status-buttons button')].every((b) => b.disabled), 'users: self-modification blocked in the UI');

    ok(await openUser('Farah Faculty'), 'users: other account opens');
    ok(![...D().querySelectorAll('#manage-role-select option')].some((o) => o.value === 'admin'), 'users: Admin role is not assignable');
    $('#manage-role-select').value = 'scholar';
    $('#manage-role-btn').click();
    await confirm({ 'role-reason': 'Moved to research track' });
    await confirmClosed();
    ok(await waitFor(() => /Scholar/.test(text('#view-user-role-badge'))), 'users: role change applied and refreshed');
    D().querySelector('#manage-status-buttons [data-status="suspended"]').click();
    await confirm({ 'status-reason': '' });
    ok(await waitFor(() => /Reason is required/.test(text('#aiac-confirm-error'))), 'users: suspension requires a reason');
    await confirm({ 'status-reason': 'Policy review pending' });
    await confirmClosed();
    ok(await waitFor(() => /Suspended/.test(text('#view-user-status-badge'))), 'users: suspension applied');
    await waitFor(() => D().querySelector('#manage-status-buttons [data-status="active"]'));
    D().querySelector('#manage-status-buttons [data-status="active"]').click();
    await confirm({});
    await confirmClosed();
    ok(await waitFor(() => /Active/.test(text('#view-user-status-badge'))), 'users: reactivation applied');
    ok(mockDb().log.filter((l) => l.method === 'PATCH').every((l) => l.idem), 'users: mutations carry Idempotency-Key');
    ok(await waitFor(() => /no research pods exist/i.test(text('#user-pods-empty'))), 'pods: empty pod list explained in User Management');

    resetMock();
    setSession('admin@bmsit.in');
    await load('/admin/users.html', { pods: true });
    ok(await openUser('Sid Student'), 'pods: user opens with pods available');
    const podSelect = await waitFor(() => $('#manage-pod-select'));
    podSelect.value = podSelect.options[1].value;
    D().querySelector('[data-action="assign-pod"]').click();
    await confirm({});
    await confirmClosed();
    ok(await waitFor(() => /POD 01/.test(text('#view-user-pod'))), 'pods: assignment applied and refreshed');
    ok(mockDb().log.some((l) => l.method === 'PUT' && /\/pod$/.test(l.path) && l.idem), 'pods: PUT with Idempotency-Key');
    await waitFor(() => D().querySelector('[data-action="remove-pod"]'));
    D().querySelector('[data-action="remove-pod"]').click();
    await confirm({});
    await confirmClosed();
    ok(await waitFor(() => /No pod/.test(text('#view-user-pod'))), 'pods: removal applied');

    // ------------------------------------- Provisioning enabled (7B.7C)
    resetMock();
    setSession('admin@bmsit.in');
    await load('/admin/applications.html', { provisioningEnabled: true });
    ok(await openApp('Diya Approved'), 'provisioning: approved application opens');
    const provBtn = await waitFor(() => D().querySelector('#provision-btn[data-action="provision"]'));
    ok(provBtn && !provBtn.disabled, 'provisioning: enabled when the server is configured');
    provBtn.click();
    await confirm({ 'provision-role': 'scholar' });
    await confirmClosed();
    ok(await waitFor(() => /Provisioned/.test(text('#view-app-provisioning-body')) && /Invitation: sent/.test(text('#invitation-status'))), 'provisioning: completed and invitation sent (confirmed by API)');
    const provCall = mockDb().log.find((l) => /\/provision$/.test(l.path));
    ok(provCall && provCall.body.role === 'scholar' && !provCall.body.resend_invitation, 'provisioning: chosen role sent, no resend flag');
    const resendBtn = await waitFor(() => D().querySelector('#provision-btn[data-action="provision-resend"]'));
    ok(!!resendBtn, 'provisioning: resend invitation offered after completion');
    resendBtn.click();
    await confirm({});
    await confirmClosed();
    const resendCall = mockDb().log.filter((l) => /\/provision$/.test(l.path)).pop();
    ok(resendCall && resendCall.body.resend_invitation === true && resendCall.body.role === 'scholar', 'provisioning: resend keeps the role and sets resend_invitation');
    ok(await waitFor(() => /Invitation re-sent/.test(text('#admin-toast-container'))), 'provisioning: resend confirmed by API message');

    resetMock();
    setSession('admin@bmsit.in');
    await load('/admin/applications.html', { provisioningEnabled: true, inviteFails: true });
    await openApp('Diya Approved');
    (await waitFor(() => D().querySelector('#provision-btn[data-action="provision"]'))).click();
    await confirm({});
    await confirmClosed();
    ok(await waitFor(() => /delivery failed/.test(text('#invitation-status')) && /rate limit/i.test(text('#provisioning-last-error'))), 'provisioning: failed email shown honestly with reason');
    ok(await waitFor(() => D().querySelector('#provision-btn[data-action="provision-resend"]') && D().querySelector('[data-kind="error"]')), 'provisioning: failure is not reported as success; retry offered');

    // ---------------------------------------- Invitation acceptance (7B.7C)
    resetMock();
    await load('/auth/accept-invite.html');
    ok(await waitFor(() => /link in your AIAC invitation email/.test(text('#invite-status'))) && $('#invite-form').classList.contains('hidden'), 'invite: page without an invitation link shows no password form');
    resetMock();
    await load('/auth/accept-invite.html#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired');
    ok(await waitFor(() => /expired or has already been used/.test(text('#invite-status'))) && $('#invite-form').classList.contains('hidden'), 'invite: expired link explained, no form');
    resetMock();
    await load('/auth/accept-invite.html#access_token=mock.pending@bmsit.in.1&refresh_token=r&expires_in=3600&token_type=bearer&type=invite');
    ok(await waitFor(() => !$('#invite-form').classList.contains('hidden') && text('#invite-email') === 'pending@bmsit.in'), 'invite: valid link shows the password form for the invited email');
    ok(!/access_token/.test(W().location.href), 'invite: tokens removed from the address bar');
    const setPw = async (a, b) => {
      $('#invite-password').value = a;
      $('#invite-password-confirm').value = b;
      $('#invite-form').dispatchEvent(new (W().Event)('submit', { bubbles: true, cancelable: true }));
    };
    await setPw('short1', 'short1');
    ok(await waitFor(() => /at least 10/.test(text('#invite-password-error'))), 'invite: weak password rejected locally');
    await setPw('LongEnough123', 'Different123');
    ok(await waitFor(() => /do not match/.test(text('#invite-password-confirm-error'))), 'invite: mismatched confirmation rejected');
    ok(!localStorage.getItem('__mock_password_set'), 'invite: nothing sent to Supabase while invalid');
    await setPw('LongEnough123', 'LongEnough123');
    ok(await waitFor(() => /pending activation/.test(text('#invite-status'))), 'invite: password set; pending account told to wait for activation');
    ok(localStorage.getItem('__mock_password_set') === 'true' && !localStorage.getItem('__mock_session'), 'invite: password saved via Supabase and pending user signed out');
    ok($('#invite-password').value === '' && /login\.html$/.test($('#invite-continue-link').getAttribute('href')), 'invite: password field cleared; link to Member Login');

    resetMock();
    await load('/auth/accept-invite.html#access_token=mock.student@bmsit.in.1&refresh_token=r&type=invite');
    await waitFor(() => !$('#invite-form').classList.contains('hidden'));
    await setPw('LongEnough123', 'LongEnough123');
    ok(await waitFor(() => /signed in as Student/.test(text('#invite-status')) && /member\/index\.html$/.test($('#invite-continue-link').href)), 'invite: already-activated member continues to Member Dashboard');

    resetMock();
    await load('/auth/accept-invite.html#access_token=mock.pending@bmsit.in.1&refresh_token=r&type=invite', { weakPasswordRejected: true });
    await waitFor(() => !$('#invite-form').classList.contains('hidden'));
    await setPw('LongEnough123', 'LongEnough123');
    ok(await waitFor(() => /at least 12/.test(text('#invite-status'))) && !$('#invite-submit-btn').disabled, 'invite: Supabase password policy errors shown; retry possible');

    // ------------------------------------------------------ Mobile layout
    resetMock();
    setSession('admin@bmsit.in');
    r = await load('/admin/applications.html', {}, 390);
    ok(await waitFor(() => D().querySelectorAll('#applications-card-list li').length === 3), 'mobile: application cards render');
    ok(r.errors.length === 0, 'mobile: zero page errors', JSON.stringify(r.errors));

    // ----------------------------------------- Member Dashboard (Phase 7B.7D)
    resetMock();
    await load('/member/index.html');
    ok(await waitFor(() => /login\.html\?reason=signin_required/.test(path())), 'member guard: unauthenticated -> login', path());
    for (const [email, reason] of [['pending@bmsit.in', 'pending'], ['suspended@bmsit.in', 'ACCOUNT_DISABLED']]) {
      resetMock();
      setSession(email);
      await load('/member/index.html');
      ok(await waitFor(() => path().indexOf('reason=' + reason) !== -1), 'member guard: ' + email + ' blocked (' + reason + ')', path());
    }

    for (const [email, roleName, welcomeRe] of [
      ['faculty@bmsit.in', 'Faculty', /Faculty workspace/],
      ['lead@bmsit.in', 'Pod Lead', /Pod Lead workspace/],
      ['scholar@bmsit.in', 'Scholar', /Scholar workspace/],
      ['student@bmsit.in', 'Student', /Student workspace/]
    ]) {
      resetMock();
      setSession(email);
      r = await load('/member/index.html');
      ok(await waitFor(() => unlocked() && text('#member-email') === email), 'member: ' + roleName + ' loads profile from /auth/me');
      ok(text('#member-role-badge') === roleName && welcomeRe.test(text('#member-welcome-message')), 'member: ' + roleName + ' welcome & badge');
      ok(!$('#member-pod-empty').classList.contains('hidden'), 'member: unassigned pod shows empty state message');
      ok(!$('#member-admin-portal-link') && !D().querySelector('a[href*="admin/"]'), 'member: no Admin privileges/links exposed to ' + roleName);
      ok(!!D().querySelector('a[href="../pods.html"]') && !!D().querySelector('a[href="../projects.html"]') && !!D().querySelector('a[href="../publications.html"]') && !!D().querySelector('a[href="../reproducibility.html"]'), 'member: research links present');
      ok(r.errors.length === 0, 'member: zero page errors for ' + roleName, JSON.stringify(r.errors));
    }

    // Assigned pod state & logout (also verifies #member-refresh-btn re-fetches /auth/me)
    resetMock();
    setSession('scholar@bmsit.in');
    await load('/member/index.html', { pods: true });
    await waitFor(() => unlocked() && text('#member-email') === 'scholar@bmsit.in');
    const d0 = mockDb();
    const scholar = d0.users.find((u) => u.email === 'scholar@bmsit.in');
    scholar.assigned_pod = { pod_id: d0.pods[0].pod_id, pod_badge: d0.pods[0].badge, pod_name: d0.pods[0].name };
    localStorage.setItem('__mock_db', JSON.stringify(d0));
    $('#member-refresh-btn').click();
    ok(await waitFor(() => text('#member-pod-name') === 'Regional NLP' && $('#member-pod-empty').classList.contains('hidden')), 'member: assigned pod displayed from /auth/me');
    $('#member-signout-btn').click();
    ok(await waitFor(() => /login\.html\?logged_out=1/.test(path())) && !localStorage.getItem('__mock_session'), 'member: logout clears session and returns to login');

    resetMock();
    setSession('student@bmsit.in');
    r = await load('/member/index.html', {}, 390);
    ok(await waitFor(() => unlocked() && text('#member-role-badge') === 'Student') && r.errors.length === 0, 'member mobile: zero page errors');

    // ------------------------------- Member layout (eyebrow / nav cards)
    const box = (sel) => $(sel).getBoundingClientRect();
    for (const [width, dark] of [[1280, false], [1280, true], [768, false], [390, false], [390, true]]) {
      resetMock();
      setSession('student@bmsit.in');
      await load('/member/index.html', {}, width);
      await waitFor(() => unlocked() && /^Welcome, /.test(text('#member-welcome-heading')));
      D().documentElement.classList.toggle('dark', dark);
      await sleep(50);
      const label = width + 'px ' + (dark ? 'dark' : 'light');
      const eb = box('#member-role-eyebrow'), h1 = box('#member-welcome-heading');
      ok(text('#member-role-eyebrow') === 'STUDENT PORTAL // VERIFIED SESSION' && eb.width > 60 && eb.bottom <= h1.top + 0.5,
        'member layout ' + label + ': portal label sits above the welcome heading (no overlap)', JSON.stringify({ eb, h1 }));
      ok(h1.top - eb.bottom >= 4, 'member layout ' + label + ': spacing between label and heading', h1.top - eb.bottom);
      const cards = Array.from(D().querySelectorAll('[aria-labelledby="member-links-heading"] .admin-quick-copy strong, [aria-labelledby="member-links-heading"] .admin-quick-copy small'));
      const wrapped = cards.filter((el) => el.getBoundingClientRect().height > parseFloat(W().getComputedStyle(el).fontSize) * 2.1).map((el) => el.textContent);
      ok(cards.length === 8 && wrapped.length === 0, 'member layout ' + label + ': research navigation text does not wrap', JSON.stringify(wrapped));
      // Content sections (and everything inside them) must fit the main column.
      // Only meaningful when the Tailwind CDN loaded (it is blocked offline).
      const colRight = $('.admin-main-wrap').getBoundingClientRect().right;
      const over = Array.from(D().querySelectorAll('#member-main-content > *, #member-main-content > * *'))
        .filter((el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.right > colRight + 1; })
        .slice(0, 4).map((el) => el.tagName + '#' + el.id + '.' + String(el.className).slice(0, 50) + '@' + Math.round(el.getBoundingClientRect().right));
      if (W().tailwind) ok(over.length === 0, 'member layout ' + label + ': no content overflows the main column', JSON.stringify({ colRight, over }));
      else results.push('SKIP member layout ' + label + ': overflow check needs the Tailwind CDN (offline sandbox)');
      ok(!!$('#member-edit-profile-btn') && $('#member-edit-profile-btn').getBoundingClientRect().width > 0, 'member layout ' + label + ': Edit Profile button visible');
    }

    // ------------------------------------------- Member Edit Profile
    resetMock();
    setSession('student@bmsit.in');
    r = await load('/member/index.html');
    await waitFor(() => unlocked() && text('#member-email') === 'student@bmsit.in');
    ok($('#member-profile-form').classList.contains('hidden'), 'profile: edit form hidden until Edit Profile is clicked');
    $('#member-edit-profile-btn').click();
    ok(!$('#member-profile-form').classList.contains('hidden') && $('#member-department-input').value === text('#member-department'),
      'profile: Edit Profile opens form pre-filled with current department');
    ok(D().querySelectorAll('#member-profile-form input').length === 1, 'profile: only the Department field is editable');
    $('#member-department-input').value = '<script>';
    $('#member-profile-form').requestSubmit();
    ok(await waitFor(() => /may contain only/.test(text('#member-profile-feedback'))) && $('#member-department-input').getAttribute('aria-invalid') === 'true'
      && !mockDb().log.some((l) => l.method === 'PATCH'), 'profile: invalid value rejected client-side without a request');
    $('#member-department-input').value = '  Information   Science and Engineering ';
    $('#member-profile-form').requestSubmit();
    ok($('#member-profile-save-btn').disabled && text('#member-profile-save-btn') === 'Saving…', 'profile: loading state while saving');
    ok(await waitFor(() => text('#member-department') === 'Information Science and Engineering' && /Profile updated/.test(text('#member-profile-feedback'))),
      'profile: success refreshes displayed department from server response');
    const patch = mockDb().log.filter((l) => l.method === 'PATCH');
    ok(patch.length === 1 && patch[0].auth && JSON.stringify(Object.keys(patch[0].body)) === '["department"]',
      'profile: PATCH sends only department with bearer auth (no user id)', JSON.stringify(patch));
    ok($('#member-profile-form').classList.contains('hidden') && !$('#member-edit-profile-btn').disabled, 'profile: form closes after save');
    ok(mockDb().users.find((u) => u.email === 'student@bmsit.in').department === 'Information Science and Engineering', 'profile: value persisted by backend store');

    $('#member-edit-profile-btn').click();
    $('#member-department-input').value = 'Changed';
    $('#member-profile-cancel-btn').click();
    ok($('#member-profile-form').classList.contains('hidden') && text('#member-department') === 'Information Science and Engineering', 'profile: cancel discards edits');

    resetMock();
    setSession('student@bmsit.in');
    r = await load('/member/index.html', { profileWriteFails: true });
    await waitFor(() => unlocked() && text('#member-email') === 'student@bmsit.in');
    $('#member-edit-profile-btn').click();
    $('#member-department-input').value = 'Civil Engineering';
    $('#member-profile-form').requestSubmit();
    ok(await waitFor(() => /temporarily unavailable/.test(text('#member-profile-feedback'))) && text('#member-department') !== 'Civil Engineering'
      && !$('#member-profile-form').classList.contains('hidden') && !$('#member-profile-save-btn').disabled,
      'profile: server error shown, form stays open, display unchanged');
    ok(r.errors.length === 0, 'profile: zero page errors', JSON.stringify(r.errors));
    resetMock();
  } catch (e) {
    results.push('FAIL EXCEPTION :: ' + e.message + ' ' + e.stack);
  }
  document.getElementById('out').textContent = results.join('\n');
})();
