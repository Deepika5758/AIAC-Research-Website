/**
 * ============================================================================
 * AIAC Admin - Application Management (Phase 7B.6, live backend)
 * ============================================================================
 * Endpoints (all authorized server-side; Admin-only in this release):
 *   GET   /api/v1/admin/applications            list + summary (server filters)
 *   GET   /api/v1/admin/applications/{id}       detail + review history
 *   POST  /api/v1/admin/applications/{id}/review       (Idempotency-Key)
 *   PATCH /api/v1/admin/applications/{id}/status       (Idempotency-Key)
 *   GET   /api/v1/admin/applications/{id}/provisioning
 *   POST  /api/v1/admin/applications/{id}/provision    (only when configured)
 *   GET   /api/v1/admin/provisioning/config            (enabled flag only)
 *
 * Approval and provisioning stay separate. The UI offers only the transitions
 * the backend allows; the backend re-checks every transition anyway.
 * ============================================================================
 */

import { apiRequest, buildQuery, newIdempotencyKey } from '../auth/api-client.js';
import { requireActiveAdmin, handleAuthFailure } from '../auth/session-guard.js';
import {
  escapeHtml, badge, APP_STATUS, PROVISIONING_STATUS, RECOMMENDATION_LABELS, CATEGORY_LABELS,
  formatDate, safeHttpsUrl, setText, show, toast, openModal, closeModal, initModalDismissal,
  confirmDialog, renderPagination, debounce, SEARCH_ALLOWED
} from './admin-ui.js';

const API = '/api/v1/admin/applications';
const PAGE_SIZE = 10;

// Allowed transitions (mirrors the database function; enforced server-side).
const TRANSITIONS = {
  submitted: ['under_review'],
  under_review: ['shortlisted', 'approved', 'rejected'],
  shortlisted: ['approved', 'rejected'],
  approved: [],
  rejected: []
};

const state = {
  page: 1,
  status: 'all',
  category: 'all',
  sort: 'date_desc',
  search: '',
  data: null,
  current: null,
  provisioningEnabled: null,
  provisioning: null,
  loadSeq: 0
};

const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------ List view */
function setListState(mode, message) {
  show('applications-loading-state', mode === 'loading');
  show('applications-error-state', mode === 'error');
  show('applications-data-region', mode === 'data' || mode === 'empty');
  show('applications-empty-state', mode === 'empty');
  if (mode === 'error') $('applications-error-message').textContent = message || 'The application service could not be reached.';
}

function renderSummary(summary) {
  setText('stat-total-apps', summary.total);
  setText('stat-submitted-apps', summary.submitted);
  setText('stat-under-review-apps', summary.under_review);
  setText('stat-shortlisted-apps', summary.shortlisted);
  setText('stat-approved-apps', summary.approved);
  setText('stat-rejected-apps', summary.rejected);
}

function viewButton(app) {
  return '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="view" data-id="' +
    escapeHtml(app.application_id) + '" aria-label="View application ' + escapeHtml(app.application_ref) + '">View</button>';
}

function renderRows(items) {
  $('applications-table-body').innerHTML = items.map((app) =>
    '<tr>' +
      '<td class="font-mono text-xs">' + escapeHtml(app.application_ref) + '</td>' +
      '<td><div class="font-semibold text-[var(--admin-text-main)]">' + escapeHtml(app.full_name) + '</div>' +
        '<div class="text-[11px] font-mono text-[var(--admin-text-muted)] break-all">' + escapeHtml(app.college_email) + '</div></td>' +
      '<td><div class="text-xs">' + escapeHtml(CATEGORY_LABELS[app.application_category] || app.application_category) + '</div>' +
        '<div class="text-[11px] text-[var(--admin-text-muted)]">' + escapeHtml(app.intake_cycle) + '</div></td>' +
      '<td>' + badge(APP_STATUS, app.status) + '</td>' +
      '<td>' + badge(PROVISIONING_STATUS, app.provisioning_status) + '</td>' +
      '<td class="hidden xl:table-cell font-mono text-xs">' + escapeHtml(formatDate(app.submitted_at)) + '</td>' +
      '<td class="text-right">' + viewButton(app) + '</td>' +
    '</tr>').join('');

  $('applications-card-list').innerHTML = items.map((app) =>
    '<li class="p-4 space-y-2">' +
      '<div class="flex items-start justify-between gap-2"><div>' +
        '<div class="font-semibold text-sm text-[var(--admin-text-main)]">' + escapeHtml(app.full_name) + '</div>' +
        '<div class="text-[11px] font-mono text-[var(--admin-text-muted)]">' + escapeHtml(app.application_ref) + '</div></div>' +
        badge(APP_STATUS, app.status) + '</div>' +
      '<div class="text-[11px] font-mono text-[var(--admin-text-muted)] break-all">' + escapeHtml(app.college_email) + '</div>' +
      '<div class="flex items-center justify-between gap-2">' + badge(PROVISIONING_STATUS, app.provisioning_status) + viewButton(app) + '</div>' +
    '</li>').join('');
}

