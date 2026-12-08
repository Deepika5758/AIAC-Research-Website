/**
 * ============================================================================
 * AIAC Research Centre - Session & Role Guard (Phase 7B.6)
 * ============================================================================
 *
 * Decides what a signed-in browser may see, using ONLY the backend response
 * of GET /api/v1/auth/me. Roles in JWT metadata, localStorage or the URL are
 * never trusted. Every protected page calls requireActiveAdmin() on load and
 * the backend still authorizes every API call independently.
 * ============================================================================
 */

import { getSession, signOut, onAuthStateChange } from './auth-service.js';
import { fetchMe } from './api-client.js';

export const INSTITUTIONAL_ROLES = ['admin', 'faculty', 'pod_lead', 'scholar', 'student'];

export const ROLE_LABELS = {
  admin: 'Admin',
  faculty: 'Faculty',
  pod_lead: 'Pod Lead',
  scholar: 'Scholar',
  student: 'Student'
};

// Landing page per role (paths from the site root).
export const ROLE_HOME = {
  admin: 'admin/index.html',
  faculty: 'member/index.html',
  pod_lead: 'member/index.html',
  scholar: 'member/index.html',
  student: 'member/index.html'
};

const DENIAL_MESSAGES = {
  ACCOUNT_PROVISIONING_REQUIRED: 'Your sign-in worked, but no AIAC institutional account is linked to it. Accounts are created only after an approved application.',
  ROLE_NOT_ASSIGNED: 'Your AIAC account has no role assigned yet. Contact an AIAC Administrator.',
  ACCOUNT_NOT_ELIGIBLE: 'Your AIAC account is not eligible for portal access. Contact an AIAC Administrator.',
  ACCOUNT_DISABLED: 'Your AIAC account is suspended or inactive. Contact an AIAC Administrator.',
  ACCOUNT_PENDING: 'Your AIAC account is pending administrator activation.',
  INSUFFICIENT_ROLE: 'Your role does not have access to this area.',
  not_admin: 'The Admin Portal is available to active Administrators only.',
  pending: 'Your AIAC account is pending administrator activation.'
};

export function denialMessage(code) {
  return DENIAL_MESSAGES[code] || 'Access to this area is not available for your account.';
}

/** Absolute URL of a site-root-relative path (works from any page depth). */
export function siteUrl(path) {
  return new URL('../../../' + String(path || '').replace(/^\/+/, ''), import.meta.url).href;
}

export function homeUrlFor(me) {
  return siteUrl(ROLE_HOME[me && me.role] || 'index.html');
}

export function loginUrl(reason) {
  return siteUrl('auth/login.html') + (reason ? '?reason=' + encodeURIComponent(reason) : '');
}

/**
 * Resolves the current access state.
 * Returns { state, me, code, message } where state is one of:
 *  'config'      - Supabase public config missing (frontend not configured)
 *  'signed_out'  - no Supabase session
 *  'expired'     - session expired / token rejected
 *  'unavailable' - backend unreachable or 5xx
 *  'denied'      - signed in, but no usable institutional account (403)
 *  'pending'     - account exists but is pending activation
 *  'active'      - active account with a known institutional role
 */
export async function resolveAccess() {
  const session = await getSession();
  if (!session.ok) {
    if (session.error && session.error.code === 'MISSING_CONFIG') {
      return { state: 'config', me: null, code: 'MISSING_CONFIG', message: session.error.message };
    }
    if (session.expired) {
      return { state: 'expired', me: null, code: 'SESSION_EXPIRED', message: 'Your session has expired. Please sign in again.' };
    }
    return { state: 'unavailable', me: null, code: (session.error && session.error.code) || 'AUTH_ERROR',
      message: (session.error && session.error.message) || 'Authentication service unavailable.' };
  }
  if (!session.session) {
    return { state: 'signed_out', me: null, code: 'NOT_SIGNED_IN', message: 'Please sign in to continue.' };
  }

  try {
    const me = await fetchMe();
    if (!me || INSTITUTIONAL_ROLES.indexOf(me.role) === -1) {
      return { state: 'denied', me: null, code: 'ROLE_NOT_ASSIGNED', message: denialMessage('ROLE_NOT_ASSIGNED') };
    }
    if (me.account_status === 'pending') {
      return { state: 'pending', me, code: 'ACCOUNT_PENDING', message: denialMessage('pending') };
    }
    if (me.account_status !== 'active') {
      return { state: 'denied', me: null, code: 'ACCOUNT_DISABLED', message: denialMessage('ACCOUNT_DISABLED') };
    }
    return { state: 'active', me, code: null, message: '' };
  } catch (err) {
    const status = err && err.status;
    const code = (err && err.code) || 'AUTH_ERROR';
    if (status === 401 || code === 'SESSION_EXPIRED' || code === 'NOT_SIGNED_IN') {
      return { state: 'expired', me: null, code: 'SESSION_EXPIRED', message: 'Your session has expired or is invalid. Please sign in again.' };
    }
    if (status === 403) {
      return { state: 'denied', me: null, code, message: denialMessage(code) };
    }
    return { state: 'unavailable', me: null, code, message: (err && err.message) || 'The AIAC backend is unavailable.' };
  }
}

