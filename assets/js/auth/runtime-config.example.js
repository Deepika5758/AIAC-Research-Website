/**
 * AIAC frontend runtime configuration - TEMPLATE (committed, placeholders only).
 *
 * The real file, assets/js/auth/runtime-config.js, is git-ignored. Generate it
 * from backend/.env (public values only) with:
 *
 *     python scripts/generate_frontend_config.py
 *
 * ONLY public values belong here: the Supabase project URL, the anon /
 * publishable key and the backend base URL. NEVER the service-role key.
 */
window.AIAC_SUPABASE_CONFIG = {
  url: 'https://YOUR_PROJECT_REF.supabase.co',
  anonKey: 'YOUR_SUPABASE_ANON_KEY'
};
window.AIAC_API_BASE = 'http://127.0.0.1:8000';
