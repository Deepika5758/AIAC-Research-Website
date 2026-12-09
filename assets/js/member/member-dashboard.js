/**
 * ============================================================================
 * AIAC Research Centre - Member Dashboard Controller (Phase 7B.7D)
 * ============================================================================
 *
 * Serves authenticated, active institutional members (Faculty, Pod Lead,
 * Scholar, Student) using ONLY the verified GET /api/v1/auth/me payload
 * returned by requireActiveMember().
 *
 * SECURITY & DATA INTEGRITY:
 * - Page stays hidden (html.aiac-auth-pending) until requireActiveMember()
 *   confirms an active institutional account via GET /api/v1/auth/me.
 * - Unauthenticated, pending, suspended, inactive, and unprovisioned accounts
 *   are blocked and redirected to auth/login.html.
 * - Faculty and Pod Lead receive zero Admin Portal privileges or links.
 * - Uses only real fields from /api/v1/auth/me; no mock research metrics.
 * ============================================================================
 */

import { requireActiveMember, ROLE_LABELS, handleAuthFailure } from '../auth/session-guard.js';
import { fetchMe, updateMyProfile } from '../auth/api-client.js';
import { signOut } from '../auth/auth-service.js';

const ROLE_WELCOME = {
  faculty: {
    eyebrow: 'FACULTY PORTAL // VERIFIED SESSION',
    message: 'Welcome to your AIAC Faculty workspace. Review your assigned research pod, browse public research projects and publications, and follow pod review guidelines.'
  },
  pod_lead: {
    eyebrow: 'POD LEAD PORTAL // VERIFIED SESSION',
    message: 'Welcome to your AIAC Pod Lead workspace. Check your assigned research pod details and access public pod, project, publication, and reproducibility resources.'
  },
  scholar: {
    eyebrow: 'SCHOLAR PORTAL // VERIFIED SESSION',
    message: 'Welcome to your AIAC Scholar workspace. View your active membership details, assigned research pod, and public research outputs and standards.'
  },
  student: {
    eyebrow: 'STUDENT PORTAL // VERIFIED SESSION',
    message: 'Welcome to your AIAC Student workspace. View your institutional membership status, pod assignment, and public research pods, projects, and publications.'
  },
  admin: {
    eyebrow: 'ADMIN MEMBER VIEW // VERIFIED SESSION',
    message: 'Signed in with Administrator role. Use the Admin Portal for user governance, application review, and pod assignment operations.'
  }
};

const ROLE_BADGE_CLASS = {
  admin: 'badge-role-admin',
  faculty: 'badge-role-faculty',
  pod_lead: 'badge-role-lead',
  scholar: 'badge-role-scholar',
  student: 'badge-role-student'
};

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function initLayoutControls() {
  const sidebar = document.getElementById('admin-sidebar');
  const toggleBtn = document.getElementById('sidebar-toggle-btn');
  const mobileToggleBtn = document.getElementById('mobile-sidebar-toggle-btn');
  const mobileCloseBtn = document.getElementById('mobile-sidebar-close-btn');
  const backdrop = document.getElementById('member-sidebar-backdrop');
  const profileBtn = document.getElementById('admin-profile-btn');
  const profileDropdown = document.getElementById('admin-profile-dropdown');

  if (sidebar && toggleBtn) {
    toggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const collapsed = sidebar.classList.toggle('collapsed');
      toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
  }

  function closeMobileSidebar() {
    if (!sidebar) return;
    sidebar.classList.remove('mobile-open');
    if (backdrop) backdrop.classList.remove('open');
    if (mobileToggleBtn) mobileToggleBtn.setAttribute('aria-expanded', 'false');
    document.body.style.overflow = '';
  }

  if (mobileToggleBtn && sidebar) {
    mobileToggleBtn.addEventListener('click', (e) => {
      e.preventDefault();
      sidebar.classList.add('mobile-open');
      if (backdrop) backdrop.classList.add('open');
      mobileToggleBtn.setAttribute('aria-expanded', 'true');
      document.body.style.overflow = 'hidden';
    });
  }
  if (mobileCloseBtn) mobileCloseBtn.addEventListener('click', closeMobileSidebar);
  if (backdrop) backdrop.addEventListener('click', closeMobileSidebar);

  if (profileBtn && profileDropdown) {
    profileBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = profileDropdown.classList.toggle('open');
      profileBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    document.addEventListener('click', (e) => {
      if (!profileDropdown.contains(e.target) && !profileBtn.contains(e.target)) {
        profileDropdown.classList.remove('open');
        profileBtn.setAttribute('aria-expanded', 'false');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        profileDropdown.classList.remove('open');
        closeMobileSidebar();
      }
    });
  }

  async function performLogout(e) {
    if (e) e.preventDefault();
    closeMobileSidebar();
    try {
      await signOut();
    } catch (_err) {
      // Proceed safely to login even if remote revocation fails
    }
    window.location.href = '../auth/login.html?logged_out=1';
  }

  document.querySelectorAll('a[href="#logout"], #member-signout-btn, #member-error-signout-btn').forEach((el) => {
    el.addEventListener('click', performLogout);
  });
}

