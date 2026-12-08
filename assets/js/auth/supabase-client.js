/**
 * ============================================================================
 * AIAC Research Centre - Supabase JS Client Loader (Phase 7B.1)
 * ============================================================================
 *
 * Uses the official Supabase JS v2 ES module from jsDelivr CDN on demand so
 * pages stay pure HTML + Vanilla JS without a bundler, and form validation
 * continues working even when Supabase is unconfigured or offline.
 * ============================================================================
 */

import { getSupabaseConfig, validateSupabaseConfig } from './supabase-config.js';

export const SUPABASE_SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';

let cachedClient = null;
let cachedConfigKey = null;

// "Remember this browser session" preference (a boolean flag, never a token).
// When off, the SDK keeps its session in sessionStorage so it ends with the tab.
const REMEMBER_KEY = 'aiac_remember_session';

function safeStore(name) {
  try {
    return typeof window !== 'undefined' && window[name] ? window[name] : null;
  } catch (_err) {
    return null;
  }
}

export function setRememberSession(remember) {
  const local = safeStore('localStorage');
  if (local) local.setItem(REMEMBER_KEY, remember ? '1' : '0');
}

function rememberSession() {
  const local = safeStore('localStorage');
  return !local || local.getItem(REMEMBER_KEY) !== '0';
}

/** Storage adapter handed to the Supabase SDK (SDK-managed session only). */
export const sessionStorageAdapter = {
  getItem(key) {
    const local = safeStore('localStorage');
    const session = safeStore('sessionStorage');
    return (local && local.getItem(key)) || (session && session.getItem(key)) || null;
  },
  setItem(key, value) {
    const local = safeStore('localStorage');
    const session = safeStore('sessionStorage');
    const target = rememberSession() ? local : session;
    const other = target === local ? session : local;
    if (other) other.removeItem(key);
    if (target) target.setItem(key, value);
  },
  removeItem(key) {
    const local = safeStore('localStorage');
    const session = safeStore('sessionStorage');
    if (local) local.removeItem(key);
    if (session) session.removeItem(key);
  }
};

/**
 * Loads `createClient` from an injected SDK override (tests) or the CDN ESM build.
 */
async function loadCreateClient() {
  if (typeof window !== 'undefined' && window.__AIAC_SUPABASE_SDK__ && typeof window.__AIAC_SUPABASE_SDK__.createClient === 'function') {
    return window.__AIAC_SUPABASE_SDK__.createClient;
  }

  const mod = await import(SUPABASE_SDK_URL);
  if (!mod || typeof mod.createClient !== 'function') {
    throw new Error('Supabase SDK did not export createClient().');
  }
  return mod.createClient;
}

/**
 * Returns `{ client, error }` where `client` is an initialized Supabase client
 * or `null` with a structured error (`MISSING_CONFIG` or `SDK_LOAD_ERROR`).
 */
export async function getSupabaseClient() {
  const config = getSupabaseConfig();
  const check = validateSupabaseConfig(config);

  if (!check.valid) {
    return {
      client: null,
      error: {
        code: 'MISSING_CONFIG',
        message: check.reason
      }
    };
  }

  const configKey = `${config.url}::${config.anonKey}`;
  if (cachedClient && cachedConfigKey === configKey) {
    return { client: cachedClient, error: null };
  }

  try {
    const createClient = await loadCreateClient();
    cachedClient = createClient(config.url, config.anonKey, {
      auth: {
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: true,
        storage: sessionStorageAdapter
      }
    });
    cachedConfigKey = configKey;
    return { client: cachedClient, error: null };
  } catch (err) {
    return {
      client: null,
      error: {
        code: 'SDK_LOAD_ERROR',
        message: err instanceof Error ? err.message : 'Unable to load Supabase authentication SDK.'
      }
    };
  }
}

/**
 * Clears the cached client singleton (useful when runtime config changes or in tests).
 */
export function resetSupabaseClient() {
  cachedClient = null;
  cachedConfigKey = null;
}
