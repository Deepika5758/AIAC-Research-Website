/**
 * ============================================================================
 * AIAC Research Centre - Authentication Interface Controller
 * Phase 3 + Phase 7B.1 Member 2 Module: Member Login & Session UI
 * ============================================================================
 *
 * PURPOSE:
 * Provides client-side validation and Supabase Auth integration for the AIAC
 * Member Login interface and defends against retired public self-registration:
 * - Real-time password visibility toggling (Show/Hide)
 * - Email format and required field validation
 * - Accessible field validation, loading states, and error handling
 * - Supabase JS Auth integration (signIn, getSession, onAuthStateChange, signOut)
 * - Blocks retired public self-registration form submissions if present
 *
 * IMPORTANT:
 * - Public self-registration is retired; new applicants must use Apply to AIAC.
 * - Does NOT store passwords, tokens, or roles manually in localStorage/sessionStorage.
 * - Does NOT assign application roles or grant portal access on the frontend.
 * - Does NOT treat Supabase Auth login alone as backend account approval:
 *   role and account status come only from GET /api/v1/auth/me (Phase 7B.6).
 * ============================================================================
 */

import {
  signIn,
  getSession,
  signOut,
  onAuthStateChange
} from './auth-service.js';
import { setRememberSession } from './supabase-client.js';
import { resolveAccess, homeUrlFor, denialMessage, ROLE_LABELS } from './session-guard.js';

function initAuthUI() {
  initPasswordVisibilityToggles();
  initLoginForm();
  initRetiredRegistrationGuard();
  initForgotPassword();
}

// Deferred to a microtask so every module-level constant below is initialized first.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuthUI);
} else {
  Promise.resolve().then(initAuthUI);
}

/** Forgot password: placeholder only until backend/invite password flow is configured. */
function initForgotPassword() {
  const link = document.querySelector('[data-forgot-password]');
  const alertBox = document.getElementById('auth-alert');
  if (!link) return;
  link.addEventListener('click', function (e) {
    e.preventDefault();
    showAlert(alertBox, 'info', 'Password reset is not available yet. Contact an AIAC Administrator if you need account access assistance.');
  });
}

/**
 * 1. Universal Password Visibility Toggles
 * Works for any button with data-toggle-target="<input-id>"
 */
function initPasswordVisibilityToggles() {
  const toggleButtons = document.querySelectorAll('[data-toggle-target]');

  toggleButtons.forEach(function (button) {
    button.addEventListener('click', function (e) {
      e.preventDefault();
      const targetId = button.getAttribute('data-toggle-target');
      const input = document.getElementById(targetId);
      if (!input) return;

      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';

      const iconEye = button.querySelector('.icon-eye');
      const iconEyeOff = button.querySelector('.icon-eye-off');

      if (iconEye && iconEyeOff) {
        if (isPassword) {
          iconEye.classList.add('hidden');
          iconEyeOff.classList.remove('hidden');
          button.setAttribute('aria-label', 'Hide password');
          button.setAttribute('title', 'Hide password');
        } else {
          iconEye.classList.remove('hidden');
          iconEyeOff.classList.add('hidden');
          button.setAttribute('aria-label', 'Show password');
          button.setAttribute('title', 'Show password');
        }
      }
    });
  });
}

/**
 * 2. Login Form, Backend-Verified Access & Session Restoration (Phase 7B.6)
 *
 * Supabase Auth proves identity only. Role and account status come solely
 * from GET /api/v1/auth/me; nothing is read from JWT metadata or storage.
 */
const REASON_MESSAGES = {
  expired: ['info', 'Your session has expired. Please sign in again.'],
  signed_out: ['info', 'You have been signed out.'],
  signin_required: ['info', 'Please sign in to access the AIAC portal.'],
  not_admin: ['error', 'The Admin Portal is available to active Administrators only.'],
  pending: ['info', 'Your AIAC account is pending administrator activation.']
};