function renderMemberProfile(me) {
  currentProfile = me;
  const roleLabel = ROLE_LABELS[me.role] || me.role;
  const welcome = ROLE_WELCOME[me.role] || {
    eyebrow: 'INSTITUTIONAL MEMBER PORTAL',
    message: 'Welcome to your AIAC Research Centre member workspace.'
  };

  setText('member-role-eyebrow', welcome.eyebrow);
  setText('member-welcome-heading', 'Welcome, ' + (me.full_name || 'Member'));
  setText('member-welcome-message', welcome.message);

  setText('member-full-name', me.full_name || '--');
  setText('member-email', me.email || '--');
  setText('member-account-status', me.account_status || '--');
  setText('member-usn-or-id', me.usn_or_employee_id || 'Not recorded');
  setText('member-department', me.department || 'Not recorded');

  const roleBadge = document.getElementById('member-role-badge');
  if (roleBadge) {
    roleBadge.className = 'admin-badge ' + (ROLE_BADGE_CLASS[me.role] || 'badge-role-student');
    roleBadge.textContent = roleLabel;
  }

  const statusBadge = document.getElementById('member-status-badge');
  if (statusBadge) {
    statusBadge.textContent = me.account_status === 'active' ? 'Active' : String(me.account_status || '--');
  }

  // Only Admin users get a link back to the Admin Dashboard; never shown to Faculty/Pod Lead.
  const actionsWrap = document.getElementById('member-welcome-actions');
  if (actionsWrap) {
    const existingAdminBtn = document.getElementById('member-admin-portal-link');
    if (existingAdminBtn) existingAdminBtn.remove();
    if (me.role === 'admin') {
      const adminLink = document.createElement('a');
      adminLink.id = 'member-admin-portal-link';
      adminLink.href = '../admin/index.html';
      adminLink.className = 'admin-btn admin-btn-primary admin-btn-sm font-mono text-[11px]';
      adminLink.textContent = 'Admin Dashboard →';
      actionsWrap.prepend(adminLink);
    }
  }

  // Assigned Research Pod (from GET /api/v1/auth/me)
  const podScopeLabel = {
    global: 'Global Scope',
    assigned: 'Pod-Scoped',
    none: 'Standard Scope'
  };
  setText('member-pod-scope-badge', podScopeLabel[me.pod_scope] || String(me.pod_scope || '--'));

  const podAssigned = document.getElementById('member-pod-assigned');
  const podEmpty = document.getElementById('member-pod-empty');
  const dirWrap = document.getElementById('member-directory-pods-wrap');
  const dirList = document.getElementById('member-directory-pods-list');

  if (me.assigned_pod && me.assigned_pod.pod_name) {
    setText('member-pod-badge', me.assigned_pod.pod_badge || 'ASSIGNED POD');
    setText('member-pod-name', me.assigned_pod.pod_name);
    if (podAssigned) podAssigned.classList.remove('hidden');
    if (podEmpty) podEmpty.classList.add('hidden');
  } else {
    if (podAssigned) podAssigned.classList.add('hidden');
    if (podEmpty) podEmpty.classList.remove('hidden');
  }

  if (dirWrap && dirList) {
    dirList.textContent = '';
    if (Array.isArray(me.pods) && me.pods.length > 0) {
      me.pods.forEach((p) => {
        const li = document.createElement('li');
        li.className = 'font-mono text-[11px] text-[#334155] dark:text-[#cbd5e1]';
        li.textContent = [p.pod_badge, p.pod_name, p.assignment_role ? '(' + p.assignment_role + ')' : ''].filter(Boolean).join(' · ');
        dirList.appendChild(li);
      });
      dirWrap.classList.remove('hidden');
      if (podAssigned && podEmpty) {
        podAssigned.classList.remove('hidden');
        podEmpty.classList.add('hidden');
      }
    } else {
      dirWrap.classList.add('hidden');
    }
  }

  // Permissions list from GET /api/v1/auth/me
  const permsEl = document.getElementById('member-permissions-list');
  if (permsEl) {
    permsEl.textContent = '';
    const perms = Array.isArray(me.permissions) ? me.permissions : [];
    if (!perms.length) {
      const span = document.createElement('span');
      span.className = 'text-xs text-[#64748b]';
      span.textContent = 'No permissions reported.';
      permsEl.appendChild(span);
    } else {
      perms.forEach((perm) => {
        const badge = document.createElement('span');
        badge.className = 'px-2.5 py-1 rounded bg-[#f1f5f9] dark:bg-[#111a2e] border border-[#e2e8f0] dark:border-[#1e293b] text-[#334155] dark:text-[#cbd5e1]';
        badge.textContent = perm;
        permsEl.appendChild(badge);
      });
    }
  }
}

