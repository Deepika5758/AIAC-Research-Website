/**
 * ============================================================================
 * AIAC Admin Dashboard - Live backend data (Phase 7B.6)
 * ============================================================================
 * Statistics come only from existing API responses:
 *  - GET /api/v1/admin/applications?page_size=5  -> summary + latest 5
 *  - GET /api/v1/admin/users?summary=true&page_size=1 -> account summary
 *  - GET /api/v1/admin/pods -> research pods
 * Nothing is invented: a section whose request fails shows an error state.
 * ============================================================================
 */

import { apiRequest } from '../auth/api-client.js';
import { requireActiveAdmin, handleAuthFailure } from '../auth/session-guard.js';
import { escapeHtml, badge, APP_STATUS, formatDate, show } from './admin-ui.js';

const ICONS = {
  doc: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>',
  users: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"/>',
  check: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>',
  pods: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/>'
};

function statCard(item) {
  const open = item.href ? '<a href="' + escapeHtml(item.href) + '" class="admin-stat-card admin-stat-card-link">' : '<div class="admin-stat-card">';
  const close = item.href ? '</a>' : '</div>';
  return open +
    '<div class="admin-stat-header"><span class="admin-stat-label">' + escapeHtml(item.label) + '</span>' +
    '<span class="admin-stat-icon ' + escapeHtml(item.tone) + '" aria-hidden="true"><svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">' + item.icon + '</svg></span></div>' +
    '<div class="admin-stat-value-row"><strong class="admin-stat-value" id="' + escapeHtml(item.id) + '">' + escapeHtml(item.value) + '</strong></div>' +
    close;
}

function loadingGrid(id, count) {
  const grid = document.getElementById(id);
  if (!grid) return;
  grid.setAttribute('aria-busy', 'true');
  grid.innerHTML = Array.from({ length: count }, () =>
    '<div class="admin-stat-card"><div class="admin-skeleton h-3 w-24 mb-3"></div><div class="admin-skeleton h-6 w-12"></div></div>').join('');
}

function errorBlock(message) {
  return '<p class="admin-empty-state">' + escapeHtml(message) + '</p>';
}

function renderApplications(data) {
  const s = data.summary;
  const grid = document.getElementById('dashboard-app-grid');
  grid.setAttribute('aria-busy', 'false');
  grid.innerHTML = [
    { id: 'stat-total-applications', label: 'Total Applications', value: s.total, tone: 'blue', icon: ICONS.doc, href: 'applications.html' },
    { id: 'stat-submitted', label: 'Submitted', value: s.submitted, tone: 'cyan', icon: ICONS.doc, href: 'applications.html?status=submitted' },
    { id: 'stat-under-review', label: 'Under Review', value: s.under_review, tone: 'amber', icon: ICONS.doc, href: 'applications.html?status=under_review' },
    { id: 'stat-shortlisted', label: 'Shortlisted', value: s.shortlisted, tone: 'purple', icon: ICONS.doc, href: 'applications.html?status=shortlisted' },
    { id: 'stat-approved', label: 'Approved', value: s.approved, tone: 'emerald', icon: ICONS.check, href: 'applications.html?status=approved' },
    { id: 'stat-rejected', label: 'Rejected', value: s.rejected, tone: 'rose', icon: ICONS.doc, href: 'applications.html?status=rejected' }
  ].map(statCard).join('');

  const overview = document.getElementById('application-overview');
  if (!s.total) {
    overview.innerHTML = '<p class="admin-empty-state">No applications have been submitted yet.</p>';
  } else {
    const colors = { submitted: 'blue', under_review: 'amber', shortlisted: 'purple', approved: 'emerald', rejected: 'rose' };
    overview.innerHTML = '<div class="admin-status-overview">' +
      Object.keys(APP_STATUS).map((key) => {
        const count = s[key] || 0;
        const pct = Math.round((count / s.total) * 100);
        return '<div class="admin-status-row">' +
          '<div class="admin-status-row-label"><span>' + escapeHtml(APP_STATUS[key].label) + '</span><strong>' + count + '</strong></div>' +
          '<div class="admin-progress-track" role="progressbar" aria-label="' + escapeHtml(APP_STATUS[key].label) + ' applications" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '">' +
          '<span class="admin-progress-fill ' + colors[key] + '" style="width:' + pct + '%"></span></div></div>';
      }).join('') +
      '</div><div class="admin-overview-total"><span>Total applications</span><strong>' + s.total + '</strong></div>';
  }

  const recent = document.getElementById('recent-activity');
  if (!data.items.length) {
    recent.innerHTML = '<p class="admin-empty-state">No applications yet.</p>';
    return;
  }
  recent.innerHTML = '<ul class="admin-activity-list">' + data.items.map((app) =>
    '<li class="admin-activity-item"><div class="admin-activity-marker" aria-hidden="true"></div>' +
      '<div class="admin-activity-body"><p><strong>' + escapeHtml(app.full_name) + '</strong> · ' + escapeHtml(app.application_ref) + '</p>' +
      '<span>' + escapeHtml(app.program) + ' · ' + escapeHtml(app.study_year) + '</span></div>' +
      '<div class="admin-activity-meta">' + badge(APP_STATUS, app.status) +
      '<time datetime="' + escapeHtml(app.submitted_at) + '">' + escapeHtml(formatDate(app.submitted_at)) + '</time></div></li>'
  ).join('') + '</ul>';
}