function initLoginForm() {
  const form = document.getElementById('login-form');
  if (!form) return;

  const emailInput = document.getElementById('login-email');
  const passwordInput = document.getElementById('login-password');
  const rememberInput = document.getElementById('remember-me');
  const submitBtn = document.getElementById('login-submit-btn');
  const alertBox = document.getElementById('auth-alert');
  const sessionPanel = document.getElementById('auth-session-panel');
  const sessionEmailEl = document.getElementById('auth-session-email');
  const badgeEl = document.getElementById('auth-session-badge');
  const detailEl = document.getElementById('auth-session-detail');
  const continueLink = document.getElementById('auth-continue-link');
  const retryBtn = document.getElementById('auth-retry-btn');
  const signOutBtn = document.getElementById('auth-signout-btn');
  let busy = false;

  const params = new URLSearchParams(window.location.search || '');
  if (params.get('logged_out') === '1') {
    showAlert(alertBox, 'info', 'You have been signed out.');
  } else if (params.get('reason')) {
    const reason = params.get('reason');
    const known = REASON_MESSAGES[reason];
    showAlert(alertBox, known ? known[0] : 'error', known ? known[1] : denialMessage(reason));
  }
  if (rememberInput) rememberInput.checked = true;

  function setPanel(email, state, detail, me) {
    if (!sessionPanel) return;
    if (!email) {
      sessionPanel.classList.add('hidden');
      if (sessionEmailEl) sessionEmailEl.textContent = '--';
      return;
    }
    sessionPanel.classList.remove('hidden');
    if (sessionEmailEl) sessionEmailEl.textContent = email;
    if (badgeEl) {
      badgeEl.textContent = state === 'active' && me
        ? (ROLE_LABELS[me.role] || me.role) + ' · Active'
        : state === 'pending' ? 'Pending activation'
          : state === 'unavailable' ? 'Verification unavailable' : 'Verifying access…';
    }
    if (detailEl) detailEl.textContent = detail || '';
    if (continueLink) {
      const show = state === 'active' && me;
      continueLink.classList.toggle('hidden', !show);
      if (show) {
        continueLink.href = homeUrlFor(me);
        continueLink.textContent = me.role === 'admin' ? 'Continue to Admin Dashboard →' : 'Continue to Member Dashboard →';
      }
    }
    if (retryBtn) retryBtn.classList.toggle('hidden', state !== 'unavailable');
  }

  /** Verifies the session with the backend and acts on the result. */
  async function verifyAndRoute(email, redirectWhenActive) {
    setPanel(email, 'verifying', 'Checking your AIAC account with the backend…');
    const access = await resolveAccess();

    if (access.state === 'active') {
      const label = ROLE_LABELS[access.me.role] || access.me.role;
      if (redirectWhenActive) {
        setPanel(email, 'active', 'Verified as ' + label + '. Redirecting…', access.me);
        window.location.replace(homeUrlFor(access.me));
        return access;
      }
      setPanel(email, 'active', 'Verified ' + label + ' account (' + access.me.full_name + ').', access.me);
      return access;
    }
    if (access.state === 'pending') {
      setPanel(email, 'pending', access.message + ' Protected areas stay locked until an Administrator activates it.');
      return access;
    }
    if (access.state === 'unavailable') {
      setPanel(email, 'unavailable', 'Your access could not be verified: ' + access.message);
      return access;
    }
    if (access.state === 'denied') {
      await signOut();
      setPanel(null);
      showAlert(alertBox, 'error', access.message);
      return access;
    }
    // signed_out / expired / config
    setPanel(null);
    if (access.state === 'expired' || access.state === 'config') showAlert(alertBox, 'info', access.message);
    return access;
  }

  // Session restoration: verify an existing SDK session with the backend.
  getSession().then(function (result) {
    if (result.ok && result.session && result.session.user) {
      verifyAndRoute(result.session.user.email || 'Authenticated user', false);
    } else {
      setPanel(null);
      if (result.expired && result.error) showAlert(alertBox, 'info', result.error.message);
    }
  });

  onAuthStateChange(function (event) {
    if (event === 'SIGNED_OUT') setPanel(null);
  });

  if (retryBtn) {
    retryBtn.addEventListener('click', async function () {
      const res = await getSession();
      if (res.ok && res.session && res.session.user) verifyAndRoute(res.session.user.email, false);
      else setPanel(null);
    });
  }

  if (signOutBtn) {
    signOutBtn.addEventListener('click', async function () {
      setButtonLoading(signOutBtn, true, 'Signing out...');
      const res = await signOut();
      setButtonLoading(signOutBtn, false, 'Sign Out');
      setPanel(null);
      showAlert(alertBox, res.ok ? 'info' : 'error', res.ok ? 'You have been signed out.' : res.error.message);
    });
  }

  if (emailInput) emailInput.addEventListener('input', function () { hideFieldError('login-email'); });
  if (passwordInput) passwordInput.addEventListener('input', function () { hideFieldError('login-password'); });

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (busy) return;
    hideAlert(alertBox);

    const email = emailInput ? emailInput.value.trim() : '';
    const password = passwordInput ? passwordInput.value : '';
    let isValid = true;

    if (!email) {
      showFieldError('login-email', 'Institutional email address is required.');
      isValid = false;
    } else if (!isValidEmail(email)) {
      showFieldError('login-email', 'Please enter a valid email address (e.g. you@bmsit.in).');
      isValid = false;
    }
    if (!password) {
      showFieldError('login-password', 'Password is required.');
      isValid = false;
    }
    if (!isValid) return;

    busy = true;
    setButtonLoading(submitBtn, true, 'Signing In...');
    try {
      setRememberSession(!rememberInput || rememberInput.checked);
      const result = await signIn({ email, password });
      if (passwordInput) passwordInput.value = '';
      if (!result.ok) {
        showAlert(alertBox, 'error', (result.error && result.error.message) || 'Sign-in failed. Please try again.');
        return;
      }
      setButtonLoading(submitBtn, true, 'Verifying access...');
      await verifyAndRoute((result.user && result.user.email) || email, true);
    } finally {
      busy = false;
      setButtonLoading(submitBtn, false, 'Member Login →');
    }
  });
}

