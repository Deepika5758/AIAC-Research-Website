/**
 * ============================================================================
 * AIAC Research Centre - Invitation Acceptance & Password Setup (Phase 7B.7C)
 * ============================================================================
 *
 * Target of SUPABASE_INVITE_REDIRECT_URL. Supabase Auth verifies the emailed
 * invitation and redirects here with a session in the URL fragment. The
 * Supabase SDK (detectSessionInUrl) consumes and removes that fragment.
 *
 * - Only reachable with a valid invitation link: a page visit without one
 *   never shows the password form (this is NOT a registration page).
 * - The password is sent only to Supabase Auth (updateUser); never stored,
 *   logged or sent to the AIAC backend.
 * - Portal access still depends on GET /api/v1/auth/me: new accounts are
 *   `pending` until an Admin activates them.
 * ============================================================================
 */

import { getSession, updatePassword, signOut } from './auth-service.js';
import { resolveAccess, homeUrlFor, ROLE_LABELS } from './session-guard.js';

// Capture the redirect fragment BEFORE the SDK is initialised and clears it.
const fragment = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
const query = new URLSearchParams(window.location.search || '');
const link = {
  type: fragment.get('type') || query.get('type'),
  hasToken: fragment.has('access_token'),
  errorCode: fragment.get('error_code') || query.get('error_code'),
  error: fragment.get('error') || query.get('error'),
  errorDescription: fragment.get('error_description') || query.get('error_description')
};

export const MIN_PASSWORD_LENGTH = 10;

/** Returns an error message, or '' when the password is acceptable. */
export function validateNewPassword(password, confirmation) {
  const value = String(password || '');
  if (value.length < MIN_PASSWORD_LENGTH) return 'Use at least ' + MIN_PASSWORD_LENGTH + ' characters.';
  if (value.length > 72) return 'Use at most 72 characters.';
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return 'Include at least one letter and one number.';
  if (confirmation !== undefined && value !== String(confirmation || '')) return 'Passwords do not match.';
  return '';
}

const $ = (id) => document.getElementById(id);

function status(kind, message) {
  const box = $('invite-status');
  if (!box) return;
  const tones = {
    info: 'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-900/60',
    success: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-900/60',
    error: 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-900/60'
  };
  box.className = 'mb-5 p-3.5 rounded-lg text-xs leading-relaxed ' + (tones[kind] || tones.info);
  box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  box.dataset.kind = kind;
  box.textContent = message;
}

function fieldError(id, message) {
  const el = $(id + '-error');
  if (!el) return;
  el.textContent = message || '';
  el.classList.toggle('hidden', !message);
}

function finish(href, label) {
  $('invite-form').classList.add('hidden');
  const link = $('invite-continue-link');
  if (href) link.href = href;
  if (label) link.textContent = label;
  $('invite-done').classList.remove('hidden');
}

function linkErrorMessage() {
  const code = String(link.errorCode || link.error || '').toLowerCase();
  if (code === 'otp_expired' || /expired|invalid/i.test(link.errorDescription || '')) {
    return 'This invitation link has expired or has already been used. Ask an AIAC Administrator to resend your invitation, then use the newest email.';
  }
  return 'This invitation link could not be verified. Ask an AIAC Administrator to resend your invitation.';
}

function initPasswordToggles() {
  document.querySelectorAll('[data-toggle-target]').forEach((button) => {
    button.addEventListener('click', (e) => {
      e.preventDefault();
      const input = $(button.getAttribute('data-toggle-target'));
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.querySelector('.icon-eye').classList.toggle('hidden', show);
      button.querySelector('.icon-eye-off').classList.toggle('hidden', !show);
      button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });
  });
}

async function afterPasswordSet() {
  const access = await resolveAccess();
  if (access.state === 'active') {
    status('success', 'Password set. You are signed in as ' + (ROLE_LABELS[access.me.role] || access.me.role) + '.');
    finish(homeUrlFor(access.me), 'Continue →');
    return;
  }
  if (access.state === 'pending') {
    await signOut();
    status('success', 'Password set. Your account is pending activation by an AIAC Administrator. You can sign in with your email and this password once it has been activated.');
    finish('login.html', 'Go to Member Login →');
    return;
  }
  if (access.state === 'denied') {
    await signOut();
    status('error', 'Password set, but portal access is not available: ' + access.message);
    finish('login.html', 'Go to Member Login →');
    return;
  }
  await signOut();
  status('success', 'Password set. Your account status could not be checked right now; sign in later from the Member Login page.');
  finish('login.html', 'Go to Member Login →');
}

async function init() {
  initPasswordToggles();
  const form = $('invite-form');

  if (link.errorCode || link.error) {
    window.history.replaceState(null, '', window.location.pathname);
    status('error', linkErrorMessage());
    finish('login.html', 'Go to Member Login →');
    return;
  }

  const isInviteLink = link.hasToken && (link.type === 'invite' || link.type === 'recovery' || !link.type);
  const session = await getSession();
  if (!isInviteLink) {
    if (session.ok && session.session) {
      status('info', 'You are already signed in. This page is only used to accept an emailed invitation.');
    } else {
      status('info', 'Open this page using the link in your AIAC invitation email. Accounts are created only for approved applicants.');
    }
    finish('login.html', 'Go to Member Login →');
    return;
  }
  if (!session.ok || !session.session || !session.session.user) {
    status('error', 'This invitation link has expired or has already been used. Ask an AIAC Administrator to resend your invitation.');
    finish('login.html', 'Go to Member Login →');
    return;
  }

  $('invite-email').textContent = session.session.user.email || '--';
  status('info', 'Invitation verified. Choose a password for your account.');
  form.classList.remove('hidden');

  let busy = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    const pw = $('invite-password');
    const confirmation = $('invite-password-confirm');
    fieldError('invite-password', '');
    fieldError('invite-password-confirm', '');
    const problem = validateNewPassword(pw.value);
    if (problem) {
      fieldError('invite-password', problem);
      return;
    }
    if (pw.value !== confirmation.value) {
      fieldError('invite-password-confirm', 'Passwords do not match.');
      return;
    }
    busy = true;
    const btn = $('invite-submit-btn');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    const result = await updatePassword(pw.value);
    pw.value = '';
    confirmation.value = '';
    if (!result.ok) {
      busy = false;
      btn.disabled = false;
      btn.textContent = 'Set Password →';
      const expired = result.error && result.error.code === 'SESSION_EXPIRED';
      status('error', expired
        ? 'Your invitation session has expired. Ask an AIAC Administrator to resend your invitation.'
        : (result.error && result.error.message) || 'The password could not be saved. Please try again.');
      return;
    }
    btn.textContent = 'Checking account…';
    await afterPasswordSet();
  });
}

if (typeof document !== 'undefined' && document.getElementById('invite-form')) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else Promise.resolve().then(init);
}
