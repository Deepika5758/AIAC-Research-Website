/**
 * ============================================================================
 * AIAC Admin - User Management (Phase 7B.6, live backend)
 * ============================================================================
 * Endpoints (Admin-only, authorized and audited server-side):
 *   GET    /api/v1/admin/users                 list (+summary) with filters
 *   GET    /api/v1/admin/users/{id}            detail
 *   PATCH  /api/v1/admin/users/{id}/role       non-admin roles (Idempotency-Key)
 *   PATCH  /api/v1/admin/users/{id}/status     (Idempotency-Key)
 *   PUT    /api/v1/admin/users/{id}/pod        assign pod (Idempotency-Key)
 *   DELETE /api/v1/admin/users/{id}/pod        remove pod (Idempotency-Key)
 *   GET    /api/v1/admin/pods                  pod options
 * Self-modification and last-admin rules are shown here for clarity, but the
 * backend enforces them; its errors are always displayed as returned.
 * ============================================================================
 */

import { apiRequest, buildQuery, newIdempotencyKey } from '../auth/api-client.js';
import { requireActiveAdmin, handleAuthFailure, ROLE_LABELS } from '../auth/session-guard.js';
import {
  escapeHtml, badge, ACCOUNT_STATUS, ROLE_BADGE, formatDate, setText, show, toast, openModal,
  initModalDismissal, confirmDialog, renderPagination, debounce, SEARCH_ALLOWED
} from './admin-ui.js';

const API = '/api/v1/admin/users';
const PAGE_SIZE = 10;

// Allowed account status transitions (mirrors admin_set_account_status).
const STATUS_ACTIONS = {
  pending: [{ to: 'active', label: 'Activate' }, { to: 'inactive', label: 'Deactivate' }],
  active: [{ to: 'suspended', label: 'Suspend' }, { to: 'inactive', label: 'Deactivate' }],
  suspended: [{ to: 'active', label: 'Reactivate' }, { to: 'inactive', label: 'Deactivate' }],
  inactive: [{ to: 'active', label: 'Reactivate' }]
};

const state = {
  me: null,
  page: 1,
  role: 'all',
  status: 'all',
  sort: 'name_asc',
  search: '',
  current: null,
  pods: null,
  loadSeq: 0
};

const $ = (id) => document.getElementById(id);

function roleBadge(role) {
  if (!role) return '<span class="admin-badge admin-badge-inactive">No role</span>';
  return '<span class="admin-badge ' + (ROLE_BADGE[role] || '') + '">' + escapeHtml(ROLE_LABELS[role] || role) + '</span>';
}

function podLabel(pod) {
  if (!pod) return 'No pod';
  return [pod.pod_badge, pod.pod_name].filter(Boolean).join(' · ') || 'Assigned pod';
}

/* ------------------------------------------------------------ List view */
function setListState(mode, message) {
  show('users-loading-state', mode === 'loading');
  show('users-error-state', mode === 'error');
  show('users-data-region', mode === 'data' || mode === 'empty');
  show('table-empty-state', mode === 'empty');
  if (mode === 'error') $('users-error-message').textContent = message || 'The user service could not be reached.';
}

function viewButton(u) {
  return '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="view-user" data-id="' +
    escapeHtml(u.user_id) + '" aria-label="View ' + escapeHtml(u.full_name) + '">View</button>';
}

function renderRows(items) {
  const meId = state.me && state.me.user_id;
  $('users-table-body').innerHTML = items.map((u) =>
    '<tr>' +
      '<td class="hidden xl:table-cell font-mono text-[10px] text-[var(--admin-text-muted)]">' + escapeHtml(String(u.user_id).slice(0, 8)) + '…</td>' +
      '<td><div class="font-semibold text-[var(--admin-text-main)]">' + escapeHtml(u.full_name) + (u.user_id === meId ? ' <span class="text-[10px] font-mono text-blue-600">(you)</span>' : '') + '</div>' +
        '<div class="text-[11px] font-mono text-[var(--admin-text-muted)] break-all">' + escapeHtml(u.email) + '</div></td>' +
      '<td>' + roleBadge(u.role) + '</td>' +
      '<td><div class="text-xs">' + escapeHtml(u.department || '—') + '</div><div class="text-[11px] text-[var(--admin-text-muted)]">' + escapeHtml(podLabel(u.assigned_pod)) + '</div></td>' +
      '<td>' + badge(ACCOUNT_STATUS, u.account_status) + '</td>' +
      '<td class="hidden xl:table-cell font-mono text-xs">' + escapeHtml(formatDate(u.created_at)) + '</td>' +
      '<td class="text-right">' + viewButton(u) + '</td>' +
    '</tr>').join('');

  $('users-card-list').innerHTML = items.map((u) =>
    '<li class="p-4 space-y-2"><div class="flex items-start justify-between gap-2"><div>' +
      '<div class="font-semibold text-sm text-[var(--admin-text-main)]">' + escapeHtml(u.full_name) + '</div>' +
      '<div class="text-[11px] font-mono text-[var(--admin-text-muted)] break-all">' + escapeHtml(u.email) + '</div></div>' +
      badge(ACCOUNT_STATUS, u.account_status) + '</div>' +
      '<div class="flex items-center justify-between gap-2">' + roleBadge(u.role) + viewButton(u) + '</div></li>').join('');
}