async function loadList() {
  const seq = ++state.loadSeq;
  setListState('loading');
  $('pagination-info').textContent = 'Loading…';
  const query = buildQuery({
    page: state.page, page_size: PAGE_SIZE, status: state.status, category: state.category,
    sort: state.sort, search: state.search
  });
  try {
    const data = await apiRequest(API + query);
    if (seq !== state.loadSeq) return;
    state.data = data;
    renderSummary(data.summary);
    renderRows(data.items);
    setListState(data.items.length ? 'data' : 'empty');
    if (!data.items.length && state.page > 1 && data.total > 0) {
      state.page = 1;
      return loadList();
    }
    renderPagination($('pagination-info'), $('pagination-controls'), data.page, data.page_size, data.total, (p) => {
      state.page = p;
      loadList();
    });
  } catch (err) {
    if (seq !== state.loadSeq) return;
    if (handleAuthFailure(err)) return;
    setListState('error', err.message);
    $('pagination-info').textContent = '';
    $('pagination-controls').innerHTML = '';
  }
}

/* ---------------------------------------------------------- Detail view */
function actionButton(action, label, style) {
  return '<button type="button" class="admin-btn admin-btn-sm ' + style + '" data-action="' + action + '">' + escapeHtml(label) + '</button>';
}

function renderActions(app) {
  const box = $('view-app-action-buttons');
  const next = TRANSITIONS[app.status] || [];
  const parts = [];
  if (app.status !== 'approved' && app.status !== 'rejected') parts.push(actionButton('review', 'Record Review', 'admin-btn-secondary'));
  if (next.indexOf('under_review') !== -1) parts.push(actionButton('under_review', 'Move to Under Review', 'admin-btn-secondary'));
  if (next.indexOf('shortlisted') !== -1) parts.push(actionButton('shortlisted', 'Shortlist', 'admin-btn-secondary'));
  if (next.indexOf('approved') !== -1) parts.push(actionButton('approved', 'Approve', 'admin-btn-primary'));
  if (next.indexOf('rejected') !== -1) parts.push(actionButton('rejected', 'Reject', 'admin-btn-danger'));
  box.innerHTML = parts.length ? parts.join('') :
    '<p class="text-[11px] text-[var(--admin-text-muted)]">This application has a final decision (' +
    escapeHtml(APP_STATUS[app.status].label) + '); no further status changes are possible.</p>';
  setText('view-app-scope-label', 'Admin · global scope');
}