// ------------------------------------------------------------------------------
// Edit Profile (self-service). The server is authoritative: PATCH
// /api/v1/auth/me accepts ONLY `department`, identifies the account from the
// access token, and rejects every other field. Client checks below only give
// faster feedback; they are not a security boundary.
// ------------------------------------------------------------------------------

const DEPARTMENT_MAX = 120;
const DEPARTMENT_PATTERN = /^[\p{L}\p{N}](?:[\p{L}\p{N} .,&()\/'-]*[\p{L}\p{N}.)])?$/u;
let currentProfile = null;
let profileSaving = false;

function normaliseDepartment(raw) {
  return String(raw || '').split(/\s+/).filter(Boolean).join(' ');
}

function validateDepartment(value) {
  if (!value) return '';
  if (value.length > DEPARTMENT_MAX) return 'Department must be at most ' + DEPARTMENT_MAX + ' characters.';
  if (!DEPARTMENT_PATTERN.test(value)) {
    return "Department may contain only letters, digits, spaces and . , & ( ) / ' - (starting with a letter or digit).";
  }
  return '';
}

function setProfileFeedback(kind, message) {
  const el = document.getElementById('member-profile-feedback');
  if (!el) return;
  const styles = {
    success: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300',
    error: 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300',
    info: 'border-[#e2e8f0] bg-[#f8fafc] text-[#334155] dark:border-[#1e293b] dark:bg-[#060913] dark:text-[#cbd5e1]'
  };
  el.className = 'text-xs rounded-md px-3 py-2 border ' + (styles[kind] || styles.info);
  el.textContent = message || '';
  el.classList.toggle('hidden', !message);
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
}

function setProfileEditing(editing) {
  const form = document.getElementById('member-profile-form');
  const btn = document.getElementById('member-edit-profile-btn');
  const input = document.getElementById('member-department-input');
  if (!form || !btn) return;
  form.classList.toggle('hidden', !editing);
  btn.setAttribute('aria-expanded', editing ? 'true' : 'false');
  btn.disabled = editing;
  if (editing && input) {
    input.value = (currentProfile && currentProfile.department) || '';
    input.removeAttribute('aria-invalid');
    input.focus();
  }
}

function setProfileSaving(saving) {
  profileSaving = saving;
  const save = document.getElementById('member-profile-save-btn');
  const cancel = document.getElementById('member-profile-cancel-btn');
  const input = document.getElementById('member-department-input');
  if (save) {
    save.disabled = saving;
    save.textContent = saving ? 'Saving…' : 'Save Changes';
  }
  if (cancel) cancel.disabled = saving;
  if (input) input.readOnly = saving;
  const form = document.getElementById('member-profile-form');
  if (form) form.setAttribute('aria-busy', saving ? 'true' : 'false');
}

async function submitProfile(event) {
  event.preventDefault();
  if (profileSaving) return;
  const input = document.getElementById('member-department-input');
  const department = normaliseDepartment(input ? input.value : '');
  const problem = validateDepartment(department);
  if (problem) {
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
    }
    setProfileFeedback('error', problem);
    return;
  }
  if (input) input.removeAttribute('aria-invalid');
  if (currentProfile && (currentProfile.department || '') === department) {
    setProfileEditing(false);
    setProfileFeedback('info', 'No changes to save.');
    return;
  }

  setProfileFeedback('', '');
  setProfileSaving(true);
  try {
    // Server returns the refreshed profile read back from the database.
    const me = await updateMyProfile({ department: department || null });
    renderMemberProfile(me);
    setProfileEditing(false);
    setProfileFeedback('success', 'Profile updated. Department saved to your institutional account.');
  } catch (err) {
    if (handleAuthFailure(err)) return;
    setProfileFeedback('error', (err && err.message) || 'Unable to update your profile. Please try again.');
  } finally {
    setProfileSaving(false);
  }
}

function initProfileEditor() {
  const btn = document.getElementById('member-edit-profile-btn');
  const form = document.getElementById('member-profile-form');
  const cancel = document.getElementById('member-profile-cancel-btn');
  if (btn) btn.addEventListener('click', () => { setProfileFeedback('', ''); setProfileEditing(true); });
  if (cancel) cancel.addEventListener('click', () => {
    setProfileEditing(false);
    setProfileFeedback('', '');
    if (btn) btn.focus();
  });
  if (form) {
    form.addEventListener('submit', submitProfile);
    form.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !profileSaving && cancel) cancel.click();
    });
  }
}