function renderSummary(summary, total) {
  const s = summary || {};
  setText('stat-total-users', s.total != null ? s.total : total);
  setText('stat-active-users', s.active);
  setText('stat-pending-users', s.pending);
  setText('stat-inactive-users', s.inactive);
  setText('stat-suspended-users', s.suspended);
}

async function loadList() {
  const seq = ++state.loadSeq;
  setListState('loading');
  $('pagination-info').textContent = 'Loading…';
  const query = buildQuery({
    page: state.page, page_size: PAGE_SIZE, role: state.role, status: state.status,
    sort: state.sort, search: state.search, summary: 'true'
  });
  try {
    const data = await apiRequest(API + query);
    if (seq !== state.loadSeq) return;
    renderSummary(data.summary, data.total);
    renderRows(data.items);
    setListState(data.items.length ? 'data' : 'empty');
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
async function loadPods() {
  if (state.pods) return state.pods;
  const res = await apiRequest('/api/v1/admin/pods');
  state.pods = res.items || [];
  return state.pods;
}

async function countOtherActiveAdmins(userId) {
  const res = await apiRequest(API + buildQuery({ role: 'admin', status: 'active', page: 1, page_size: 100 }));
  return res.items.filter((u) => u.user_id !== userId).length;
}

async function renderManagement(u) {
  const isSelf = state.me && u.user_id === state.me.user_id;
  show('view-user-self-note', isSelf);

  let lastAdmin = false;
  if (u.role === 'admin' && u.account_status === 'active' && !isSelf) {
    try {
      lastAdmin = (await countOtherActiveAdmins(u.user_id)) === 0;
    } catch (err) {
      if (handleAuthFailure(err)) return;
    }
  }
  if (!state.current || state.current.user_id !== u.user_id) return;

  // Role
  const roleSelect = $('manage-role-select');
  const roleBtn = $('manage-role-btn');
  roleSelect.value = u.role && u.role !== 'admin' ? u.role : 'student';
  const roleLocked = isSelf || lastAdmin;
  roleSelect.disabled = roleLocked;
  roleBtn.disabled = roleLocked;
  roleBtn.title = isSelf ? 'You cannot change your own role.' : lastAdmin ? 'The last active Administrator cannot be demoted.' : '';

  // Status
  const actions = STATUS_ACTIONS[u.account_status] || [];
  $('manage-status-buttons').innerHTML = actions.length ? actions.map((a) => {
    const blocked = isSelf || (lastAdmin && a.to !== 'active');
    return '<button type="button" class="admin-btn admin-btn-sm ' + (a.to === 'active' ? 'admin-btn-primary' : a.to === 'suspended' ? 'admin-btn-danger' : 'admin-btn-secondary') +
      '" data-action="set-status" data-status="' + a.to + '"' + (blocked ? ' disabled title="' +
      (isSelf ? 'You cannot change your own status.' : 'The last active Administrator cannot be suspended or deactivated.') + '"' : '') + '>' + escapeHtml(a.label) + '</button>';
  }).join('') : '<span class="text-[11px] text-[var(--admin-text-muted)]">No status changes available.</span>';
  if (lastAdmin) {
    $('manage-status-buttons').insertAdjacentHTML('beforeend', '<p class="admin-inline-note w-full">This is the last active Administrator: demotion, suspension and deactivation are blocked.</p>');
  }

  // Pod
  const podBody = $('manage-pod-body');
  podBody.innerHTML = '<span class="admin-spinner w-4 h-4" aria-hidden="true"></span>';
  let pods;
  try {
    pods = await loadPods();
  } catch (err) {
    if (handleAuthFailure(err)) return;
    podBody.innerHTML = '<div class="admin-inline-error" role="alert">Pods could not be loaded: ' + escapeHtml(err.message) + '</div>';
    return;
  }
  if (!state.current || state.current.user_id !== u.user_id) return;
  const current = u.assigned_pod ? u.assigned_pod.pod_id : '';
  if (!pods.length) {
    podBody.innerHTML = '<span class="text-xs">' + escapeHtml(podLabel(u.assigned_pod)) + '</span>' +
      '<p id="user-pods-empty" class="admin-inline-note w-full">No research pods exist in the database yet, so pod assignment is unavailable. ' +
      'Pod records (public.pods) must be seeded by the research data owner first.</p>';
    return;
  }
  podBody.innerHTML =
    '<select id="manage-pod-select" class="admin-select text-xs py-1.5 w-56" aria-label="Research pod">' +
      '<option value="">Select a pod…</option>' +
      pods.map((p) => '<option value="' + escapeHtml(p.pod_id) + '"' + (p.pod_id === current ? ' selected' : '') + '>' +
        escapeHtml(p.badge + ' · ' + p.name) + '</option>').join('') +
    '</select>' +
    '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="assign-pod">Assign Pod…</button>' +
    (current ? '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="remove-pod">Remove Pod…</button>' : '');
}

function renderDetail(u) {
  state.current = u;
  const parts = String(u.full_name || '?').trim().split(/\s+/);
  setText('view-user-avatar', ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase());
  setText('view-user-name', u.full_name);
  setText('view-user-email', u.email);
  setText('view-user-id', 'ID ' + u.user_id);
  $('view-user-role-badge').innerHTML = roleBadge(u.role);
  $('view-user-status-badge').innerHTML = badge(ACCOUNT_STATUS, u.account_status);
  setText('view-user-usn', u.usn_or_employee_id);
  setText('view-user-date', formatDate(u.created_at, true));
  setText('view-user-dept', u.department);
  setText('view-user-pod', podLabel(u.assigned_pod));
  setText('view-user-category', u.account_category);
  setText('view-user-activated', formatDate(u.activated_at, true));
  renderManagement(u);
}

async function openUser(id) {
  state.current = null;
  openModal('view-user-modal');
  setText('view-user-name', 'Loading…');
  $('manage-status-buttons').innerHTML = '';
  $('manage-pod-body').innerHTML = '';
  try {
    renderDetail(await apiRequest(API + '/' + encodeURIComponent(id)));
  } catch (err) {
    if (handleAuthFailure(err)) return;
    setText('view-user-name', 'Could not load user');
    $('manage-status-buttons').innerHTML = '<div class="admin-inline-error w-full" role="alert">' + escapeHtml(err.message) + '</div>';
  }
}

async function refreshAfterMutation(id) {
  await loadList();
  try {
    renderDetail(await apiRequest(API + '/' + encodeURIComponent(id)));
  } catch (err) {
    handleAuthFailure(err);
  }
}

function mutationError(err) {
  if (handleAuthFailure(err)) return new Error('Session ended.');
  return err;
}

/* --------------------------------------------------------------- Actions */
function startRoleChange() {
  const u = state.current;
  const role = $('manage-role-select').value;
  if (role === u.role) {
    toast('The account already has the ' + ROLE_LABELS[role] + ' role.', 'error');
    return;
  }
  const key = newIdempotencyKey();
  confirmDialog({
    title: 'Change role · ' + u.full_name,
    message: 'Change role from ' + (ROLE_LABELS[u.role] || 'none') + ' to ' + ROLE_LABELS[role] + '. ' +
      (u.role === 'admin' ? 'This removes Administrator access. ' : '') + 'The change is audited.',
    confirmLabel: 'Change Role',
    danger: u.role === 'admin',
    fields: [{ id: 'role-reason', label: 'Reason (optional)', maxLength: 300 }],
    onConfirm: async (v) => {
      try {
        const res = await apiRequest(API + '/' + encodeURIComponent(u.user_id) + '/role', {
          method: 'PATCH', idempotencyKey: key, body: { role, reason: v['role-reason'] || null }
        });
        toast((res.message || 'Role updated.') + ' Now: ' + ROLE_LABELS[res.role] + '.');
        await refreshAfterMutation(u.user_id);
      } catch (err) {
        throw mutationError(err);
      }
    }
  });
}

function startStatusChange(target) {
  const u = state.current;
  const action = (STATUS_ACTIONS[u.account_status] || []).find((a) => a.to === target);
  if (!action) return;
  const needsReason = target === 'suspended' || target === 'inactive';
  const key = newIdempotencyKey();
  confirmDialog({
    title: action.label + ' account · ' + u.full_name,
    message: 'Change account status from ' + ACCOUNT_STATUS[u.account_status].label + ' to ' + ACCOUNT_STATUS[target].label + '.' +
      (needsReason ? ' The user will lose portal access immediately.' : ' The user will be able to sign in to the portal.'),
    confirmLabel: action.label,
    danger: needsReason,
    fields: [{ id: 'status-reason', label: needsReason ? 'Reason' : 'Reason (optional)', required: needsReason, minLength: 5, maxLength: 300,
      placeholder: needsReason ? 'Required, 5-300 characters' : '' }],
    onConfirm: async (v) => {
      try {
        const res = await apiRequest(API + '/' + encodeURIComponent(u.user_id) + '/status', {
          method: 'PATCH', idempotencyKey: key, body: { status: target, reason: v['status-reason'] || null }
        });
        toast((res.message || 'Status updated.') + ' Now: ' + ACCOUNT_STATUS[res.account_status].label + '.');
        await refreshAfterMutation(u.user_id);
      } catch (err) {
        throw mutationError(err);
      }
    }
  });
}

function startPodChange(remove) {
  const u = state.current;
  const select = $('manage-pod-select');
  const podId = select ? select.value : '';
  if (!remove && !podId) {
    toast('Select a pod first.', 'error');
    return;
  }
  const pod = (state.pods || []).find((p) => p.pod_id === podId);
  const key = newIdempotencyKey();
  confirmDialog({
    title: (remove ? 'Remove pod · ' : 'Assign pod · ') + u.full_name,
    message: remove ? 'Remove ' + u.full_name + ' from ' + podLabel(u.assigned_pod) + '.'
      : 'Assign ' + u.full_name + ' to ' + (pod ? pod.badge + ' · ' + pod.name : 'the selected pod') + '.' +
        (u.assigned_pod ? ' This replaces the current assignment (' + podLabel(u.assigned_pod) + ').' : ''),
    confirmLabel: remove ? 'Remove Pod' : 'Assign Pod',
    danger: remove,
    onConfirm: async () => {
      try {
        const res = await apiRequest(API + '/' + encodeURIComponent(u.user_id) + '/pod', remove
          ? { method: 'DELETE', idempotencyKey: key }
          : { method: 'PUT', idempotencyKey: key, body: { pod_id: podId } });
        toast(res.message || (remove ? 'Pod removed.' : 'Pod assigned.'));
        await refreshAfterMutation(u.user_id);
      } catch (err) {
        throw mutationError(err);
      }
    }
  });
}

/* ------------------------------------------------------------- Wiring */
function bindControls() {
  const search = $('user-search-input');
  search.addEventListener('input', debounce(() => {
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
  }, 350));

  [['role-filter', 'role'], ['status-filter', 'status'], ['sort-select', 'sort']].forEach(([id, key]) => {
    $(id).addEventListener('change', (e) => {
      state[key] = e.target.value;
      state.page = 1;
      loadList();
    });
  });

  const reset = () => {
    search.value = '';
    search.setCustomValidity('');
    Object.assign(state, { search: '', role: 'all', status: 'all', sort: 'name_asc', page: 1 });
    $('role-filter').value = 'all';
    $('status-filter').value = 'all';
    $('sort-select').value = 'name_asc';
    loadList();
  };
  $('clear-filters-btn').addEventListener('click', reset);
  $('empty-reset-btn').addEventListener('click', reset);
  $('users-retry-btn').addEventListener('click', loadList);
  $('users-refresh-btn').addEventListener('click', () => {
    state.pods = null;
    loadList();
  });
  $('manage-role-btn').addEventListener('click', startRoleChange);

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === 'view-user') openUser(btn.dataset.id);
    else if (!state.current) return;
    else if (action === 'set-status') startStatusChange(btn.dataset.status);
    else if (action === 'assign-pod') startPodChange(false);
    else if (action === 'remove-pod') startPodChange(true);
  });
}

(async function init() {
  const me = await requireActiveAdmin();
  if (!me) return;
  state.me = me;
  initModalDismissal();
  const preset = new URLSearchParams(window.location.search).get('status');
  if (preset && ACCOUNT_STATUS[preset]) {
    state.status = preset;
    $('status-filter').value = preset;
  }
  bindControls();
  await loadList();
  window.AIAC_USERS_UI = { reload: loadList, state };
})();
