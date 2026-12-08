/**
 * ============================================================================
 * AIAC Research Centre - Reusable Authentication Service (Phase 7B.1)
 * ============================================================================
 *
 * Wraps official Supabase JS Auth SDK calls with consistent error mapping:
 * - signIn()
 * - getSession()
 * - refreshSession()
 * - signOut()
 * - onAuthStateChange()
 *
 * IMPORTANT:
 * - Public self-registration is disabled (`signUp()` fails closed and never
 *   calls Supabase Auth signup APIs). Account provisioning happens only after
 *   institutional application review and Admin final approval.
 * - Does NOT store passwords, access tokens, refresh tokens, or roles manually.
 * - Does NOT assign AIAC application roles or grant portal access.
 * - Exposes `window.AIAC_AUTH` for non-module scripts (e.g., admin-layout.js).
 * ============================================================================
 */

import { getSupabaseClient } from './supabase-client.js';
import { isSupabaseConfigured } from './supabase-config.js';

function mapSupabaseAuthError(err) {
  if (!err) {
    return { code: 'AUTH_ERROR', message: 'Authentication request failed.' };
  }

  const rawCode = String(err.code || '').toLowerCase();
  const msg = String(err.message || err.error_description || 'Authentication request failed.');
  const lower = msg.toLowerCase();

  if (rawCode === 'invalid_credentials' || lower.includes('invalid login credentials')) {
    return { code: 'INVALID_CREDENTIALS', message: 'Invalid email address or password.' };
  }
  if (rawCode === 'email_not_confirmed' || lower.includes('email not confirmed')) {
    return { code: 'EMAIL_NOT_CONFIRMED', message: 'Please confirm your email address via the verification link before signing in.' };
  }
  if (rawCode === 'user_already_exists' || lower.includes('already registered') || lower.includes('already exists')) {
    return { code: 'EMAIL_EXISTS', message: 'An account with this email address is already registered.' };
  }
  if (rawCode === 'weak_password' || lower.includes('password should be') || lower.includes('weak password')) {
    return { code: 'WEAK_PASSWORD', message: msg };
  }
  if (
    err.name === 'AuthRetryableFetchError' ||
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('fetch')
  ) {
    return { code: 'NETWORK_ERROR', message: 'Network error while contacting authentication service. Please check your connection and try again.' };
  }
  if (rawCode === 'refresh_token_not_found' || lower.includes('refresh token') || lower.includes('session expired') || lower.includes('jwt expired')) {
    return { code: 'SESSION_EXPIRED', message: 'Your session has expired. Please sign in again.' };
  }

  return { code: rawCode ? rawCode.toUpperCase() : 'AUTH_ERROR', message: msg };
}

function unconfiguredResult(error) {
  return {
    ok: false,
    user: null,
    session: null,
    error: error || {
      code: 'MISSING_CONFIG',
      message: 'Supabase authentication is not configured yet. Configure the Supabase URL and anon key before signing in.'
    }
  };
}

/**
 * Public self-registration is disabled under the AIAC application-first policy.
 * Always fails closed without calling Supabase Auth signup APIs.
 */
export async function signUp() {
  return {
    ok: false,
    user: null,
    session: null,
    requiresEmailConfirmation: false,
    error: {
      code: 'SELF_REGISTRATION_DISABLED',
      message: 'Public self-registration is disabled. Submit an intake application via Apply to AIAC; accounts are provisioned only after administrator approval.'
    }
  };
}

/**
 * Signs in with email and password via Supabase Auth.
 * Does NOT assign AIAC application roles or approve account status.
 */
export async function signIn({ email, password }) {
  const { client, error: clientError } = await getSupabaseClient();
  if (!client) {
    return unconfiguredResult(clientError);
  }

  try {
    const { data, error } = await client.auth.signInWithPassword({
      email: String(email || '').trim().toLowerCase(),
      password: String(password || '')
    });

    if (error) {
      return {
        ok: false,
        user: null,
        session: null,
        error: mapSupabaseAuthError(error)
      };
    }

    return {
      ok: true,
      user: data ? data.user : null,
      session: data ? data.session : null,
      backendVerified: false,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      user: null,
      session: null,
      error: mapSupabaseAuthError(err)
    };
  }
}

/**
 * Retrieves the current Supabase Auth session managed by the SDK.
 * Attempts refresh if the cached session is expired.
 */
