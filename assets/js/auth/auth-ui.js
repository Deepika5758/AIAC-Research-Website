/**
 * ============================================================================
 * AIAC Research Centre - Authentication Interface Controller
 * Phase 3 + Phase 7B.1 Member 2 Module: Validation, Supabase Auth & Session UI
 * ============================================================================
 *
 * PURPOSE:
 * Provides client-side validation and Supabase Auth integration for AIAC
 * Login and Registration interfaces:
 * - Real-time password visibility toggling (Show/Hide)
 * - Live password strength estimation
 * - Real-time password confirmation match indicator
 * - Email format and required field validation
 * - Accessible field validation, loading states, and error handling
 * - Supabase JS Auth integration (signIn, signUp, getSession, onAuthStateChange, signOut)
 *
 * IMPORTANT:
 * - Does NOT store passwords, tokens, or roles manually in localStorage/sessionStorage.
 * - Does NOT assign application roles or grant portal access on the frontend.
 * - Does NOT treat Supabase Auth login/signup alone as backend account approval.
 * ============================================================================
 */

import {
  signIn,
  signUp,
  getSession,
  signOut,
  onAuthStateChange
} from './auth-service.js';

function initAuthUI() {
  initPasswordVisibilityToggles();
  initLoginForm();
  initRegisterForm();
  initForgotPassword();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuthUI);
} else {
  initAuthUI();
}