function renderAccounts(users, pods) {
  const grid = document.getElementById('dashboard-account-grid');
  grid.setAttribute('aria-busy', 'false');
  const cards = [];
  if (users) {
    const s = users.summary || { total: users.total, active: 0, pending: 0, inactive: 0, suspended: 0 };
    cards.push(
      { id: 'stat-total-accounts', label: 'Total Accounts', value: s.total, tone: 'blue', icon: ICONS.users, href: 'users.html' },
      { id: 'stat-active-accounts', label: 'Active Accounts', value: s.active, tone: 'emerald', icon: ICONS.check, href: 'users.html?status=active' },
      { id: 'stat-pending-accounts', label: 'Pending', value: s.pending, tone: 'amber', icon: ICONS.users, href: 'users.html?status=pending' },
      { id: 'stat-inactive-accounts', label: 'Inactive', value: s.inactive, tone: 'cyan', icon: ICONS.users, href: 'users.html?status=inactive' },
      { id: 'stat-suspended-accounts', label: 'Suspended', value: s.suspended, tone: 'rose', icon: ICONS.users, href: 'users.html?status=suspended' }
    );
  }
  if (pods) {
    cards.push({ id: 'stat-research-pods', label: 'Research Pods', value: pods.items.length, tone: 'purple', icon: ICONS.pods });
  }
  grid.innerHTML = cards.map(statCard).join('') +
    (!users ? '<div class="admin-stat-card">' + errorBlock('Account statistics unavailable.') + '</div>' : '') +
    (!pods ? '<div class="admin-stat-card">' + errorBlock('Pod list unavailable.') + '</div>' : '');

  const research = document.getElementById('research-overview');
  if (!pods) {
    research.innerHTML = errorBlock('Research pods could not be loaded.');
  } else if (!pods.items.length) {
    research.innerHTML = '<p class="admin-empty-state" id="pods-empty-state">No research pods exist in the database yet. ' +
      'Pod records (public.pods) are seeded by the research data owner; pod assignment becomes available once they exist.</p>';
  } else {
    research.innerHTML = '<div class="admin-research-pods">' + pods.items.map((pod) =>
      '<div class="admin-pod-row"><div class="admin-pod-heading"><span>' + escapeHtml(pod.badge) + ' · ' + escapeHtml(pod.name) + '</span></div></div>'
    ).join('') + '</div>';
  }
}

function renderQuickActions() {
  const actions = [
    { label: 'Applications', detail: 'Review and decide applications', href: 'applications.html', tone: 'amber', icon: ICONS.doc },
    { label: 'Manage Users', detail: 'Roles, status and pod assignment', href: 'users.html', tone: 'blue', icon: ICONS.users },
    { label: 'View Pods', detail: 'Open public pod directory', href: '../pods.html', tone: 'purple', icon: ICONS.pods }
  ];
  document.getElementById('quick-actions').innerHTML = actions.map((a) =>
    '<a class="admin-quick-action" href="' + escapeHtml(a.href) + '">' +
      '<span class="admin-quick-icon ' + a.tone + '" aria-hidden="true"><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">' + a.icon + '</svg></span>' +
      '<span class="admin-quick-copy"><strong>' + escapeHtml(a.label) + '</strong><small>' + escapeHtml(a.detail) + '</small></span>' +
      '<span class="admin-quick-arrow" aria-hidden="true">→</span></a>').join('');
}

function renderDate() {
  const el = document.getElementById('dashboard-current-date');
  if (!el) return;
  const now = new Date();
  el.dateTime = now.toISOString();
  el.textContent = new Intl.DateTimeFormat(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(now);
}

async function load() {
  const errorBox = document.getElementById('dashboard-error');
  show(errorBox, false);
  loadingGrid('dashboard-app-grid', 6);
  loadingGrid('dashboard-account-grid', 6);
  document.getElementById('application-overview').innerHTML = '<p class="admin-empty-state">Loading…</p>';
  document.getElementById('research-overview').innerHTML = '<p class="admin-empty-state">Loading…</p>';
  document.getElementById('recent-activity').innerHTML = '<p class="admin-empty-state">Loading…</p>';

  const [apps, users, pods] = await Promise.allSettled([
    apiRequest('/api/v1/admin/applications?page=1&page_size=5&sort=date_desc'),
    apiRequest('/api/v1/admin/users?summary=true&page=1&page_size=1'),
    apiRequest('/api/v1/admin/pods')
  ]);
  for (const r of [apps, users, pods]) {
    if (r.status === 'rejected' && handleAuthFailure(r.reason)) return;
  }

  const failures = [apps, users, pods].filter((r) => r.status === 'rejected').map((r) => r.reason.message);
  if (failures.length) {
    errorBox.textContent = 'Some data could not be loaded: ' + Array.from(new Set(failures)).join(' ');
    show(errorBox, true);
  }

  if (apps.status === 'fulfilled') {
    renderApplications(apps.value);
  } else {
    const grid = document.getElementById('dashboard-app-grid');
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = '<div class="admin-stat-card">' + errorBlock('Application statistics unavailable.') + '</div>';
    document.getElementById('application-overview').innerHTML = errorBlock('Application overview unavailable.');
    document.getElementById('recent-activity').innerHTML = errorBlock('Recent applications unavailable.');
  }
  renderAccounts(users.status === 'fulfilled' ? users.value : null, pods.status === 'fulfilled' ? pods.value : null);
}

(async function init() {
  const me = await requireActiveAdmin();
  if (!me) return;
  renderDate();
  renderQuickActions();
  document.getElementById('dashboard-refresh-btn').addEventListener('click', load);
  await load();
  window.AIAC_DASHBOARD = { reload: load };
})();