export async function getSession() {
  const { client, error: clientError } = await getSupabaseClient();
  if (!client) {
    return { ok: false, session: null, user: null, expired: false, error: clientError };
  }

  try {
    const { data, error } = await client.auth.getSession();
    if (error) {
      return {
        ok: false,
        session: null,
        user: null,
        expired: false,
        error: mapSupabaseAuthError(error)
      };
    }

    const session = data ? data.session : null;
    if (!session) {
      return { ok: true, session: null, user: null, expired: false, error: null };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof session.expires_at === 'number' && session.expires_at <= nowSec) {
      const refreshed = await refreshSession();
      if (!refreshed.ok) {
        return {
          ok: false,
          session: null,
          user: null,
          expired: true,
          error: refreshed.error || {
            code: 'SESSION_EXPIRED',
            message: 'Your session has expired. Please sign in again.'
          }
        };
      }
      return {
        ok: true,
        session: refreshed.session,
        user: refreshed.user,
        expired: false,
        error: null
      };
    }

    return {
      ok: true,
      session,
      user: session.user || null,
      expired: false,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      session: null,
      user: null,
      expired: false,
      error: mapSupabaseAuthError(err)
    };
  }
}

/**
 * Refreshes the active Supabase session using the SDK's stored refresh token.
 */
export async function refreshSession() {
  const { client, error: clientError } = await getSupabaseClient();
  if (!client) {
    return unconfiguredResult(clientError);
  }

  try {
    const { data, error } = await client.auth.refreshSession();
    if (error) {
      return {
        ok: false,
        session: null,
        user: null,
        error: mapSupabaseAuthError(error)
      };
    }

    const session = data ? data.session : null;
    if (!session) {
      return {
        ok: false,
        session: null,
        user: null,
        error: {
          code: 'SESSION_EXPIRED',
          message: 'No active session could be refreshed. Please sign in again.'
        }
      };
    }

    return {
      ok: true,
      session,
      user: (data && data.user) || session.user || null,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      session: null,
      user: null,
      error: mapSupabaseAuthError(err)
    };
  }
}

/**
 * Sets the password of the CURRENTLY signed-in user (Phase 7B.7C: invitation
 * acceptance). The password goes straight to Supabase Auth; it is never
 * stored, logged or sent to the AIAC backend.
 */
export async function updatePassword(password) {
  const { client, error: clientError } = await getSupabaseClient();
  if (!client) {
    return { ok: false, error: clientError };
  }
  try {
    const { error } = await client.auth.updateUser({ password: String(password || '') });
    if (error) {
      const code = String(error.code || '').toLowerCase();
      if (code === 'same_password') {
        return { ok: false, error: { code: 'SAME_PASSWORD', message: 'Choose a password different from your previous one.' } };
      }
      return { ok: false, error: mapSupabaseAuthError(error) };
    }
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: mapSupabaseAuthError(err) };
  }
}

/**
 * Signs out of the Supabase Auth client session.
 */
export async function signOut() {
  const { client, error: clientError } = await getSupabaseClient();
  if (!client) {
    return { ok: true, skippedRemote: true, error: clientError };
  }

  try {
    const { error } = await client.auth.signOut();
    if (error) {
      clearLocalAuthSession();
      return { ok: false, skippedRemote: false, error: mapSupabaseAuthError(error) };
    }
    return { ok: true, skippedRemote: false, error: null };
  } catch (err) {
    clearLocalAuthSession();
    return { ok: false, skippedRemote: false, error: mapSupabaseAuthError(err) };
  }
}

/**
 * Fallback when the remote sign-out call fails (e.g. offline): removes the
 * SDK-managed session entries from this browser so the user is signed out
 * locally regardless.
 */
function clearLocalAuthSession() {
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try {
      const store = typeof window !== 'undefined' ? window[name] : null;
      if (!store) return;
      Object.keys(store).forEach(function (key) {
        if (/^sb-.*-auth-token/.test(key)) store.removeItem(key);
      });
    } catch (_err) {
      // storage unavailable: nothing to clear
    }
  });
}

/**
 * Subscribes to Supabase auth state changes (`SIGNED_IN`, `SIGNED_OUT`, `TOKEN_REFRESHED`, etc.).
 * Returns `{ ok, unsubscribe, error }`.
 */
export async function onAuthStateChange(callback) {
  if (typeof callback !== 'function') {
    return { ok: false, unsubscribe: function () {}, error: { code: 'INVALID_CALLBACK', message: 'Callback must be a function.' } };
  }

  const { client, error: clientError } = await getSupabaseClient();
  if (!client) {
    return { ok: false, unsubscribe: function () {}, error: clientError };
  }

  const result = client.auth.onAuthStateChange((event, session) => {
    callback(event, session);
  });

  const subscription = result && result.data ? result.data.subscription : null;
  return {
    ok: true,
    unsubscribe: function () {
      if (subscription && typeof subscription.unsubscribe === 'function') {
        subscription.unsubscribe();
      }
    },
    error: null
  };
}

export const AIAC_AUTH = {
  isConfigured: isSupabaseConfigured,
  signUp,
  signIn,
  getSession,
  refreshSession,
  signOut,
  onAuthStateChange
};

if (typeof window !== 'undefined') {
  window.AIAC_AUTH = AIAC_AUTH;
}