function renderDetail(app) {
  state.current = app;
  setText('view-app-ref', app.application_ref + ' · ' + app.intake_cycle);
  $('view-app-status-badge').innerHTML = badge(APP_STATUS, app.status);
  $('view-app-account-badge').innerHTML = badge(PROVISIONING_STATUS, app.provisioning.status);
  setText('view-app-assigned-role', app.account_id ? 'Linked institutional account' : 'No account');
  setText('view-app-name', app.full_name);
  setText('view-app-email', app.college_email);
  setText('view-app-usn', app.usn);
  setText('view-app-phone', app.phone);
  setText('view-app-college', app.college);
  setText('view-app-program', app.program + ' · ' + app.study_year);
  setText('view-app-category', CATEGORY_LABELS[app.application_category] || app.application_category);
  setText('view-app-pod', (app.target_pod_id ? 'Pod assigned' : 'No target pod') + ' · ' + app.intake_cycle);
  setText('view-app-hours', app.weekly_hours);
  const gh = safeHttpsUrl(app.github_url);
  $('view-app-github').innerHTML = gh
    ? '<a href="' + escapeHtml(gh) + '" target="_blank" rel="noopener noreferrer" class="text-blue-600 dark:text-blue-400 hover:underline break-all">' + escapeHtml(gh) + '</a>'
    : escapeHtml(app.github_url || '—');
  setText('view-app-eval-ack', app.evaluation_acknowledged ? 'Acknowledged' : 'Not acknowledged');
  setText('view-app-submitted', formatDate(app.submitted_at, true));
  setText('view-app-interest', app.research_interest);
  setText('view-app-experience', app.experience);
  setText('view-app-motivation', app.motivation);
  setText('view-app-reviewer', app.review_recommendation
    ? RECOMMENDATION_LABELS[app.review_recommendation] + ' · ' + formatDate(app.reviewed_at, true) : 'Not reviewed yet');
  setText('view-app-decision', app.decided_at
    ? APP_STATUS[app.status].label + ' · ' + formatDate(app.decided_at, true) + (app.decision_notes ? ' — ' + app.decision_notes : '')
    : 'No final decision');
  setText('view-app-review-notes', app.review_notes || 'No review notes.');
  show('view-app-rejection-wrap', !!app.rejection_reason);
  setText('view-app-rejection-reason', app.rejection_reason);

  $('view-app-review-history').innerHTML = app.reviews.length ? app.reviews.map((r) =>
    '<li class="p-2.5 rounded bg-[#f1f5f9] dark:bg-[#111a2e]"><div class="flex justify-between gap-2 text-[10px] font-mono text-[var(--admin-text-muted)]">' +
      '<span>' + escapeHtml(RECOMMENDATION_LABELS[r.recommendation] || r.recommendation) + ' · ' + escapeHtml(r.reviewer_role) + '</span>' +
      '<span>' + escapeHtml(formatDate(r.created_at, true)) + '</span></div>' +
      '<p class="mt-1 text-[var(--admin-text-body)]">' + escapeHtml(r.notes) + '</p></li>').join('')
    : '<li class="text-[11px] text-[var(--admin-text-muted)]">No reviews recorded.</li>';

  renderActions(app);
  renderProvisioning(app);
}

async function openDetail(id) {
  openModal('view-application-modal');
  setText('view-app-ref', 'Loading…');
  $('view-app-action-buttons').innerHTML = '<span class="admin-spinner w-4 h-4" aria-hidden="true"></span>';
  $('view-app-provisioning-body').textContent = '';
  try {
    const app = await apiRequest(API + '/' + encodeURIComponent(id));
    renderDetail(app);
  } catch (err) {
    if (handleAuthFailure(err)) return;
    setText('view-app-ref', 'Could not load application');
    $('view-app-action-buttons').innerHTML = '<div class="admin-inline-error w-full" role="alert">' + escapeHtml(err.message) + '</div>';
  }
}

async function refreshAfterMutation(id) {
  await Promise.all([loadList(), openDetailQuiet(id)]);
}

async function openDetailQuiet(id) {
  try {
    renderDetail(await apiRequest(API + '/' + encodeURIComponent(id)));
  } catch (err) {
    handleAuthFailure(err);
  }
}

/* --------------------------------------------------------------- Actions */
function mutationError(err) {
  if (handleAuthFailure(err)) return new Error('Session ended.');
  if (err.code === 'STALE_STATUS' || err.code === 'APPLICATION_FINALIZED' || err.code === 'INVALID_TRANSITION') {
    if (state.current) openDetailQuiet(state.current.application_id);
    loadList();
  }
  return err;
}

function startReview() {
  const app = state.current;
  const key = newIdempotencyKey();
  confirmDialog({
    title: 'Record review · ' + app.application_ref,
    message: app.status === 'submitted'
      ? 'Recording a review on a submitted application moves it to Under Review. This does not decide the application.'
      : 'Record an evaluation recommendation. This does not change the final decision.',
    confirmLabel: 'Record Review',
    fields: [
      { id: 'review-recommendation', label: 'Recommendation', type: 'select', required: true, options: [
        { value: 'recommend_approve', label: 'Recommend approve' },
        { value: 'recommend_reject', label: 'Recommend reject' },
        { value: 'needs_followup', label: 'Needs follow-up' }
      ] },
      { id: 'review-notes', label: 'Review notes', required: true, minLength: 5, maxLength: 2000, placeholder: 'Evaluation notes (5-2000 characters)' }
    ],
    onConfirm: async (v) => {
      try {
        const res = await apiRequest(API + '/' + encodeURIComponent(app.application_id) + '/review', {
          method: 'POST', idempotencyKey: key,
          body: { recommendation: v['review-recommendation'], review_notes: v['review-notes'] }
        });
        toast(res.message || 'Review recorded.');
        await refreshAfterMutation(app.application_id);
      } catch (err) {
        throw mutationError(err);
      }
    }
  });
}