/** Forgot password: placeholder only, no request is made. */
function initForgotPassword() {
  const link = document.querySelector('[data-forgot-password]');
  const alertBox = document.getElementById('auth-alert');
  if (!link) return;
  link.addEventListener('click', function (e) {
    e.preventDefault();
    showAlert(alertBox, 'info', 'Password reset is not available yet. This feature will be enabled once the authentication backend is connected.');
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
    setButtonLoading(submitBtn, false, 'Sign In →');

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
 * 3. Registration Form Validation, Strength Meter & Supabase Auth Sign-Up
 */
function initRegisterForm() {
  const form = document.getElementById('register-form');
  if (!form) return;

  const nameInput = document.getElementById('reg-name');
  const emailInput = document.getElementById('reg-email');
  const usnInput = document.getElementById('reg-usn');
  const categorySelect = document.getElementById('reg-category');
  const interestsInput = document.getElementById('reg-interests');
  const passwordInput = document.getElementById('reg-password');
  const confirmPasswordInput = document.getElementById('reg-confirm-password');
  const termsCheckbox = document.getElementById('reg-terms');
  const submitBtn = document.getElementById('register-submit-btn');
  const alertBox = document.getElementById('reg-alert');

  if (passwordInput) {
    passwordInput.addEventListener('input', function () {
      hideFieldError('reg-password');
      updatePasswordStrength(passwordInput.value);
      checkPasswordMatch(passwordInput.value, confirmPasswordInput ? confirmPasswordInput.value : '');
    });
  }

  if (confirmPasswordInput) {
    confirmPasswordInput.addEventListener('input', function () {
      hideFieldError('reg-confirm-password');
      checkPasswordMatch(passwordInput ? passwordInput.value : '', confirmPasswordInput.value);
    });
  }

  if (nameInput) {
    nameInput.addEventListener('input', function () { hideFieldError('reg-name'); });
  }
  if (emailInput) {
    emailInput.addEventListener('input', function () { hideFieldError('reg-email'); });
  }
  if (categorySelect) {
    categorySelect.addEventListener('change', function () { hideFieldError('reg-category'); });
  }
  if (termsCheckbox) {
    termsCheckbox.addEventListener('change', function () { hideFieldError('reg-terms'); });
  }

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    hideAlert(alertBox);

    const name = nameInput ? nameInput.value.trim() : '';
    const email = emailInput ? emailInput.value.trim() : '';
    const usn = usnInput ? usnInput.value.trim().toUpperCase() : '';
    const category = categorySelect ? categorySelect.value : '';
    const interests = interestsInput ? interestsInput.value.trim() : '';
    const password = passwordInput ? passwordInput.value : '';
    const confirmPassword = confirmPasswordInput ? confirmPasswordInput.value : '';
    const termsAccepted = termsCheckbox ? termsCheckbox.checked : false;

    let isValid = true;

    if (!name) {
      showFieldError('reg-name', 'Full name is required.');
      isValid = false;
    } else if (name.length < 3) {
      showFieldError('reg-name', 'Full name must be at least 3 characters.');
      isValid = false;
    }

    if (!email) {
      showFieldError('reg-email', 'Institutional email is required.');
      isValid = false;
    } else if (!isValidEmail(email)) {
      showFieldError('reg-email', 'Please enter a valid email address (e.g. you@bmsit.in).');
      isValid = false;
    }

    if (!category) {
      showFieldError('reg-category', 'Please select an applicant category.');
      isValid = false;
    } else if (category !== 'student_applicant' && category !== 'research_applicant') {
      showFieldError('reg-category', 'Invalid account category. Privileged roles cannot be self-selected.');
      isValid = false;
    }

    if (!password) {
      showFieldError('reg-password', 'Password is required.');
      isValid = false;
    } else if (password.length < 8) {
      showFieldError('reg-password', 'Password must be at least 8 characters long.');
      isValid = false;
    }

    if (!confirmPassword) {
      showFieldError('reg-confirm-password', 'Please confirm your password.');
      isValid = false;
    } else if (password !== confirmPassword) {
      showFieldError('reg-confirm-password', 'Passwords do not match.');
      isValid = false;
    }

    if (!termsAccepted) {
      showFieldError('reg-terms', 'You must accept the institutional terms and research ethics declaration.');
      isValid = false;
    }

    if (!isValid) return;

    setButtonLoading(submitBtn, true, 'Creating Identity...');
    const result = await signUp({
      email,
      password,
      fullName: name,
      usnOrEmployeeId: usn,
      accountCategory: category,
      researchInterests: interests,
      termsAccepted
    });
    setButtonLoading(submitBtn, false, 'Create Account →');

    if (!result.ok) {
      showAlert(
        alertBox,
        'error',
        (result.error && result.error.message) || 'Registration failed. Please try again.'
      );
      return;
    }

    if (passwordInput) passwordInput.value = '';
    if (confirmPasswordInput) confirmPasswordInput.value = '';
    updatePasswordStrength('');
    const matchIndicator = document.getElementById('reg-match-indicator');
    if (matchIndicator) matchIndicator.textContent = '';

    if (result.requiresEmailConfirmation) {
      showAlert(
        alertBox,
        'info',
        'Supabase Auth identity created. Please check your email and click the confirmation link. Note: AIAC backend account provisioning (user_accounts) and administrator approval are not connected yet, so your AIAC account is not active or approved.'
      );
      return;
    }

    showAlert(
      alertBox,
      'info',
      'Supabase Auth identity created, but backend account provisioning (user_accounts) is not connected yet. Your registration is incomplete and no AIAC role or active portal access has been granted.'
    );
  });
}

/**
 * 4. Live Password Strength Calculator
 */
function updatePasswordStrength(password) {
  const bars = document.querySelectorAll('.password-strength-bar');
  const label = document.getElementById('reg-strength-label');
  if (!bars.length) return;

  bars.forEach(function (bar) {
    bar.className = 'password-strength-bar';
  });

  if (!password) {
    if (label) {
      label.textContent = 'None';
      label.className = 'text-[11px] font-mono text-[#64748b] dark:text-[#94a3b8]';
    }
    return;
  }

  let score = 0;
  if (password.length >= 8) score++;
  if (password.length >= 12) score++;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) score++;
  if (/\d/.test(password)) score++;
  if (/[^a-zA-Z0-9]/.test(password)) score++;

  let level = 'weak';
  let text = 'Weak';
  let activeBars = 1;

  if (score <= 1) {
    level = 'weak';
    text = 'Weak (Needs 8+ chars & numbers)';
    activeBars = 1;
  } else if (score === 2) {
    level = 'fair';
    text = 'Fair';
    activeBars = 2;
  } else if (score === 3 || score === 4) {
    level = 'good';
    text = 'Good';
    activeBars = 3;
  } else {
    level = 'strong';
    text = 'Strong';
    activeBars = 4;
  }

  for (let i = 0; i < activeBars; i++) {
    if (bars[i]) {
      bars[i].classList.add(level);
    }
  }

  if (label) {
    label.textContent = text;
    label.className = 'text-[11px] font-mono font-medium ' + getStrengthTextColor(level);
  }
}

function getStrengthTextColor(level) {
  switch (level) {
    case 'weak': return 'text-red-500';
    case 'fair': return 'text-amber-500';
    case 'good': return 'text-blue-500';
    case 'strong': return 'text-emerald-500';
    default: return 'text-slate-500';
  }
}

/**
 * 5. Password Confirmation Matching Indicator
 */
function checkPasswordMatch(password, confirmPassword) {
  const indicator = document.getElementById('reg-match-indicator');
  if (!indicator) return;

  if (!confirmPassword) {
    indicator.textContent = '';
    return;
  }

  if (password === confirmPassword) {
    indicator.className = 'text-[11px] font-mono text-emerald-600 dark:text-emerald-400 font-medium';
    indicator.textContent = '✓ Passwords match';
  } else {
    indicator.className = 'text-[11px] font-mono text-red-500 font-medium';
    indicator.textContent = '✗ Passwords do not match';
  }
}

/**
 * 6. Helper Utilities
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