/**
 * 3. Fail-closed guard in case any cached/legacy DOM still renders #register-form.
 */
function initRetiredRegistrationGuard() {
  const form = document.getElementById('register-form');
  if (!form) return;

  const submitBtn = document.getElementById('register-submit-btn');
  const alertBox = document.getElementById('reg-alert');
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.classList.add('opacity-50', 'cursor-not-allowed');
  }

  showAlert(
    alertBox,
    'info',
    'Public self-registration is disabled. Please submit an application via Apply to AIAC.'
  );

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    showAlert(
      alertBox,
      'error',
      'Public self-registration is disabled. Accounts are provisioned only after administrator approval.'
    );
  });
}

/**
 * 4. Helper Utilities
 */
function isValidEmail(email) {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

function showFieldError(fieldId, message) {
  const errorSpan = document.getElementById(fieldId + '-error');
  const inputField = document.getElementById(fieldId);

  if (errorSpan) {
    errorSpan.textContent = message;
    errorSpan.classList.remove('hidden');
  }

  if (inputField) {
    inputField.classList.add('border-red-500', 'focus:ring-red-500');
  }
}

function hideFieldError(fieldId) {
  const errorSpan = document.getElementById(fieldId + '-error');
  const inputField = document.getElementById(fieldId);

  if (errorSpan) {
    errorSpan.textContent = '';
    errorSpan.classList.add('hidden');
  }

  if (inputField) {
    inputField.classList.remove('border-red-500', 'focus:ring-red-500');
  }
}

function showAlert(alertBox, type, message) {
  if (!alertBox) return;

  const colorClasses = {
    info: 'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-900/60',
    success: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900/60',
    error: 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900/60'
  };

  alertBox.className = 'mb-5 p-3.5 rounded-lg text-xs leading-relaxed ' + (colorClasses[type] || colorClasses.info);
  alertBox.textContent = message;
  alertBox.classList.remove('hidden');
}

function hideAlert(alertBox) {
  if (!alertBox) return;
  alertBox.className = 'hidden';
  alertBox.textContent = '';
}

function setButtonLoading(button, isLoading, text) {
  if (!button) return;
  button.textContent = '';

  if (isLoading) {
    button.disabled = true;
    button.classList.add('opacity-75', 'cursor-not-allowed');
    const spinner = document.createElement('span');
    spinner.className = 'admin-spinner w-3.5 h-3.5 mr-2';
    spinner.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = text;
    button.appendChild(spinner);
    button.appendChild(label);
  } else {
    button.disabled = false;
    button.classList.remove('opacity-75', 'cursor-not-allowed');
    const label = document.createElement('span');
    label.textContent = text;
    button.appendChild(label);
  }
}