const STATUS_COPY = {
  under_review: { title: 'Move to Under Review', label: 'Move to Under Review', message: 'The application will move from Submitted to Under Review.' },
  shortlisted: { title: 'Shortlist application', label: 'Shortlist', message: 'The application will be shortlisted for a final Admin decision. Shortlisting never creates an account.' },
  approved: { title: 'Approve application', label: 'Approve', message: 'This is a FINAL decision and cannot be undone. Approval does NOT create or provision an account; provisioning is a separate step.' },
  rejected: { title: 'Reject application', label: 'Reject', message: 'This is a FINAL decision and cannot be undone. A rejection reason is required.' }
};

function startStatusChange(target) {
  const app = state.current;
  const copy = STATUS_COPY[target];
  const key = newIdempotencyKey();
  const fields = [];
  if (target === 'rejected') {
    fields.push({ id: 'rejection-reason', label: 'Rejection reason', required: true, minLength: 5, maxLength: 1000, placeholder: 'Reason recorded with the decision (5-1000 characters)' });
  }
  if (target === 'approved' || target === 'rejected') {
    fields.push({ id: 'decision-notes', label: 'Decision notes (optional)', maxLength: 2000 });
  }
  confirmDialog({
    title: copy.title + ' · ' + app.application_ref,
    message: copy.message + ' Current status: ' + APP_STATUS[app.status].label + '.',
    confirmLabel: copy.label,
    danger: target === 'rejected',
    fields,
    onConfirm: async (v) => {
      const body = { status: target, expected_status: app.status };
      if (v['rejection-reason']) body.rejection_reason = v['rejection-reason'];
      if (v['decision-notes']) body.decision_notes = v['decision-notes'];
      try {
        const res = await apiRequest(API + '/' + encodeURIComponent(app.application_id) + '/status', {
          method: 'PATCH', idempotencyKey: key, body
        });
        toast((res.message || 'Status updated.') + ' Now: ' + APP_STATUS[res.status].label + '.');
        await refreshAfterMutation(app.application_id);
      } catch (err) {
        throw mutationError(err);
      }
    }
  });
}

/* ---------------------------------------------------------- Provisioning */
async function provisioningEnabled() {
  if (state.provisioningEnabled !== null) return state.provisioningEnabled;
  try {
    const cfg = await apiRequest('/api/v1/admin/provisioning/config');
    state.provisioningEnabled = !!(cfg && cfg.provisioning_enabled);
  } catch (err) {
    if (handleAuthFailure(err)) return false;
    return false;
  }
  return state.provisioningEnabled;
}

