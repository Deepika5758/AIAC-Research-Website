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
 * - Does NOT treat Supabase Auth login alone as backend account approval.
 * ============================================================================
 */

import {
  signIn,
  getSession,
  signOut,
  onAuthStateChange
} from './auth-service.js';

function initAuthUI() {
  initPasswordVisibilityToggles();
  initLoginForm();
  initRetiredRegistrationGuard();
  initForgotPassword();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuthUI);
} else {
  initAuthUI();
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
 * 2. Login Form Validation, Supabase Sign-In & Session Restoration
 */
function initLoginForm() {
  const form = document.getElementById('login-form');
  if (!form) return;

  const emailInput = document.getElementById('login-email');
  const passwordInput = document.getElementById('login-password');
  const submitBtn = document.getElementById('login-submit-btn');
  const alertBox = document.getElementById('auth-alert');
  const sessionPanel = document.getElementById('auth-session-panel');
  const sessionEmailEl = document.getElementById('auth-session-email');
  const signOutBtn = document.getElementById('auth-signout-btn');

  if (typeof window !== 'undefined' && window.location && window.location.search.indexOf('logged_out=1') !== -1) {
    showAlert(alertBox, 'info', 'You have been signed out.');
  }

  function renderSessionPanel(session) {
    if (!sessionPanel) return;
    if (session && session.user) {
      if (sessionEmailEl) {
        sessionEmailEl.textContent = session.user.email || 'Authenticated User';
      }
      sessionPanel.classList.remove('hidden');
    } else {
      if (sessionEmailEl) sessionEmailEl.textContent = '--';
      sessionPanel.classList.add('hidden');
    }
  }

  // Restore any active Supabase Auth session and listen for auth state updates.
  getSession().then(function (result) {
    if (result.ok && result.session) {
      renderSessionPanel(result.session);
    } else {
      renderSessionPanel(null);
      if (result.expired && result.error) {
        showAlert(alertBox, 'info', result.error.message);
      }
    }
  });

  onAuthStateChange(function (event, session) {
    if (event === 'SIGNED_OUT' || !session) {
      renderSessionPanel(null);
      if (event === 'SIGNED_OUT') {
        showAlert(alertBox, 'info', 'You have been signed out.');
      }
      return;
    }
    renderSessionPanel(session);
  });

  if (signOutBtn) {
    signOutBtn.addEventListener('click', async function () {
      setButtonLoading(signOutBtn, true, 'Signing out...');
      const res = await signOut();
      setButtonLoading(signOutBtn, false, 'Sign Out');
      renderSessionPanel(null);
      if (!res.ok && res.error) {
        showAlert(alertBox, 'error', res.error.message);
      } else {
        showAlert(alertBox, 'info', 'You have been signed out.');
      }
    });
  }

  if (emailInput) {
    emailInput.addEventListener('input', function () {
      hideFieldError('login-email');
    });
  }

  if (passwordInput) {
    passwordInput.addEventListener('input', function () {
      hideFieldError('login-password');
    });
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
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

    setButtonLoading(submitBtn, true, 'Signing In...');
    const result = await signIn({ email, password });
    setButtonLoading(submitBtn, false, 'Member Login →');

    if (!result.ok) {
      showAlert(
        alertBox,
        'error',
        (result.error && result.error.message) || 'Sign-in failed. Please try again.'
      );
      return;
    }

    if (passwordInput) passwordInput.value = '';
    renderSessionPanel(result.session || { user: result.user });
    showAlert(
      alertBox,
      'info',
      'Supabase Auth sign-in succeeded. Backend role and account-status verification (GET /api/v1/auth/me) is not connected yet, so portal access is not granted.'
    );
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