function setLoading(isLoading) {
  const el = document.getElementById('member-loading-state');
  if (el) el.classList.toggle('hidden', !isLoading);
}

function setError(message) {
  const el = document.getElementById('member-error-state');
  const msgEl = document.getElementById('member-error-message');
  if (msgEl && message) msgEl.textContent = message;
  if (el) el.classList.toggle('hidden', !message);
}

async function refreshMemberProfile() {
  setError('');
  setLoading(true);
  try {
    const me = await fetchMe();
    setLoading(false);
    renderMemberProfile(me);
  } catch (err) {
    setLoading(false);
    if (handleAuthFailure(err)) return;
    setError((err && err.message) || 'Unable to refresh your AIAC profile.');
  }
}

async function initMemberDashboard() {
  initLayoutControls();
  setLoading(true);
  const me = await requireActiveMember();
  setLoading(false);
  if (!me) return;

  renderMemberProfile(me);
  initProfileEditor();

  const refreshBtn = document.getElementById('member-refresh-btn');
  const retryBtn = document.getElementById('member-error-retry-btn');
  if (refreshBtn) refreshBtn.addEventListener('click', refreshMemberProfile);
  if (retryBtn) retryBtn.addEventListener('click', refreshMemberProfile);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initMemberDashboard);
} else {
  initMemberDashboard();
}
