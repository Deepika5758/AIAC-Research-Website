/**
 * ============================================================================
 * AIAC Research Centre - Supabase Client Configuration (Phase 7B.1)
 * ============================================================================
 *
 * SECURITY NOTES:
 * - Only the public Supabase Project URL and public anon/publishable key belong
 *   here. NEVER place `SUPABASE_SERVICE_ROLE_KEY` in frontend code.
 * - Replace the placeholder values below (or inject `window.AIAC_SUPABASE_CONFIG`)
 *   with your Dev project values before testing live Supabase Auth.
 * ============================================================================
 */

export const DEFAULT_SUPABASE_URL = 'https://YOUR_PROJECT_REF.supabase.co';
export const DEFAULT_SUPABASE_ANON_KEY = 'YOUR_SUPABASE_ANON_KEY';

const PLACEHOLDER_MARKERS = [
  'YOUR_PROJECT_REF',
  'YOUR_SUPABASE_ANON_KEY',
  'your-project-id',
  'your_supabase',
  'example.supabase.co'
];

/**
 * Returns the active Supabase frontend configuration, allowing optional
 * runtime overrides via `window.AIAC_SUPABASE_CONFIG`.
 */
export function getSupabaseConfig() {
  const runtime =
    typeof window !== 'undefined' && window.AIAC_SUPABASE_CONFIG && typeof window.AIAC_SUPABASE_CONFIG === 'object'
      ? window.AIAC_SUPABASE_CONFIG
      : {};

  const url = String(runtime.url || runtime.SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, '');
  const anonKey = String(runtime.anonKey || runtime.SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY).trim();

  return { url, anonKey };
}

/**
 * Best-effort check to prevent a service-role JWT from accidentally being used
 * in browser configuration. Only inspects standard JWT claim `role` without
 * trusting or verifying the token.
 */
function looksLikeServiceRoleJwt(key) {
  const parts = String(key || '').split('.');
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = atob(base64);
    const payload = JSON.parse(json);
    return payload && payload.role === 'service_role';
  } catch (_err) {
    return false;
  }
}

/**
 * Validates whether a usable public Supabase URL and anon/publishable key are
 * configured (rejects placeholders, non-HTTPS URLs, and service-role keys).
 */
export function validateSupabaseConfig(config = getSupabaseConfig()) {
  if (!config.url || !config.anonKey) {
    return { valid: false, reason: 'Supabase URL or anon key is missing.' };
  }

  const combined = `${config.url} ${config.anonKey}`;
  if (PLACEHOLDER_MARKERS.some((marker) => combined.includes(marker))) {
    return {
      valid: false,
      reason: 'Supabase credentials are still set to placeholder values.'
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(config.url);
  } catch (_err) {
    return { valid: false, reason: 'Supabase URL is not a valid URL.' };
  }

  const isLocalHttp = parsedUrl.protocol === 'http:' && (parsedUrl.hostname === '127.0.0.1' || parsedUrl.hostname === 'localhost');
  if (parsedUrl.protocol !== 'https:' && !isLocalHttp) {
    return { valid: false, reason: 'Supabase URL must use HTTPS.' };
  }

  if (looksLikeServiceRoleJwt(config.anonKey)) {
    return {
      valid: false,
      reason: 'Refused configuration: service_role key must never be used in frontend code.'
    };
  }

  return { valid: true, reason: '' };
}

export function isSupabaseConfigured() {
  return validateSupabaseConfig().valid;
}
