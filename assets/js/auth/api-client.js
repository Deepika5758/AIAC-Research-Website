/**
 * ============================================================================
 * AIAC Research Centre - Backend API Client (Phase 7B.6)
 * ============================================================================
 *
 * Calls the AIAC FastAPI backend with the caller's Supabase access token.
 *
 * SECURITY:
 * - The token is taken from the Supabase SDK session on every request; it is
 *   never copied into localStorage/sessionStorage, logged or put in URLs.
 * - Only the PUBLIC backend base URL is configurable (window.AIAC_API_BASE,
 *   normally set by the git-ignored assets/js/auth/runtime-config.js).
 * - The backend remains the only authority for roles and account status.
 * ============================================================================
 */

import { getSession, refreshSession } from './auth-service.js';

export const DEFAULT_API_BASE = 'http://127.0.0.1:8000';
const DEFAULT_TIMEOUT_MS = 15000;

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details || null;
  }
}

/** Returns the configured backend base URL (no trailing slash). */
export function getApiBase() {
  const w = typeof window !== 'undefined' ? window : {};
  const raw = String(w.AIAC_API_BASE || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return DEFAULT_API_BASE;
    return url.origin + url.pathname.replace(/\/+$/, '');
  } catch (_err) {
    return DEFAULT_API_BASE;
  }
}

/** RFC 4122 v4 UUID for the Idempotency-Key header. */
export function newIdempotencyKey() {
  const c = typeof crypto !== 'undefined' ? crypto : null;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

function validationMessage(detail) {
  if (!Array.isArray(detail) || !detail.length) return 'The request was rejected by the server.';
  const first = detail[0] || {};
  const field = Array.isArray(first.loc) ? first.loc.filter((p) => p !== 'body' && p !== 'query').join('.') : '';
  const msg = String(first.msg || 'Invalid value').replace(/^Value error, /, '');
  return field ? field + ': ' + msg : msg;
}

async function toApiError(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch (_err) {
    payload = null;
  }
  const detail = payload ? payload.detail : null;
  if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.code) {
    return new ApiError(response.status, String(detail.code), String(detail.message || 'Request failed.'));
  }
  if (response.status === 422) {
    return new ApiError(422, 'VALIDATION_ERROR', validationMessage(detail), detail);
  }
  if (response.status === 401) {
    return new ApiError(401, 'INVALID_TOKEN', 'Your session is no longer valid. Please sign in again.');
  }
  if (response.status >= 500) {
    return new ApiError(response.status, 'SERVICE_UNAVAILABLE', 'The AIAC backend is temporarily unavailable. Please try again.');
  }
  return new ApiError(response.status, 'HTTP_' + response.status, typeof detail === 'string' ? detail : 'Request failed.');
}

async function currentAccessToken() {
  const res = await getSession();
  if (res && res.ok && res.session && res.session.access_token) return res.session.access_token;
  if (res && res.error && res.error.code === 'MISSING_CONFIG') {
    throw new ApiError(0, 'MISSING_CONFIG', res.error.message);
  }
  throw new ApiError(401, res && res.expired ? 'SESSION_EXPIRED' : 'NOT_SIGNED_IN',
    res && res.expired ? 'Your session has expired. Please sign in again.' : 'Please sign in to continue.');
}

async function send(path, options, token) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), options.timeoutMs || DEFAULT_TIMEOUT_MS) : null;
  try {
    return await fetch(getApiBase() + path, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      credentials: 'omit',
      signal: controller ? controller.signal : undefined
    });
  } catch (_err) {
    throw new ApiError(0, 'BACKEND_UNAVAILABLE',
      'Cannot reach the AIAC backend at ' + getApiBase() + '. Make sure the FastAPI server is running and try again.');
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Performs an authenticated JSON request.
 * options: { method, body, idempotencyKey, auth (default true), timeoutMs }
 * On 401 the Supabase session is refreshed once and the request is retried
 * with the SAME Idempotency-Key, so a retried mutation can never apply twice.
 */
export async function apiRequest(path, options = {}) {
  const auth = options.auth !== false;
  let token = auth ? await currentAccessToken() : null;
  let response = await send(path, options, token);

  if (auth && response.status === 401) {
    const refreshed = await refreshSession();
    if (refreshed && refreshed.ok && refreshed.session && refreshed.session.access_token) {
      token = refreshed.session.access_token;
      response = await send(path, options, token);
    }
    if (response.status === 401) {
      throw new ApiError(401, 'SESSION_EXPIRED', 'Your session has expired. Please sign in again.');
    }
  }

  if (!response.ok) throw await toApiError(response);
  if (response.status === 204) return null;
  try {
    return await response.json();
  } catch (_err) {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'The backend returned an unexpected response.');
  }
}

/** GET /api/v1/auth/me - the authoritative role and account status. */
export function fetchMe() {
  return apiRequest('/api/v1/auth/me');
}

/**
 * PATCH /api/v1/auth/me - update the caller's OWN editable profile fields.
 * Only `department` is accepted by the backend; the account is identified
 * solely by the access token, never by an ID in the body.
 */
export function updateMyProfile(fields) {
  return apiRequest('/api/v1/auth/me', {
    method: 'PATCH',
    body: { department: fields && fields.department != null ? String(fields.department) : null }
  });
}

/** Unauthenticated GET /health (used for diagnostics only). */
export function fetchHealth() {
  return apiRequest('/health', { auth: false, timeoutMs: 5000 });
}

export function buildQuery(params) {
  const search = new URLSearchParams();
  Object.keys(params || {}).forEach((key) => {
    const value = params[key];
    if (value === undefined || value === null || value === '' || value === 'all') return;
    search.set(key, String(value));
  });
  const text = search.toString();
  return text ? '?' + text : '';
}