async function renderProvisioning(app) {
  const body = $('view-app-provisioning-body');
  if (app.status !== 'approved') {
    body.innerHTML = '<p class="text-[11px] text-[var(--admin-text-muted)]">Account provisioning becomes available only after the application is approved. ' +
      'Current provisioning status: ' + badge(PROVISIONING_STATUS, app.provisioning.status) + '</p>';
    return;
  }
  body.innerHTML = '<span class="admin-spinner w-4 h-4" aria-hidden="true"></span>';
  let status;
  try {
    status = await apiRequest(API + '/' + encodeURIComponent(app.application_id) + '/provisioning');
  } catch (err) {
    if (handleAuthFailure(err)) return;
    body.innerHTML = '<div class="admin-inline-error" role="alert">' + escapeHtml(err.message) + '</div>';
    return;
  }
  if (!state.current || state.current.application_id !== app.application_id) return;
  const enabled = await provisioningEnabled();
  state.provisioning = status;
  const st = status.provisioning_status;
  const RESUMABLE = ['requested', 'auth_identity_created', 'account_created'];

  let html = '<div class="flex flex-wrap items-center gap-2 mb-2">' + badge(PROVISIONING_STATUS, st) +
    (status.requested_role ? '<span class="text-[11px] font-mono text-[var(--admin-text-muted)]">Role: ' + escapeHtml(status.requested_role) + '</span>' : '') +
    (st === 'completed' ? '<span id="invitation-status" class="text-[11px] font-mono text-[var(--admin-text-muted)]">Invitation: ' +
      escapeHtml(INVITATION_LABELS[status.invitation_status] || status.invitation_status || 'not sent') +
      (status.invitation_sent_at ? ' · ' + escapeHtml(formatDate(status.invitation_sent_at, true)) : '') + '</span>' : '') +
    '</div>';
  if (status.last_error_code) {
    html += '<p id="provisioning-last-error" class="admin-inline-error mb-2">' + escapeHtml(errorHint(status.last_error_code)) + '</p>';
  }

  const button = (action, label, primary) => '<button type="button" class="admin-btn ' + (primary ? 'admin-btn-primary' : 'admin-btn-secondary') +
    ' admin-btn-sm" id="provision-btn" data-action="' + action + '">' + escapeHtml(label) + '</button>';

  if (!enabled && st !== 'completed') {
    html += '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm opacity-60 cursor-not-allowed" disabled aria-disabled="true" id="provision-btn">Provision Account</button>' +
      '<p id="provisioning-disabled-note" class="admin-inline-note mt-2">Provisioning is disabled on this server: no invitation redirect URL ' +
      '(SUPABASE_INVITE_REDIRECT_URL) is configured, so no Auth user can be created and no invitation email can be sent. ' +
      'The application stays approved; an account can be provisioned later once provisioning is configured.</p>';
  } else if (st === 'not_requested') {
    html += button('provision', 'Provision Account…', true) +
      '<p class="text-[11px] text-[var(--admin-text-muted)] mt-2">Creates a PENDING institutional account with the chosen role and emails a real invitation. ' +
      'Activate the account in User Management after the applicant has set a password.</p>';
  } else if (RESUMABLE.indexOf(st) !== -1) {
    html += button('provision-retry', 'Retry Provisioning…', true) +
      '<p class="text-[11px] text-[var(--admin-text-muted)] mt-2">A previous attempt did not finish. Retrying resumes safely from the saved step; nothing is created twice.</p>';
  } else if (st === 'completed') {
    html += '<p class="text-[11px] text-[var(--admin-text-muted)] mb-2">Account created (pending until activated in <a class="underline" href="users.html">User Management</a>).</p>' +
      (enabled ? button('provision-resend', status.invitation_status === 'sent' ? 'Resend Invitation…' : 'Retry Invitation Email…', status.invitation_status !== 'sent')
        : '<p class="admin-inline-note">Resending invitations is disabled until SUPABASE_INVITE_REDIRECT_URL is configured.</p>');
  } else {
    html += '<p id="provisioning-review-note" class="admin-inline-note">Provisioning stopped and needs manual review by an administrator (no automatic retry). ' +
      'Check the Supabase Auth user and institutional account for this email before taking further action.</p>';
  }
  body.innerHTML = html;
}

const INVITATION_LABELS = { not_sent: 'not sent', sent: 'sent', failed: 'delivery failed' };

const ERROR_HINTS = {
  AUTH_RATE_LIMITED: 'Supabase email rate limit reached. Wait and retry the invitation later.',
  AUTH_EMAIL_EXISTS: 'The applicant has already accepted an invitation (sign-in identity confirmed); no new invitation is needed.',
  AUTH_UNAVAILABLE: 'Supabase Auth was unavailable. Retry later.',
  AUTH_NOT_CONFIGURED: 'Supabase Auth admin access is not configured on the backend.',
  DB_UNAVAILABLE: 'The database was unavailable during the last attempt. Retry to resume.',
  AUTH_IDENTITY_CONFLICT: 'A sign-in identity with this email already exists and was not created by this request.',
  AUTH_IDENTITY_IN_USE: 'The sign-in identity is already linked to another institutional account.',
  DUPLICATE_ACCOUNT: 'An institutional account already exists for this applicant.',
  INVALID_APPLICATION_EMAIL: 'The application email is not valid for provisioning.'
};