function showBlockingPanel(title, message, actions) {
  const existing = document.getElementById('aiac-guard-panel');
  if (existing) existing.remove();
  const panel = document.createElement('div');
  panel.id = 'aiac-guard-panel';
  panel.className = 'aiac-guard-panel';
  panel.setAttribute('role', 'alert');
  const box = document.createElement('div');
  box.className = 'aiac-guard-box';
  const h = document.createElement('h2');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = message;
  const row = document.createElement('div');
  row.className = 'aiac-guard-actions';
  actions.forEach((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'admin-btn ' + (a.primary ? 'admin-btn-primary' : 'admin-btn-secondary') + ' admin-btn-sm';
    b.textContent = a.label;
    b.addEventListener('click', a.onClick);
    row.appendChild(b);
  });
  box.append(h, p, row);
  panel.appendChild(box);
  document.body.appendChild(panel);
}

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  return ((parts[0] || '?')[0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Fills the admin shell (sidebar pill, profile menu) with the verified account. */
export function renderAdminIdentity(me) {
  const label = ROLE_LABELS[me.role] || me.role;
  document.querySelectorAll('.admin-user-avatar, #admin-profile-btn > div').forEach((el) => { el.textContent = initials(me.full_name); });
  document.querySelectorAll('.admin-user-name').forEach((el) => { el.textContent = me.full_name; });
  document.querySelectorAll('.admin-user-role-label').forEach((el) => { el.textContent = label; });
  const head = document.querySelector('#admin-profile-dropdown > div:first-child');
  if (head && head.children.length >= 2) {
    head.children[0].textContent = me.full_name;
    head.children[1].textContent = me.email;
  }
}

let redirecting = false;
function redirectToLogin(reason) {
  if (redirecting) return;
  redirecting = true;
  window.location.replace(loginUrl(reason));
}

/**
 * Admin page gate. Keeps the page hidden (html.aiac-auth-pending) until the
 * backend confirms an ACTIVE ADMIN; otherwise redirects to the login page or
 * shows a blocking panel when the backend is unreachable.
 * Resolves with the verified /auth/me payload, or null when access is denied.
 */
export async function requireActiveAdmin() {
  const access = await resolveAccess();

  if (access.state === 'active' && access.me.role === 'admin') {
    renderAdminIdentity(access.me);
    document.documentElement.classList.remove('aiac-auth-pending');
    onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (!session && event !== 'INITIAL_SESSION')) redirectToLogin('signed_out');
    });
    return access.me;
  }

  if (access.state === 'unavailable' || access.state === 'config') {
    showBlockingPanel(
      access.state === 'config' ? 'Frontend not configured' : 'Backend unavailable',
      access.message + ' Admin content stays hidden until your access is verified.',
      [
        { label: 'Retry', primary: true, onClick: () => window.location.reload() },
        { label: 'Back to login', onClick: () => redirectToLogin('') }
      ]
    );
    return null;
  }

  if (access.state === 'active' || access.state === 'pending') {
    redirectToLogin(access.state === 'pending' ? 'pending' : 'not_admin');
  } else if (access.state === 'denied') {
    await signOut();
    redirectToLogin(access.code);
  } else {
    redirectToLogin(access.state === 'expired' ? 'expired' : 'signin_required');
  }
  return null;
}

/**
 * Member Dashboard gate. Keeps the page hidden (html.aiac-auth-pending) until
 * GET /api/v1/auth/me confirms an ACTIVE institutional account (any of the 5 roles).
 * Unauthenticated, pending, suspended, inactive, and unprovisioned users are blocked.
 */
export async function requireActiveMember() {
  const access = await resolveAccess();

  if (access.state === 'active' && INSTITUTIONAL_ROLES.indexOf(access.me.role) !== -1) {
    renderAdminIdentity(access.me);
    document.documentElement.classList.remove('aiac-auth-pending');
    onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || (!session && event !== 'INITIAL_SESSION')) redirectToLogin('signed_out');
    });
    return access.me;
  }

  if (access.state === 'unavailable' || access.state === 'config') {
    showBlockingPanel(
      access.state === 'config' ? 'Frontend not configured' : 'Backend unavailable',
      access.message + ' Member content stays hidden until your access is verified.',
      [
        { label: 'Retry', primary: true, onClick: () => window.location.reload() },
        { label: 'Back to login', onClick: () => redirectToLogin('') }
      ]
    );
    return null;
  }

  if (access.state === 'pending') {
    redirectToLogin('pending');
  } else if (access.state === 'denied') {
    await signOut();
    redirectToLogin(access.code);
  } else {
    redirectToLogin(access.state === 'expired' ? 'expired' : 'signin_required');
  }
  return null;
}

/**
 * Central handler for API errors on protected pages. Returns true when the
 * error ended the session (redirect issued) so callers can stop rendering.
 */
export function handleAuthFailure(err) {
  if (!err) return false;
  if (err.status === 401 || err.code === 'SESSION_EXPIRED' || err.code === 'NOT_SIGNED_IN') {
    redirectToLogin('expired');
    return true;
  }
  if (err.status === 403 && ['ACCOUNT_DISABLED', 'ACCOUNT_PENDING', 'ACCOUNT_PROVISIONING_REQUIRED',
    'ROLE_NOT_ASSIGNED', 'ACCOUNT_NOT_ELIGIBLE', 'INSUFFICIENT_ROLE'].indexOf(err.code) !== -1) {
    redirectToLogin(err.code);
    return true;
  }
  return false;
}
