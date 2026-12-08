/**
 * ============================================================================
 * AIAC Research Centre - Reusable Authentication Service (Phase 7B.1)
 * ============================================================================
 *
 * Wraps official Supabase JS Auth SDK calls with consistent error mapping:
 * - signUp()
 * - signIn()
 * - getSession()
 * - refreshSession()
 * - signOut()
 * - onAuthStateChange()
 *
 * IMPORTANT:
 * - Does NOT store passwords, access tokens, refresh tokens, or roles manually.
 * - Does NOT assign AIAC application roles or grant portal access.
 * - Exposes `window.AIAC_AUTH` for non-module scripts (e.g., admin-layout.js).
 * ============================================================================
 */

import { getSupabaseClient } from './supabase-client.js';
import { isSupabaseConfigured } from './supabase-config.js';

const ALLOWED_CATEGORIES = new Set(['student_applicant', 'research_applicant']);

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
 * Registers a new identity with Supabase Auth using non-privileged applicant metadata only.
 */
export async function signUp({
  email,
  password,
  fullName,
  usnOrEmployeeId = '',
  accountCategory,
  researchInterests = '',
  termsAccepted = false
}) {
  if (!ALLOWED_CATEGORIES.has(accountCategory)) {
    return {
      ok: false,
      user: null,
      session: null,
      requiresEmailConfirmation: false,
      error: {
        code: 'INVALID_CATEGORY',
        message: 'Invalid applicant category. Privileged roles cannot be selected during registration.'
      }
    };
  }

  if (termsAccepted !== true) {
    return {
      ok: false,
      user: null,
      session: null,
      requiresEmailConfirmation: false,
      error: {
        code: 'TERMS_REQUIRED',
        message: 'You must accept the institutional terms and research ethics declaration.'
      }
    };
  }

  const { client, error: clientError } = await getSupabaseClient();
  if (!client) {
    return { ...unconfiguredResult(clientError), requiresEmailConfirmation: false };
  }

  try {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsn = String(usnOrEmployeeId || '').trim().toUpperCase();

    const { data, error } = await client.auth.signUp({
      email: cleanEmail,
      password: String(password || ''),
      options: {
        data: {
          full_name: String(fullName || '').trim(),
          usn_or_employee_id: cleanUsn || null,
          account_category: accountCategory,
          research_interests: String(researchInterests || '').trim() || null,
          terms_accepted: true
        }
      }
    });

    if (error) {
      return {
        ok: false,
        user: null,
        session: null,
        requiresEmailConfirmation: false,
        error: mapSupabaseAuthError(error)
      };
    }

    const user = data ? data.user : null;
    const session = data ? data.session : null;

    // Supabase returns an empty identities array when email enumeration protection hides duplicate signups.
    if (user && Array.isArray(user.identities) && user.identities.length === 0) {
      return {
        ok: false,
        user: null,
        session: null,
        requiresEmailConfirmation: false,
        error: {
          code: 'EMAIL_EXISTS',
          message: 'An account with this email address may already exist. Try signing in or check your email.'
        }
      };
    }

    const requiresEmailConfirmation = Boolean(user && !session);

    return {
      ok: true,
      user,
      session,
      requiresEmailConfirmation,
      provisioningComplete: false,
      error: null
    };
  } catch (err) {
    return {
      ok: false,
      user: null,
      session: null,
      requiresEmailConfirmation: false,
      error: mapSupabaseAuthError(err)
    };
  }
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
      return { ok: false, skippedRemote: false, error: mapSupabaseAuthError(error) };
    }
    return { ok: true, skippedRemote: false, error: null };
  } catch (err) {
    return { ok: false, skippedRemote: false, error: mapSupabaseAuthError(err) };
  }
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