function errorHint(code) {
  return 'Last error: ' + (ERROR_HINTS[code] || code);
}

function startProvision(mode) {
  const app = state.current;
  const prov = state.provisioning || {};
  const resend = mode === 'resend';
  const fixedRole = prov.requested_role;
  const fields = mode === 'new' ? [{ id: 'provision-role', label: 'Institutional role', type: 'select', required: true, options: [
    { value: 'student', label: 'Student', selected: true },
    { value: 'scholar', label: 'Scholar' },
    { value: 'pod_lead', label: 'Pod Lead' },
    { value: 'faculty', label: 'Faculty' }
  ] }] : [];
  const message = resend
    ? 'Send a new invitation email to ' + app.college_email + '. Earlier links stop working. No account data changes.'
    : mode === 'retry'
      ? 'Resume the unfinished provisioning for ' + app.college_email + ' (role ' + fixedRole + '). Completed steps are not repeated.'
      : 'This creates a Supabase Auth identity and a PENDING institutional account for ' + app.college_email +
        ' and sends a REAL invitation email. Only continue for a genuinely approved applicant.';
  confirmDialog({
    title: (resend ? 'Resend invitation · ' : mode === 'retry' ? 'Retry provisioning · ' : 'Provision account · ') + app.application_ref,
    message,
    confirmLabel: resend ? 'Send Invitation' : mode === 'retry' ? 'Retry' : 'Provision Account',
    fields,
    onConfirm: async (v) => {
      const body = { role: v['provision-role'] || fixedRole || 'student' };
      if (resend) body.resend_invitation = true;
      try {
        const res = await apiRequest(API + '/' + encodeURIComponent(app.application_id) + '/provision', { method: 'POST', body });
        const sent = res.provisioning_status === 'completed' && res.invitation_status === 'sent';
        toast(res.message || ('Provisioning status: ' + res.provisioning_status), sent ? 'success' : 'error');
        await refreshAfterMutation(app.application_id);
      } catch (err) {
        throw mutationError(err);
      }
    }
  });
}

/* ------------------------------------------------------------- Wiring */
function bindControls() {
  const search = $('app-search-input');
  const onSearch = debounce(() => {
    const value = search.value.trim();
    if (value && !SEARCH_ALLOWED.test(value)) {
      search.setCustomValidity('Use letters, digits, spaces and @ . _ + - only.');
      search.reportValidity();
      return;
    }
    search.setCustomValidity('');
    state.search = value;
    state.page = 1;
    loadList();
  }, 350);
  search.addEventListener('input', onSearch);

  [['status-filter', 'status'], ['category-filter', 'category'], ['sort-select', 'sort']].forEach(([id, key]) => {
    $(id).addEventListener('change', (e) => {
      state[key] = e.target.value;
      state.page = 1;
      loadList();
    });
  });

  const reset = () => {
    search.value = '';
    search.setCustomValidity('');
    Object.assign(state, { search: '', status: 'all', category: 'all', sort: 'date_desc', page: 1 });
    $('status-filter').value = 'all';
    $('category-filter').value = 'all';
    $('sort-select').value = 'date_desc';
    loadList();
  };
  $('clear-filters-btn').addEventListener('click', reset);
  $('empty-reset-btn').addEventListener('click', reset);
  $('retry-load-btn').addEventListener('click', loadList);
  $('apps-refresh-btn').addEventListener('click', () => {
    state.provisioningEnabled = null;
    loadList();
  });

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'view') openDetail(btn.dataset.id);
    else if (!state.current) return;
    else if (action === 'review') startReview();
    else if (STATUS_COPY[action]) startStatusChange(action);
    else if (action === 'provision') startProvision('new');
    else if (action === 'provision-retry') startProvision('retry');
    else if (action === 'provision-resend') startProvision('resend');
  });
}

(async function init() {
  const me = await requireActiveAdmin();
  if (!me) return;
  initModalDismissal();

  const params = new URLSearchParams(window.location.search);
  const preset = params.get('status');
  if (preset && APP_STATUS[preset]) {
    state.status = preset;
    $('status-filter').value = preset;
  }
  bindControls();
  await loadList();
  window.AIAC_APPLICATIONS_UI = { reload: loadList, state, closeDetail: () => closeModal('view-application-modal') };
})();
