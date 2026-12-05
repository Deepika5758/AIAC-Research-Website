/**
 * AIAC Research Lab - People & Researchers Directory Client
 * Connects people.html to the FastAPI People API, Supabase Auth, and Supabase Storage.
 */

(function () {
  'use strict';

  const API_ORIGIN = (window.AIAC_API_ORIGIN || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const PEOPLE_API_BASE = `${API_ORIGIN}/api/v1/people`;
  const SESSION_STORAGE_KEY = 'aiac_people_admin_session';
  const SUPABASE_URL_STORAGE_KEY = 'aiac_supabase_url';
  const SUPABASE_ANON_STORAGE_KEY = 'aiac_supabase_anon_key';
  const ALLOWED_ADMIN_ROLES = new Set(['admin', 'faculty']);
  const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
  const ALLOWED_AVATAR_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

  const FALLBACK_PODS = [
    { id: null, slug: 'pod-01', number: '01', name: 'Regional NLP & Indic LLMs' },
    { id: null, slug: 'pod-02', number: '02', name: 'Edge AI & Vision Systems' },
    { id: null, slug: 'pod-03', number: '03', name: 'Agentic AI & Autonomous Loops' },
    { id: null, slug: 'pod-04', number: '04', name: 'Healthcare & Bio-Signals' },
    { id: null, slug: 'pod-05', number: '05', name: 'Secure AI & Model Ethics' },
    { id: null, slug: 'pod-06', number: '06', name: 'Systems, HPC & MLOps' },
  ];

  const state = {
    people: [],
    pods: [],
    filters: {
      search: '',
      role_type: '',
      pod_id: 'All',
      interest: '',
    },
    formInterests: [],
    formSecondaryRoles: [],
    formPodAssignments: [],
    pendingAvatarFile: null,
    pendingAvatarObjectUrl: null,
    editingPerson: null,
    deletingPerson: null,
    isLoading: false,
  };

  let searchDebounceTimer = null;

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHttpUrl(value) {
    if (!value || typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (/^https?:\/\/\S+$/i.test(trimmed)) {
      return trimmed;
    }
    return null;
  }

  function getInitials(name) {
    const parts = String(name || '')
      .replace(/^(dr\.?|prof\.?)\s+/i, '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!parts.length) return 'AI';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function notify(message, icon = '✓') {
    if (typeof window.showToast === 'function') {
      window.showToast(message, icon);
    }
  }

  function bindSpotlightCards(container) {
    if (!container) return;
    container.querySelectorAll('.spotlight-card, .pod-editorial-card').forEach((card) => {
      if (card.dataset.spotlightBound === 'true') return;
      card.dataset.spotlightBound = 'true';
      card.addEventListener('mousemove', (e) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty('--mouse-x', `${e.clientX - rect.left}px`);
        card.style.setProperty('--mouse-y', `${e.clientY - rect.top}px`);
      });
    });
  }

  function getSupabaseConfig() {
    const globalCfg = window.AIAC_SUPABASE_CONFIG || {};
    const metaUrl = document.querySelector('meta[name="aiac-supabase-url"]')?.getAttribute('content') || '';
    const metaKey = document.querySelector('meta[name="aiac-supabase-anon-key"]')?.getAttribute('content') || '';
    const storedUrl = localStorage.getItem(SUPABASE_URL_STORAGE_KEY) || '';
    const storedKey = localStorage.getItem(SUPABASE_ANON_STORAGE_KEY) || '';

    return {
      url: String(globalCfg.url || metaUrl || storedUrl || '').trim().replace(/\/+$/, ''),
      anonKey: String(globalCfg.anonKey || metaKey || storedKey || '').trim(),
    };
  }

  function getSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.access_token) return null;
      if (parsed.expires_at && Date.now() / 1000 >= Number(parsed.expires_at)) {
        sessionStorage.removeItem(SESSION_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
  }

  function saveSession(session) {
    sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  }

  function clearSession() {
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
  }

  function isAdminSession(session = getSession()) {
    return Boolean(session && ALLOWED_ADMIN_ROLES.has(String(session.role || '').toLowerCase()));
  }

  function extractErrorMessage(payload, fallback) {
    if (!payload) return fallback;
    if (typeof payload.detail === 'string') return payload.detail;
    if (Array.isArray(payload.detail)) {
      return payload.detail
        .map((err) => {
          const loc = Array.isArray(err.loc) ? err.loc.slice(1).join('.') : '';
          return loc ? `${loc}: ${err.msg}` : err.msg;
        })
        .join('; ');
    }
    if (typeof payload.error_description === 'string') return payload.error_description;
    if (typeof payload.msg === 'string') return payload.msg;
    if (typeof payload.message === 'string') return payload.message;
    return fallback;
  }

  async function apiRequest(path, { method = 'GET', body = null, requiresAuth = false } = {}) {
    const headers = {};
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    if (body !== null && !isFormData) {
      headers['Content-Type'] = 'application/json';
    }

    if (requiresAuth) {
      const session = getSession();
      if (!session || !session.access_token) {
        const err = new Error('Please sign in as faculty or admin first.');
        err.status = 401;
        throw err;
      }
      headers.Authorization = `Bearer ${session.access_token}`;
    }

    const response = await fetch(`${PEOPLE_API_BASE}${path}`, {
      method,
      headers,
      body: body === null ? undefined : (isFormData ? body : JSON.stringify(body)),
    });

    let payload = null;
    const text = await response.text();
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = null;
      }
    }

    if (!response.ok) {
      if (response.status === 401 && requiresAuth) {
        clearSession();
        updateAdminControls();
        renderAllSections();
      }
      const fallback = `Request failed (${response.status})`;
      const err = new Error(extractErrorMessage(payload, fallback));
      err.status = response.status;
      throw err;
    }

    return payload;
  }

  async function signInWithSupabase(email, password, supabaseUrl, supabaseAnonKey) {
    if (!supabaseUrl || !supabaseAnonKey) {
      throw new Error('Configure your public Supabase URL and Anon/Publishable Key before signing in.');
    }

    const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: supabaseAnonKey,
      },
      body: JSON.stringify({ email, password }),
    });

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(extractErrorMessage(payload, 'Invalid email or password.'));
    }

    const role = String(payload?.user?.app_metadata?.role || '').trim().toLowerCase();
    const expiresAt = payload?.expires_at || (payload?.expires_in ? Math.floor(Date.now() / 1000) + Number(payload.expires_in) : null);

    if (!ALLOWED_ADMIN_ROLES.has(role)) {
      throw new Error('Signed in, but your account does not have admin or faculty permissions in app_metadata.role.');
    }

    const session = {
      access_token: payload.access_token,
      refresh_token: payload.refresh_token || '',
      email: payload?.user?.email || email,
      role,
      expires_at: expiresAt,
    };

    saveSession(session);
    return session;
  }

  function hasActiveFilters() {
    return Boolean(
      state.filters.search.trim() ||
      state.filters.role_type ||
      (state.filters.pod_id && state.filters.pod_id !== 'All') ||
      state.filters.interest
    );
  }

  function resetAllFilters() {
    state.filters = { search: '', role_type: '', pod_id: 'All', interest: '' };
    const searchInput = document.getElementById('people-search-input');
    const roleFilter = document.getElementById('people-role-filter');
    const podFilter = document.getElementById('researcher-pod-filter');
    const interestFilter = document.getElementById('people-interest-filter');
    if (searchInput) searchInput.value = '';
    if (roleFilter) roleFilter.value = '';
    if (podFilter) podFilter.value = 'All';
    if (interestFilter) interestFilter.value = '';
    loadDirectory();
  }

  function buildListQueryString() {
    const params = new URLSearchParams();
    if (state.filters.role_type) params.set('role_type', state.filters.role_type);
    if (state.filters.pod_id && state.filters.pod_id !== 'All') params.set('pod_id', state.filters.pod_id);
    if (state.filters.interest) params.set('interest', state.filters.interest);
    if (state.filters.search.trim()) params.set('search', state.filters.search.trim());
    const qs = params.toString();
    return qs ? `/?${qs}` : '/';
  }

  function setStatusBanner(type, message, showRetry = false) {
    const banner = document.getElementById('people-status-banner');
    if (!banner) return;

    if (!message) {
      banner.className = 'hidden mb-10';
      banner.innerHTML = '';
      return;
    }

    const styles = {
      loading: 'border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300',
      error: 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-300',
      info: 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300',
    };

    banner.className = `mb-10 rounded-xl border px-4 py-3 text-xs font-mono flex flex-wrap items-center justify-between gap-3 ${styles[type] || styles.loading}`;
    banner.innerHTML = `
      <span>${escapeHtml(message)}</span>
      ${showRetry ? '<button id="people-retry-btn" type="button" class="px-3 py-1 rounded border border-current text-[11px] font-mono hover:opacity-80 transition">Retry</button>' : ''}
    `;

    const retryBtn = document.getElementById('people-retry-btn');
    if (retryBtn) {
      retryBtn.addEventListener('click', () => {
        loadMetadata();
        loadDirectory();
      });
    }
  }

  function renderLoadingSkeletons() {
    const skeletonCard = `
      <div class="p-6 rounded-xl bg-white dark:bg-[#111216] border border-[#e5e7eb] dark:border-[#1e2027] animate-pulse space-y-3">
        <div class="flex items-center gap-3">
          <div class="w-10 h-10 rounded-full bg-zinc-200 dark:bg-zinc-800"></div>
          <div class="space-y-1.5 flex-1">
            <div class="h-3 w-24 rounded bg-zinc-200 dark:bg-zinc-800"></div>
            <div class="h-4 w-36 rounded bg-zinc-200 dark:bg-zinc-800"></div>
          </div>
        </div>
        <div class="h-3 w-full rounded bg-zinc-100 dark:bg-zinc-900"></div>
        <div class="h-3 w-2/3 rounded bg-zinc-100 dark:bg-zinc-900"></div>
      </div>
    `;

    const leadGrid = document.getElementById('leadership-grid');
    const resGrid = document.getElementById('researchers-grid');
    if (leadGrid) leadGrid.innerHTML = skeletonCard.repeat(3);
    if (resGrid) resGrid.innerHTML = skeletonCard.repeat(3);
  }

  function updateAdminControls() {
    const session = getSession();
    const isAdmin = isAdminSession(session);

    const badge = document.getElementById('admin-session-badge');
    const badgeLabel = document.getElementById('admin-session-label');
    const addBtn = document.getElementById('admin-open-add-btn');
    const loginBtn = document.getElementById('admin-open-login-btn');
    const logoutBtn = document.getElementById('admin-logout-btn');

    if (isAdmin) {
      if (badge) badge.classList.remove('hidden');
      if (badgeLabel) badgeLabel.textContent = `${session.email} (${session.role})`;
      if (addBtn) addBtn.classList.remove('hidden');
      if (loginBtn) loginBtn.classList.add('hidden');
      if (logoutBtn) logoutBtn.classList.remove('hidden');
    } else {
      if (badge) badge.classList.add('hidden');
      if (addBtn) addBtn.classList.add('hidden');
      if (loginBtn) loginBtn.classList.remove('hidden');
      if (logoutBtn) logoutBtn.classList.add('hidden');
    }
  }

  function renderCouncilsSection() {
    const councilsGrid = document.getElementById('councils-grid');
    if (!councilsGrid) return;

    const councils = typeof PEOPLE_DATA !== 'undefined' && Array.isArray(PEOPLE_DATA.councils)
      ? PEOPLE_DATA.councils
      : [];

    if (!councils.length) {
      document.getElementById('councils-section')?.classList.add('hidden');
      return;
    }

    const councilsStat = document.getElementById('stat-councils-count');
    if (councilsStat) councilsStat.textContent = String(councils.length);

    councilsGrid.innerHTML = councils.map((c) => `
      <article class="spotlight-card pod-editorial-card p-6 rounded-xl bg-white dark:bg-[#111216] border border-[#e5e7eb] dark:border-[#1e2027] shadow-sm hover:shadow-lg hover:-translate-y-1 transition duration-300 flex flex-col justify-between">
        <div>
          <div class="flex items-center justify-between mb-2">
            <span class="text-xs font-mono text-blue-600 dark:text-blue-400 font-semibold">${escapeHtml(c.councilName)}</span>
            <span class="text-[11px] font-mono text-[#9ca3af] dark:text-[#555b68]">${escapeHtml(c.assignedPod)}</span>
          </div>
          <h3 class="text-sm font-medium text-[#090a0f] dark:text-white mb-2">Lead: ${escapeHtml(c.leadName)}</h3>
          <p class="text-xs text-[#4b5563] dark:text-[#9ca3af] leading-relaxed mb-4">${escapeHtml(c.mandate)}</p>
        </div>
        <div class="pt-3 border-t border-[#f3f4f6] dark:border-[#181a22] flex flex-wrap gap-1 text-[11px] font-mono text-[#6b7280] dark:text-[#808695]">
          ${(c.interests || []).map((i) => `<span class="px-2 py-0.5 rounded bg-[#f3f4f6] dark:bg-[#17181f] border border-[#e5e7eb] dark:border-[#222222]">${escapeHtml(i)}</span>`).join('')}
        </div>
      </article>
    `).join('');

    bindSpotlightCards(councilsGrid);
  }

  function renderAvatarHtml(person, sizeClass = 'w-10 h-10 text-xs') {
    const safeAvatar = safeHttpUrl(person.avatar_url);
    const initials = escapeHtml(getInitials(person.name));
    const safeName = escapeHtml(person.name);

    if (safeAvatar) {
      return `
        <div class="relative ${sizeClass} shrink-0">
          <img src="${escapeHtml(safeAvatar)}" alt="${safeName}" loading="lazy"
            class="${sizeClass} rounded-full object-cover border border-[#e5e7eb] dark:border-[#262933]"
            onerror="this.classList.add('hidden'); this.nextElementSibling.classList.remove('hidden');" />
          <div class="hidden ${sizeClass} rounded-full bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-900/60 text-blue-700 dark:text-blue-300 font-mono font-semibold flex items-center justify-center">
            ${initials}
          </div>
        </div>
      `;
    }

    return `
      <div class="${sizeClass} shrink-0 rounded-full bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-900/60 text-blue-700 dark:text-blue-300 font-mono font-semibold flex items-center justify-center">
        ${initials}
      </div>
    `;
  }

  function getRoleBadgeMeta(person) {
    const roleType = person.primary_role_type || person.roles?.[0]?.role_type || '';
    const designation = person.designation || person.roles?.[0]?.role_title || person.category || 'Member';
    const badgeStyles = {
      leadership: 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 border-blue-200 dark:border-blue-900/50',
      pod_anchor: 'bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-900/50',
      council_lead: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-900/50',
      researcher: 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-200 dark:border-zinc-700',
    };
    return {
      designation,
      styleClass: badgeStyles[roleType] || badgeStyles.researcher,
      extraRolesCount: Math.max(0, (person.roles?.length || 0) - 1),
    };
  }

  function renderContactLinks(person) {
    const linkEntries = [];
    const safeGithub = safeHttpUrl(person.github_url);
    if (safeGithub) {
      linkEntries.push({ label: 'GitHub', url: safeGithub });
    }
    if (person.links && typeof person.links === 'object') {
      Object.entries(person.links).forEach(([key, val]) => {
        const safeUrl = safeHttpUrl(val);
        if (safeUrl) {
          linkEntries.push({ label: key, url: safeUrl });
        }
      });
    }

    if (!linkEntries.length) return '';

    return `
      <div class="flex flex-wrap items-center gap-2 mt-3" data-stop-card-click="true">
        ${linkEntries.slice(0, 3).map((entry) => `
          <a href="${escapeHtml(entry.url)}" target="_blank" rel="noopener noreferrer"
             class="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[#e5e7eb] dark:border-[#222630] bg-[#fafafb] dark:bg-[#0b0d12] text-[10px] font-mono text-[#4b5563] dark:text-[#9ca3af] hover:text-blue-600 dark:hover:text-blue-400 hover:border-blue-400 transition">
            <span>${escapeHtml(entry.label)}</span>
            <span>↗</span>
          </a>
        `).join('')}
      </div>
    `;
  }

  function renderPodBadge(person) {
    const primaryPod = person.pod_assignments?.[0];
    if (primaryPod && primaryPod.pod_slug) {
      const extraCount = (person.pod_assignments?.length || 0) - 1;
      return `
        <a href="pod.html?id=${encodeURIComponent(primaryPod.pod_slug)}" data-stop-card-click="true"
           class="text-[10px] font-mono text-[#6b7280] dark:text-[#808695] hover:text-blue-600 dark:hover:text-blue-400 font-semibold uppercase shrink-0">
          ${escapeHtml(primaryPod.pod_slug)}${extraCount > 0 ? ` +${extraCount}` : ''}
        </a>
      `;
    }
    if (person.assigned_pod_label) {
      return `<span class="text-[10px] font-mono text-[#6b7280] dark:text-[#808695] truncate max-w-[140px]">${escapeHtml(person.assigned_pod_label)}</span>`;
    }
    return '';
  }

  function renderPersonCard(person) {
    const isAdmin = isAdminSession();
    const { designation, styleClass, extraRolesCount } = getRoleBadgeMeta(person);
    const interests = Array.isArray(person.interests) ? person.interests : [];
    const safeDepartment = person.affiliation || person.assigned_pod_label || person.category || '';

    return `
      <article data-person-card="${escapeHtml(person.id)}" data-person-slug="${escapeHtml(person.slug)}" tabindex="0"
        class="spotlight-card pod-editorial-card p-6 rounded-xl bg-white dark:bg-[#111216] border border-[#e5e7eb] dark:border-[#1e2027] shadow-sm hover:shadow-lg hover:-translate-y-1 transition duration-300 flex flex-col justify-between cursor-pointer focus:outline-none focus:ring-2 focus:ring-blue-500">
        <div>
          <div class="flex items-start justify-between gap-2 mb-3">
            <div class="flex flex-wrap items-center gap-1.5 min-w-0">
              <span class="text-[10px] font-mono uppercase px-2 py-0.5 rounded border font-semibold ${styleClass}">
                ${escapeHtml(designation)}
              </span>
              ${extraRolesCount > 0 ? `<span class="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#f3f4f6] dark:bg-[#17181f] border border-[#e5e7eb] dark:border-[#262933] text-[#6b7280] dark:text-[#9ca3af]" title="Additional roles assigned">+${extraRolesCount}</span>` : ''}
            </div>
            ${renderPodBadge(person)}
          </div>

          <div class="flex items-center gap-3 mb-3">
            ${renderAvatarHtml(person)}
            <div class="min-w-0">
              <h3 class="text-base font-medium text-[#090a0f] dark:text-white truncate">${escapeHtml(person.name)}</h3>
              ${safeDepartment ? `<div class="text-[11px] font-mono text-[#6b7280] dark:text-[#808695] truncate">${escapeHtml(safeDepartment)}</div>` : ''}
            </div>
          </div>

          ${person.bio ? `<p class="text-xs text-[#4b5563] dark:text-[#9ca3af] leading-relaxed mb-3 line-clamp-3">${escapeHtml(person.bio)}</p>` : ''}
          ${renderContactLinks(person)}
        </div>

        <div class="pt-3 mt-4 border-t border-[#f3f4f6] dark:border-[#181a22] space-y-3">
          <div>
            <div class="text-[10px] font-mono uppercase text-[#9ca3af] dark:text-[#555b68] mb-1.5 font-semibold">Research Interests</div>
            <div class="flex flex-wrap gap-1 text-[10px] font-mono text-[#4b5563] dark:text-[#9ca3af]">
              ${interests.length
                ? interests.map((tag) => `<span class="px-2 py-0.5 rounded bg-[#f3f4f6] dark:bg-[#17181f] border border-[#e5e7eb] dark:border-[#222222]">${escapeHtml(tag)}</span>`).join('')
                : '<span class="text-[#9ca3af] italic">None listed</span>'}
            </div>
          </div>

          <div class="flex items-center justify-between gap-2 pt-1">
            <span class="text-[10px] font-mono text-blue-600 dark:text-blue-400">View Profile →</span>
            ${isAdmin ? `
              <div class="flex items-center gap-1.5" data-stop-card-click="true">
                <button type="button" data-edit-person="${escapeHtml(person.id)}"
                  class="px-2.5 py-1 rounded border border-[#e5e7eb] dark:border-[#262933] bg-[#fafafb] dark:bg-[#17181f] text-[10px] font-mono text-[#090a0f] dark:text-white hover:border-blue-500 transition">
                  Edit
                </button>
                <button type="button" data-delete-person="${escapeHtml(person.id)}"
                  class="px-2.5 py-1 rounded border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-[10px] font-mono text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 transition">
                  Delete
                </button>
              </div>
            ` : ''}
          </div>
        </div>
      </article>
    `;
  }

  function attachCardInteractions(container) {
    if (!container) return;

    bindSpotlightCards(container);

    container.querySelectorAll('[data-person-card]').forEach((card) => {
      const openDetail = () => {
        const identifier = card.getAttribute('data-person-slug') || card.getAttribute('data-person-card');
        if (identifier) openPersonDetailModal(identifier);
      };

      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-stop-card-click="true"]')) return;
        openDetail();
      });

      card.addEventListener('keydown', (e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('[data-stop-card-click="true"]')) {
          e.preventDefault();
          openDetail();
        }
      });
    });

    container.querySelectorAll('[data-edit-person]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openPersonFormModal(btn.getAttribute('data-edit-person'));
      });
    });

    container.querySelectorAll('[data-delete-person]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        openDeleteModal(btn.getAttribute('data-delete-person'));
      });
    });

    container.querySelectorAll('[data-empty-reset-filters]').forEach((btn) => {
      btn.addEventListener('click', resetAllFilters);
    });
  }

  function updateTelemetryStats(people) {
    if (hasActiveFilters()) return;

    const leadershipCount = people.filter(
      (p) => p.primary_role_type === 'leadership' || p.roles?.some((r) => r.role_type === 'leadership')
    ).length;
    const researchersCount = people.length - leadershipCount;

    const distinctPods = new Set();
    people.forEach((p) => {
      (p.pod_assignments || []).forEach((pa) => {
        if (pa.pod_slug || pa.pod_id) distinctPods.add(pa.pod_slug || pa.pod_id);
      });
    });

    const facEl = document.getElementById('stat-faculty-count');
    const resEl = document.getElementById('stat-researchers-count');
    const podsEl = document.getElementById('stat-pods-count');

    if (facEl) facEl.textContent = String(leadershipCount);
    if (resEl) resEl.textContent = String(researchersCount);
    if (podsEl) {
      if (state.pods.length > 0) {
        podsEl.textContent = String(state.pods.length);
      } else {
        podsEl.textContent = String(distinctPods.size);
      }
    }
  }

  function renderEmptySectionCard(message, showReset) {
    return `
      <div class="col-span-full p-8 rounded-xl border border-dashed border-[#e5e7eb] dark:border-[#1e2027] text-center space-y-3">
        <p class="text-xs font-mono text-[#6b7280] dark:text-[#808695]">${escapeHtml(message)}</p>
        ${showReset ? '<button type="button" data-empty-reset-filters="true" class="px-3 py-1.5 rounded-md border border-[#e5e7eb] dark:border-[#1e2027] text-[11px] font-mono text-[#090a0f] dark:text-white hover:border-blue-500 transition">Clear all filters</button>' : ''}
      </div>
    `;
  }

  function renderAllSections() {
    const leadershipSection = document.getElementById('leadership-section');
    const researchersSection = document.getElementById('researchers-section');
    const leadGrid = document.getElementById('leadership-grid');
    const resGrid = document.getElementById('researchers-grid');
    const leadBadge = document.getElementById('leadership-count-badge');
    const resBadge = document.getElementById('researchers-count-badge');
    const summaryEl = document.getElementById('people-filter-summary');

    const leadership = [];
    const researchers = [];

    state.people.forEach((person) => {
      const isLeader =
        person.primary_role_type === 'leadership' ||
        person.roles?.some((r) => r.role_type === 'leadership');
      if (isLeader) {
        leadership.push(person);
      } else {
        researchers.push(person);
      }
    });

    const roleOrder = { pod_anchor: 0, council_lead: 1, researcher: 2 };
    researchers.sort((a, b) => {
      const aRank = roleOrder[a.primary_role_type] ?? 3;
      const bRank = roleOrder[b.primary_role_type] ?? 3;
      if (aRank !== bRank) return aRank - bRank;
      return String(a.name).localeCompare(String(b.name));
    });

    if (leadBadge) leadBadge.textContent = `${leadership.length} ${leadership.length === 1 ? 'PROFILE' : 'PROFILES'}`;
    if (resBadge) resBadge.textContent = `${researchers.length} ${researchers.length === 1 ? 'PROFILE' : 'PROFILES'}`;

    const activeFilters = hasActiveFilters();
    if (summaryEl) {
      summaryEl.textContent = activeFilters
        ? `Showing ${state.people.length} matching ${state.people.length === 1 ? 'profile' : 'profiles'}`
        : `Showing ${state.people.length} directory ${state.people.length === 1 ? 'profile' : 'profiles'}`;
    }

    if (leadershipSection && leadGrid) {
      if (activeFilters && leadership.length === 0 && researchers.length > 0) {
        leadershipSection.classList.add('hidden');
      } else {
        leadershipSection.classList.remove('hidden');
        leadGrid.innerHTML = leadership.length
          ? leadership.map(renderPersonCard).join('')
          : renderEmptySectionCard(
              activeFilters ? 'No faculty or leadership profiles match your filters.' : 'No faculty or leadership profiles found.',
              activeFilters
            );
        attachCardInteractions(leadGrid);
      }
    }

    if (researchersSection && resGrid) {
      if (activeFilters && researchers.length === 0 && leadership.length > 0) {
        researchersSection.classList.add('hidden');
      } else {
        researchersSection.classList.remove('hidden');
        resGrid.innerHTML = researchers.length
          ? researchers.map(renderPersonCard).join('')
          : renderEmptySectionCard(
              activeFilters ? 'No researcher or pod anchor profiles match your filters.' : 'No researcher or pod anchor profiles found.',
              activeFilters
            );
        attachCardInteractions(resGrid);
      }
    }
  }

  function populatePodSelectors() {
    const podsToUse = state.pods.length ? state.pods : FALLBACK_PODS;

    const filterSelect = document.getElementById('researcher-pod-filter');
    if (filterSelect) {
      const current = state.filters.pod_id || 'All';
      filterSelect.innerHTML = '<option value="All">All Squads & Pods</option>' +
        podsToUse.map((pod) => `<option value="${escapeHtml(pod.slug)}">Pod ${escapeHtml(pod.number)}: ${escapeHtml(pod.name)}</option>`).join('');
      filterSelect.value = current;
    }

    const formPodSelect = document.getElementById('person-pod-select');
    if (formPodSelect) {
      formPodSelect.innerHTML = '<option value="">Select Pod...</option>' +
        podsToUse.map((pod) => `<option value="${escapeHtml(pod.id || pod.slug)}" data-pod-slug="${escapeHtml(pod.slug)}" data-pod-label="Pod ${escapeHtml(pod.number)}: ${escapeHtml(pod.name)}">Pod ${escapeHtml(pod.number)}: ${escapeHtml(pod.name)}</option>`).join('');
    }
  }

  async function loadMetadata() {
    try {
      const [interestsRes, designationsRes, podsRes] = await Promise.all([
        apiRequest('/meta/interests'),
        apiRequest('/meta/designations'),
        apiRequest('/meta/pods').catch(() => ({ pods: [] })),
      ]);

      const interestSelect = document.getElementById('people-interest-filter');
      const interestList = document.getElementById('interest-suggestions');
      const interests = Array.isArray(interestsRes?.interests) ? interestsRes.interests : [];

      if (interestSelect) {
        const current = state.filters.interest;
        interestSelect.innerHTML = '<option value="">All Research Interests</option>' +
          interests.map((tag) => `<option value="${escapeHtml(tag)}">${escapeHtml(tag)}</option>`).join('');
        interestSelect.value = current;
      }

      if (interestList) {
        interestList.innerHTML = interests.map((tag) => `<option value="${escapeHtml(tag)}"></option>`).join('');
      }

      const designationList = document.getElementById('designation-suggestions');
      const designations = Array.isArray(designationsRes?.designations) ? designationsRes.designations : [];
      if (designationList) {
        designationList.innerHTML = designations.map((d) => `<option value="${escapeHtml(d)}"></option>`).join('');
      }

      state.pods = Array.isArray(podsRes?.pods) ? podsRes.pods : [];
      populatePodSelectors();
      if (state.pods.length > 0) {
        const podsEl = document.getElementById('stat-pods-count');
        if (podsEl) podsEl.textContent = String(state.pods.length);
      }
    } catch {
      populatePodSelectors();
    }
  }

  async function loadDirectory() {
    state.isLoading = true;
    setStatusBanner('loading', 'Loading researcher and faculty profiles...');
    renderLoadingSkeletons();

    try {
      const data = await apiRequest(buildListQueryString());
      state.people = Array.isArray(data?.items) ? data.items : [];
      setStatusBanner(null, '');
      updateTelemetryStats(state.people);
      renderAllSections();
    } catch (err) {
      state.people = [];
      renderAllSections();
      const summaryEl = document.getElementById('people-filter-summary');
      if (summaryEl) summaryEl.textContent = 'Directory unavailable';
      const message = err instanceof TypeError
        ? 'Could not connect to the AIAC backend API. Ensure FastAPI is running on http://127.0.0.1:8000.'
        : err.message;
      setStatusBanner('error', message, true);
    } finally {
      state.isLoading = false;
    }
  }

  function openModal(modalId) {
    const el = document.getElementById(modalId);
    if (!el) return;
    el.classList.remove('hidden');
    document.body.classList.add('overflow-hidden');
  }

  function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (!el) return;
    el.classList.add('hidden');
    if (modalId === 'person-form-modal') {
      clearPendingAvatarFile(false);
    }
    const anyOpen = ['person-detail-modal', 'admin-login-modal', 'person-form-modal', 'delete-person-modal']
      .some((id) => !document.getElementById(id)?.classList.contains('hidden'));
    if (!anyOpen) {
      document.body.classList.remove('overflow-hidden');
    }
  }

  async function openPersonDetailModal(identifier) {
    const titleEl = document.getElementById('person-detail-title');
    const bodyEl = document.getElementById('person-detail-body');
    if (!titleEl || !bodyEl) return;

    titleEl.textContent = 'Loading profile...';
    bodyEl.innerHTML = '<div class="py-8 text-center text-xs font-mono text-[#6b7280]">Fetching profile details...</div>';
    openModal('person-detail-modal');

    try {
      const person = await apiRequest(`/${encodeURIComponent(identifier)}`);
      const { designation, styleClass } = getRoleBadgeMeta(person);
      titleEl.textContent = person.name;

      const linksList = [];
      const safeGithub = safeHttpUrl(person.github_url);
      if (safeGithub) linksList.push({ label: 'GitHub', url: safeGithub });
      if (person.links && typeof person.links === 'object') {
        Object.entries(person.links).forEach(([k, v]) => {
          const safeUrl = safeHttpUrl(v);
          if (safeUrl) linksList.push({ label: k, url: safeUrl });
        });
      }

      bodyEl.innerHTML = `
        <div class="flex flex-col sm:flex-row sm:items-center gap-4">
          ${renderAvatarHtml(person, 'w-16 h-16 text-base')}
          <div class="space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-[11px] font-mono uppercase px-2.5 py-0.5 rounded border font-semibold ${styleClass}">${escapeHtml(designation)}</span>
              ${person.category ? `<span class="text-[11px] font-mono text-[#6b7280] dark:text-[#808695]">${escapeHtml(person.category)}</span>` : ''}
            </div>
            ${person.affiliation ? `<div class="text-xs font-mono text-[#4b5563] dark:text-[#9ca3af]">${escapeHtml(person.affiliation)}</div>` : ''}
            ${person.assigned_pod_label ? `<div class="text-xs font-mono text-blue-600 dark:text-blue-400">${escapeHtml(person.assigned_pod_label)}</div>` : ''}
          </div>
        </div>

        ${person.bio ? `
          <div>
            <div class="text-[10px] font-mono uppercase text-[#9ca3af] mb-1">Biography & Focus</div>
            <p class="text-xs sm:text-sm text-[#374151] dark:text-[#d1d5db] leading-relaxed whitespace-pre-line">${escapeHtml(person.bio)}</p>
          </div>
        ` : ''}

        ${person.roles?.length ? `
          <div>
            <div class="text-[10px] font-mono uppercase text-[#9ca3af] mb-1.5">Designations & Roles</div>
            <div class="flex flex-wrap gap-2">
              ${person.roles.map((r) => `
                <span class="px-2.5 py-1 rounded-md border border-[#e5e7eb] dark:border-[#222630] bg-[#fafafb] dark:bg-[#08090c] text-[11px] font-mono">
                  ${escapeHtml(r.role_title)} · <span class="text-[#6b7280]">${escapeHtml(r.role_type)}</span>${r.is_primary ? ' ★' : ''}
                </span>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${person.pod_assignments?.length ? `
          <div>
            <div class="text-[10px] font-mono uppercase text-[#9ca3af] mb-1.5">Pod Assignments</div>
            <div class="flex flex-wrap gap-2">
              ${person.pod_assignments.map((pa) => `
                <a href="pod.html?id=${encodeURIComponent(pa.pod_slug || pa.pod_id)}"
                   class="px-2.5 py-1 rounded-md border border-[#e5e7eb] dark:border-[#222630] bg-[#fafafb] dark:bg-[#08090c] text-[11px] font-mono hover:border-blue-500 transition">
                  ${escapeHtml(pa.pod_name || pa.pod_slug || pa.pod_id)} (${escapeHtml(pa.assignment_role)})
                </a>
              `).join('')}
            </div>
          </div>
        ` : ''}

        <div>
          <div class="text-[10px] font-mono uppercase text-[#9ca3af] mb-1.5">Research Interests</div>
          <div class="flex flex-wrap gap-1.5">
            ${(person.interests || []).length
              ? person.interests.map((tag) => `<span class="px-2.5 py-1 rounded bg-[#f3f4f6] dark:bg-[#17181f] border border-[#e5e7eb] dark:border-[#222222] text-xs font-mono">${escapeHtml(tag)}</span>`).join('')
              : '<span class="text-xs text-[#9ca3af] italic">No research interests listed.</span>'}
          </div>
        </div>

        <div>
          <div class="text-[10px] font-mono uppercase text-[#9ca3af] mb-1.5">Contact & Profile Links</div>
          ${linksList.length
            ? `<div class="flex flex-wrap gap-2">
                ${linksList.map((link) => `
                  <a href="${escapeHtml(link.url)}" target="_blank" rel="noopener noreferrer"
                     class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#e5e7eb] dark:border-[#222630] bg-[#fafafb] dark:bg-[#08090c] text-xs font-mono text-blue-600 dark:text-blue-400 hover:border-blue-500 transition">
                    <span>${escapeHtml(link.label)}</span>
                    <span>↗</span>
                  </a>
                `).join('')}
              </div>`
            : '<span class="text-xs text-[#9ca3af] italic">No external links provided.</span>'}
        </div>
      `;
    } catch (err) {
      titleEl.textContent = 'Profile Unavailable';
      bodyEl.innerHTML = `<div class="rounded-md border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 p-4 text-xs text-red-800 dark:text-red-300">${escapeHtml(err.message)}</div>`;
    }
  }

  function updateAvatarPreview() {
    const imgEl = document.getElementById('person-avatar-preview-img');
    const fallbackEl = document.getElementById('person-avatar-preview-fallback');
    const nameVal = document.getElementById('person-name')?.value || '';
    const urlVal = safeHttpUrl(document.getElementById('person-avatar-url')?.value || '');
    if (!imgEl || !fallbackEl) return;

    fallbackEl.textContent = getInitials(nameVal);

    const previewSrc = state.pendingAvatarObjectUrl || urlVal;
    if (previewSrc) {
      imgEl.onerror = () => {
        imgEl.classList.add('hidden');
        fallbackEl.classList.remove('hidden');
      };
      imgEl.onload = () => {
        imgEl.classList.remove('hidden');
        fallbackEl.classList.add('hidden');
      };
      imgEl.src = previewSrc;
    } else {
      imgEl.removeAttribute('src');
      imgEl.classList.add('hidden');
      fallbackEl.classList.remove('hidden');
    }
  }

  function clearPendingAvatarFile(refreshPreview = true) {
    if (state.pendingAvatarObjectUrl) {
      URL.revokeObjectURL(state.pendingAvatarObjectUrl);
      state.pendingAvatarObjectUrl = null;
    }
    state.pendingAvatarFile = null;
    const fileInput = document.getElementById('person-avatar-file');
    const fileNameEl = document.getElementById('person-avatar-file-name');
    const clearBtn = document.getElementById('person-avatar-clear-file-btn');
    const statusEl = document.getElementById('person-avatar-upload-status');
    if (fileInput) fileInput.value = '';
    if (fileNameEl) fileNameEl.textContent = '';
    if (clearBtn) clearBtn.classList.add('hidden');
    if (statusEl) {
      statusEl.classList.add('hidden');
      statusEl.textContent = '';
    }
    if (refreshPreview) updateAvatarPreview();
  }

  function handleAvatarFileSelected(event) {
    const file = event.target.files?.[0];
    setFormError('person-form-error', '');
    if (!file) {
      clearPendingAvatarFile(true);
      return;
    }

    if (!ALLOWED_AVATAR_MIME_TYPES.has(file.type)) {
      clearPendingAvatarFile(true);
      setFormError('person-form-error', 'Unsupported image format. Please choose a JPEG, PNG, or WebP image.');
      return;
    }

    if (file.size > MAX_AVATAR_BYTES) {
      clearPendingAvatarFile(true);
      setFormError('person-form-error', 'Selected profile image exceeds the 5 MB size limit.');
      return;
    }

    if (state.pendingAvatarObjectUrl) {
      URL.revokeObjectURL(state.pendingAvatarObjectUrl);
    }
    state.pendingAvatarFile = file;
    state.pendingAvatarObjectUrl = URL.createObjectURL(file);

    const fileNameEl = document.getElementById('person-avatar-file-name');
    const clearBtn = document.getElementById('person-avatar-clear-file-btn');
    if (fileNameEl) fileNameEl.textContent = `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)`;
    if (clearBtn) clearBtn.classList.remove('hidden');
    updateAvatarPreview();
  }

  async function handleRemoveStoredAvatar() {
    const personId = document.getElementById('person-form-id')?.value.trim();
    if (!personId) return;

    const removeBtn = document.getElementById('person-avatar-remove-btn');
    const statusEl = document.getElementById('person-avatar-upload-status');
    setFormError('person-form-error', '');

    if (removeBtn) {
      removeBtn.disabled = true;
      removeBtn.textContent = 'Removing...';
    }
    if (statusEl) {
      statusEl.classList.remove('hidden');
      statusEl.textContent = 'Removing stored profile image...';
    }

    try {
      const updated = await apiRequest(`/${encodeURIComponent(personId)}/avatar`, {
        method: 'DELETE',
        requiresAuth: true,
      });
      state.editingPerson = updated;
      document.getElementById('person-avatar-url').value = '';
      clearPendingAvatarFile(false);
      updateAvatarPreview();
      if (removeBtn) removeBtn.classList.add('hidden');
      notify('Removed stored profile image');
      await loadDirectory();
    } catch (err) {
      setFormError('person-form-error', err.message);
    } finally {
      if (removeBtn) {
        removeBtn.disabled = false;
        removeBtn.textContent = 'Remove Stored Photo';
      }
      if (statusEl) {
        statusEl.classList.add('hidden');
        statusEl.textContent = '';
      }
    }
  }

  function renderSecondaryRoles() {
    const container = document.getElementById('person-secondary-roles-list');
    if (!container) return;

    if (!state.formSecondaryRoles.length) {
      container.innerHTML = '<span class="text-[11px] font-mono text-[#9ca3af] italic">No secondary roles added.</span>';
      return;
    }

    container.innerHTML = state.formSecondaryRoles.map((role, idx) => `
      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white dark:bg-[#17181f] border border-[#e5e7eb] dark:border-[#262933] text-[11px] font-mono text-[#090a0f] dark:text-white">
        <span>${escapeHtml(role.role_title)} <span class="text-[#6b7280]">(${escapeHtml(role.role_type)})</span></span>
        <button type="button" data-promote-role="${idx}" class="text-blue-600 dark:text-blue-400 hover:underline text-[10px]" title="Make primary role">Primary</button>
        <button type="button" data-remove-sec-role="${idx}" class="text-[#6b7280] hover:text-red-500 font-bold" aria-label="Remove secondary role">×</button>
      </span>
    `).join('');

    container.querySelectorAll('[data-remove-sec-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-remove-sec-role'));
        state.formSecondaryRoles.splice(idx, 1);
        renderSecondaryRoles();
      });
    });

    container.querySelectorAll('[data-promote-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-promote-role'));
        const chosen = state.formSecondaryRoles[idx];
        if (!chosen) return;

        const currentPrimaryType = document.getElementById('person-role-type').value;
        const currentPrimaryTitle = document.getElementById('person-designation').value.trim();

        state.formSecondaryRoles.splice(idx, 1);
        if (currentPrimaryTitle) {
          state.formSecondaryRoles.push({
            id: state.editingPerson?.roles?.find((r) => r.role_type === currentPrimaryType && r.role_title === currentPrimaryTitle)?.id || null,
            role_type: currentPrimaryType,
            role_title: currentPrimaryTitle,
          });
        }

        document.getElementById('person-role-type').value = chosen.role_type;
        document.getElementById('person-designation').value = chosen.role_title;
        renderSecondaryRoles();
      });
    });
  }

  function addSecondaryRoleFromInput() {
    const typeEl = document.getElementById('person-sec-role-type');
    const titleEl = document.getElementById('person-sec-role-title');
    if (!typeEl || !titleEl) return;

    const roleType = typeEl.value;
    const roleTitle = titleEl.value.replace(/\s+/g, ' ').trim();
    if (!roleTitle) return;

    const primaryType = document.getElementById('person-role-type').value;
    const primaryTitle = document.getElementById('person-designation').value.trim();

    if (roleType === primaryType && roleTitle.toLowerCase() === primaryTitle.toLowerCase()) {
      setFormError('person-form-error', 'Secondary role matches the current primary role and designation.');
      return;
    }

    const dup = state.formSecondaryRoles.some(
      (r) => r.role_type === roleType && r.role_title.toLowerCase() === roleTitle.toLowerCase()
    );
    if (!dup) {
      state.formSecondaryRoles.push({ id: null, role_type: roleType, role_title: roleTitle });
      renderSecondaryRoles();
    }
    setFormError('person-form-error', '');
    titleEl.value = '';
    titleEl.focus();
  }

  function renderPodAssignmentChips() {
    const container = document.getElementById('person-pod-chips');
    if (!container) return;

    if (!state.formPodAssignments.length) {
      container.innerHTML = '<span class="text-[11px] font-mono text-[#9ca3af] italic">No relational pod assignments linked.</span>';
      return;
    }

    container.innerHTML = state.formPodAssignments.map((pa, idx) => `
      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white dark:bg-[#17181f] border border-[#e5e7eb] dark:border-[#262933] text-[11px] font-mono text-[#090a0f] dark:text-white">
        <span>${escapeHtml(pa.pod_label || pa.pod_slug || pa.pod_id)} · <span class="text-[#6b7280]">${escapeHtml(pa.assignment_role)}</span></span>
        <button type="button" data-remove-pod-assignment="${idx}" class="text-[#6b7280] hover:text-red-500 font-bold" aria-label="Remove pod assignment">×</button>
      </span>
    `).join('');

    container.querySelectorAll('[data-remove-pod-assignment]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-remove-pod-assignment'));
        state.formPodAssignments.splice(idx, 1);
        renderPodAssignmentChips();
      });
    });
  }

  function addPodAssignmentFromSelect() {
    const podSelect = document.getElementById('person-pod-select');
    const roleSelect = document.getElementById('person-pod-role-select');
    if (!podSelect || !roleSelect) return;

    const selectedOpt = podSelect.options[podSelect.selectedIndex];
    const selectedVal = podSelect.value;
    if (!selectedVal || !selectedOpt) return;

    const podSlug = selectedOpt.getAttribute('data-pod-slug') || selectedVal;
    const podLabel = selectedOpt.getAttribute('data-pod-label') || selectedOpt.textContent.trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(selectedVal);
    const assignmentRole = roleSelect.value;

    const exists = state.formPodAssignments.some(
      (pa) => (pa.pod_slug || pa.pod_id) === (podSlug || selectedVal) && pa.assignment_role === assignmentRole
    );
    if (!exists) {
      state.formPodAssignments.push({
        pod_id: isUuid ? selectedVal : null,
        pod_slug: podSlug,
        pod_label: podLabel,
        assignment_role: assignmentRole,
      });
      renderPodAssignmentChips();

      const labelInput = document.getElementById('person-pod-label');
      if (labelInput && !labelInput.value.trim()) {
        labelInput.value = podLabel;
      }
    }
    podSelect.value = '';
  }

  function renderInterestChips() {
    const container = document.getElementById('person-interests-chips');
    if (!container) return;
    container.innerHTML = state.formInterests.map((tag, idx) => `
      <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#f3f4f6] dark:bg-[#17181f] border border-[#e5e7eb] dark:border-[#262933] text-[11px] font-mono text-[#090a0f] dark:text-white">
        <span>${escapeHtml(tag)}</span>
        <button type="button" data-remove-interest="${idx}" class="text-[#6b7280] hover:text-red-500 font-bold" aria-label="Remove ${escapeHtml(tag)}">×</button>
      </span>
    `).join('');

    container.querySelectorAll('[data-remove-interest]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const index = Number(btn.getAttribute('data-remove-interest'));
        state.formInterests.splice(index, 1);
        renderInterestChips();
      });
    });
  }

  function addInterestChipFromInput() {
    const input = document.getElementById('person-interest-input');
    if (!input) return;
    const cleaned = input.value.replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    const exists = state.formInterests.some((t) => t.toLowerCase() === cleaned.toLowerCase());
    if (!exists) {
      state.formInterests.push(cleaned);
      renderInterestChips();
    }
    input.value = '';
    input.focus();
  }

  function appendLinkRow(label = '', url = '') {
    const container = document.getElementById('person-links-container');
    if (!container) return;
    const row = document.createElement('div');
    row.className = 'grid grid-cols-1 sm:grid-cols-12 gap-2 items-center';
    row.innerHTML = `
      <input type="text" data-link-label placeholder="Label (e.g. LinkedIn)" value="${escapeHtml(label)}"
        class="sm:col-span-4 px-2.5 py-1.5 rounded-md bg-[#fafafb] dark:bg-[#08090c] border border-[#e5e7eb] dark:border-[#1e2027] text-xs font-mono text-[#090a0f] dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500" />
      <input type="url" data-link-url placeholder="https://..." value="${escapeHtml(url)}"
        class="sm:col-span-7 px-2.5 py-1.5 rounded-md bg-[#fafafb] dark:bg-[#08090c] border border-[#e5e7eb] dark:border-[#1e2027] text-xs font-mono text-[#090a0f] dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500" />
      <button type="button" data-remove-link class="sm:col-span-1 px-2 py-1.5 rounded-md border border-[#e5e7eb] dark:border-[#1e2027] text-xs font-mono text-[#6b7280] hover:text-red-500 transition" aria-label="Remove link">×</button>
    `;
    row.querySelector('[data-remove-link]')?.addEventListener('click', () => row.remove());
    container.appendChild(row);
  }

  function setFormError(elId, message) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (!message) {
      el.classList.add('hidden');
      el.textContent = '';
      return;
    }
    el.classList.remove('hidden');
    el.textContent = message;
  }

  function populateFormFromPerson(person) {
    state.editingPerson = person;
    document.getElementById('person-form-id').value = person.id;
    document.getElementById('person-name').value = person.name || '';
    document.getElementById('person-slug').value = person.slug || '';

    const primaryRole = person.roles?.find((r) => r.is_primary) || person.roles?.[0];
    document.getElementById('person-role-type').value = primaryRole?.role_type || person.primary_role_type || 'researcher';
    document.getElementById('person-designation').value = primaryRole?.role_title || person.designation || '';

    state.formSecondaryRoles = (person.roles || [])
      .filter((r) => !primaryRole || r.id !== primaryRole.id)
      .map((r) => ({ id: r.id, role_type: r.role_type, role_title: r.role_title }));
    renderSecondaryRoles();

    document.getElementById('person-category').value = person.category || '';
    document.getElementById('person-affiliation').value = person.affiliation || '';
    document.getElementById('person-pod-label').value = person.assigned_pod_label || '';

    state.formPodAssignments = (person.pod_assignments || []).map((pa) => ({
      pod_id: pa.pod_id,
      pod_slug: pa.pod_slug || pa.pod_id,
      pod_label: pa.pod_number && pa.pod_name ? `Pod ${pa.pod_number}: ${pa.pod_name}` : (pa.pod_slug || pa.pod_id),
      assignment_role: pa.assignment_role,
    }));
    renderPodAssignmentChips();

    document.getElementById('person-avatar-url').value = person.avatar_url || '';
    const removeAvatarBtn = document.getElementById('person-avatar-remove-btn');
    if (removeAvatarBtn) {
      if (person.avatar_url) removeAvatarBtn.classList.remove('hidden');
      else removeAvatarBtn.classList.add('hidden');
    }
    updateAvatarPreview();

    document.getElementById('person-github-url').value = person.github_url || '';
    document.getElementById('person-bio').value = person.bio || '';

    state.formInterests = Array.isArray(person.interests) ? [...person.interests] : [];
    renderInterestChips();

    const linksContainer = document.getElementById('person-links-container');
    linksContainer.innerHTML = '';
    const entries = person.links && typeof person.links === 'object' ? Object.entries(person.links) : [];
    if (entries.length) {
      entries.forEach(([k, v]) => appendLinkRow(k, v));
    } else {
      appendLinkRow();
    }
  }

  async function openPersonFormModal(personId = null) {
    if (!isAdminSession()) {
      openLoginModal('Please sign in with an admin or faculty account to manage profiles.');
      return;
    }

    const form = document.getElementById('person-form');
    const titleEl = document.getElementById('person-form-title');
    const submitBtn = document.getElementById('person-form-submit');
    const linksContainer = document.getElementById('person-links-container');
    const removeAvatarBtn = document.getElementById('person-avatar-remove-btn');
    if (!form || !titleEl || !submitBtn || !linksContainer) return;

    form.reset();
    clearPendingAvatarFile(false);
    setFormError('person-form-error', '');
    linksContainer.innerHTML = '';
    state.formInterests = [];
    state.formSecondaryRoles = [];
    state.formPodAssignments = [];
    state.editingPerson = null;
    document.getElementById('person-form-id').value = '';
    if (removeAvatarBtn) removeAvatarBtn.classList.add('hidden');

    if (!personId) {
      titleEl.textContent = 'Add Researcher / Faculty Profile';
      submitBtn.textContent = 'Create Profile';
      document.getElementById('person-role-type').value = 'researcher';
      renderSecondaryRoles();
      renderPodAssignmentChips();
      renderInterestChips();
      updateAvatarPreview();
      appendLinkRow();
      openModal('person-form-modal');
      return;
    }

    titleEl.textContent = 'Edit Researcher / Faculty Profile';
    submitBtn.textContent = 'Save Changes';
    openModal('person-form-modal');

    try {
      const person = await apiRequest(`/${encodeURIComponent(personId)}`);
      populateFormFromPerson(person);
    } catch (err) {
      setFormError('person-form-error', err.message);
    }
  }

  function collectLinksFromForm() {
    const links = {};
    const rows = document.querySelectorAll('#person-links-container > div');
    for (const row of rows) {
      const label = row.querySelector('[data-link-label]')?.value.trim() || '';
      const url = row.querySelector('[data-link-url]')?.value.trim() || '';
      if (!label && !url) continue;
      if (!label || !url) {
        throw new Error('Each contact link must include both a label and a URL.');
      }
      if (!safeHttpUrl(url)) {
        throw new Error(`Link "${label}" must start with http:// or https://`);
      }
      links[label] = url;
    }
    return links;
  }

  function buildPodAssignmentsPayload() {
    return state.formPodAssignments.map((pa) => {
      if (pa.pod_id) {
        return { pod_id: pa.pod_id, assignment_role: pa.assignment_role };
      }
      return { pod_slug: pa.pod_slug, assignment_role: pa.assignment_role };
    });
  }

  async function syncRolesOnEdit(personId, primaryRoleType, primaryRoleTitle) {
    const existingRoles = state.editingPerson?.roles || [];
    const desiredIds = new Set(
      state.formSecondaryRoles.map((r) => r.id).filter(Boolean)
    );
    const existingPrimary = existingRoles.find((r) => r.is_primary) || existingRoles[0];

    // If the existing primary role was swapped out or removed, only keep it if still desired
    const matchedPrimary = existingRoles.find(
      (r) => r.role_type === primaryRoleType && r.role_title === primaryRoleTitle
    );

    if (matchedPrimary) {
      desiredIds.add(matchedPrimary.id);
      if (!matchedPrimary.is_primary) {
        await apiRequest(`/${encodeURIComponent(personId)}/roles/${encodeURIComponent(matchedPrimary.id)}`, {
          method: 'PUT',
          body: { role_type: primaryRoleType, role_title: primaryRoleTitle, is_primary: true },
          requiresAuth: true,
        });
      }
    } else if (existingPrimary && !desiredIds.has(existingPrimary.id)) {
      desiredIds.add(existingPrimary.id);
      await apiRequest(`/${encodeURIComponent(personId)}/roles/${encodeURIComponent(existingPrimary.id)}`, {
        method: 'PUT',
        body: { role_type: primaryRoleType, role_title: primaryRoleTitle, is_primary: true },
        requiresAuth: true,
      });
    } else {
      await apiRequest(`/${encodeURIComponent(personId)}/roles`, {
        method: 'POST',
        body: { role_type: primaryRoleType, role_title: primaryRoleTitle, is_primary: true },
        requiresAuth: true,
      });
    }

    // Delete secondary roles removed in the form
    for (const oldRole of existingRoles) {
      if (!desiredIds.has(oldRole.id)) {
        await apiRequest(`/${encodeURIComponent(personId)}/roles/${encodeURIComponent(oldRole.id)}`, {
          method: 'DELETE',
          requiresAuth: true,
        });
      }
    }

    // Add any newly created secondary roles
    for (const sec of state.formSecondaryRoles) {
      const alreadyExists = existingRoles.some(
        (r) => r.role_type === sec.role_type && r.role_title.toLowerCase() === sec.role_title.toLowerCase()
      );
      if (!alreadyExists) {
        await apiRequest(`/${encodeURIComponent(personId)}/roles`, {
          method: 'POST',
          body: { role_type: sec.role_type, role_title: sec.role_title, is_primary: false },
          requiresAuth: true,
        });
      }
    }
  }

  async function handlePersonFormSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;

    setFormError('person-form-error', '');
    const submitBtn = document.getElementById('person-form-submit');
    const avatarStatusEl = document.getElementById('person-avatar-upload-status');
    const originalLabel = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Saving...';

    try {
      const personId = document.getElementById('person-form-id').value.trim();
      const name = document.getElementById('person-name').value.trim();
      const slug = document.getElementById('person-slug').value.trim();
      const roleType = document.getElementById('person-role-type').value;
      const roleTitle = document.getElementById('person-designation').value.trim();
      const category = document.getElementById('person-category').value.trim();
      const affiliation = document.getElementById('person-affiliation').value.trim();
      const podLabel = document.getElementById('person-pod-label').value.trim();
      const avatarUrl = document.getElementById('person-avatar-url').value.trim();
      const githubUrl = document.getElementById('person-github-url').value.trim();
      const bio = document.getElementById('person-bio').value.trim();

      const pendingInterest = document.getElementById('person-interest-input')?.value.trim();
      if (pendingInterest) addInterestChipFromInput();

      const pendingSecRoleTitle = document.getElementById('person-sec-role-title')?.value.trim();
      if (pendingSecRoleTitle) addSecondaryRoleFromInput();

      const links = collectLinksFromForm();
      const podAssignments = buildPodAssignmentsPayload();

      let savedPerson = null;
      const wasCreate = !personId;

      if (wasCreate) {
        const rolesPayload = [
          { role_type: roleType, role_title: roleTitle, is_primary: true },
          ...state.formSecondaryRoles.map((r) => ({
            role_type: r.role_type,
            role_title: r.role_title,
            is_primary: false,
          })),
        ];

        const createPayload = {
          name,
          category: category || null,
          affiliation: affiliation || null,
          assigned_pod_label: podLabel || null,
          interests: state.formInterests,
          bio: bio || null,
          github_url: githubUrl || null,
          avatar_url: avatarUrl || null,
          links,
          roles: rolesPayload,
          pod_assignments: podAssignments,
        };
        if (slug) createPayload.slug = slug;

        savedPerson = await apiRequest('/', { method: 'POST', body: createPayload, requiresAuth: true });
      } else {
        const updatePayload = {
          name,
          category: category || null,
          affiliation: affiliation || null,
          assigned_pod_label: podLabel || null,
          interests: state.formInterests,
          bio: bio || null,
          github_url: githubUrl || null,
          avatar_url: avatarUrl || null,
          links,
          pod_assignments: podAssignments,
        };
        if (slug) updatePayload.slug = slug;

        await apiRequest(`/${encodeURIComponent(personId)}`, {
          method: 'PUT',
          body: updatePayload,
          requiresAuth: true,
        });

        await syncRolesOnEdit(personId, roleType, roleTitle);
        savedPerson = await apiRequest(`/${encodeURIComponent(personId)}`);
      }

      if (state.pendingAvatarFile && savedPerson?.id) {
        if (avatarStatusEl) {
          avatarStatusEl.classList.remove('hidden');
          avatarStatusEl.textContent = 'Uploading profile image...';
        }
        try {
          const formData = new FormData();
          formData.append('file', state.pendingAvatarFile);
          savedPerson = await apiRequest(`/${encodeURIComponent(savedPerson.id)}/avatar`, {
            method: 'POST',
            body: formData,
            requiresAuth: true,
          });
        } catch (uploadErr) {
          // Keep the modal in edit mode on the created record so retrying image upload does not duplicate the profile.
          document.getElementById('person-form-title').textContent = 'Edit Researcher / Faculty Profile';
          submitBtn.textContent = 'Save Changes';
          populateFormFromPerson(savedPerson);
          await Promise.all([loadMetadata(), loadDirectory()]);
          throw new Error(`Profile saved, but image upload failed: ${uploadErr.message}`);
        } finally {
          if (avatarStatusEl) {
            avatarStatusEl.classList.add('hidden');
            avatarStatusEl.textContent = '';
          }
        }
      }

      notify(wasCreate ? `Added profile for ${name}` : `Updated profile for ${name}`);
      closeModal('person-form-modal');
      await Promise.all([loadMetadata(), loadDirectory()]);
    } catch (err) {
      setFormError('person-form-error', err.message);
    } finally {
      submitBtn.disabled = false;
      if (submitBtn.textContent === 'Saving...') {
        submitBtn.textContent = originalLabel;
      }
    }
  }

  function openDeleteModal(personId) {
    if (!isAdminSession()) {
      openLoginModal('Please sign in with an admin or faculty account to delete profiles.');
      return;
    }
    const person = state.people.find((p) => p.id === personId);
    if (!person) return;
    state.deletingPerson = person;
    document.getElementById('delete-person-name').textContent = person.name;
    setFormError('delete-person-error', '');
    openModal('delete-person-modal');
  }

  async function confirmDeletePerson() {
    if (!state.deletingPerson) return;
    const confirmBtn = document.getElementById('delete-person-confirm');
    confirmBtn.disabled = true;
    confirmBtn.textContent = 'Deleting...';
    setFormError('delete-person-error', '');

    try {
      await apiRequest(`/${encodeURIComponent(state.deletingPerson.id)}`, {
        method: 'DELETE',
        requiresAuth: true,
      });
      const deletedName = state.deletingPerson.name;
      state.deletingPerson = null;
      closeModal('delete-person-modal');
      notify(`Deleted profile for ${deletedName}`);
      await Promise.all([loadMetadata(), loadDirectory()]);
    } catch (err) {
      setFormError('delete-person-error', err.message);
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = 'Delete Profile';
    }
  }

  function setLoginStatus(type, message) {
    const el = document.getElementById('login-status');
    if (!el) return;
    if (!message) {
      el.className = 'hidden mb-4 rounded-md px-3.5 py-2.5 text-xs';
      el.textContent = '';
      return;
    }
    const cls = type === 'error'
      ? 'border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-300'
      : 'border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300';
    el.className = `mb-4 rounded-md px-3.5 py-2.5 text-xs ${cls}`;
    el.textContent = message;
  }

  function openLoginModal(infoMessage = '') {
    const cfg = getSupabaseConfig();
    const urlInput = document.getElementById('login-supabase-url');
    const keyInput = document.getElementById('login-supabase-anon-key');
    if (urlInput) urlInput.value = cfg.url;
    if (keyInput) keyInput.value = cfg.anonKey;
    setLoginStatus(infoMessage ? 'info' : '', infoMessage);
    openModal('admin-login-modal');
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    const supabaseUrl = document.getElementById('login-supabase-url').value.trim().replace(/\/+$/, '');
    const supabaseAnonKey = document.getElementById('login-supabase-anon-key').value.trim();
    const submitBtn = document.getElementById('login-submit-btn');

    if (supabaseUrl) localStorage.setItem(SUPABASE_URL_STORAGE_KEY, supabaseUrl);
    if (supabaseAnonKey) localStorage.setItem(SUPABASE_ANON_STORAGE_KEY, supabaseAnonKey);

    setLoginStatus('', '');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Signing in...';

    try {
      const session = await signInWithSupabase(email, password, supabaseUrl, supabaseAnonKey);
      document.getElementById('admin-login-form').reset();
      closeModal('admin-login-modal');
      updateAdminControls();
      renderAllSections();
      notify(`Signed in as ${session.email} (${session.role})`);
    } catch (err) {
      setLoginStatus('error', err.message);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Sign In via Supabase';
    }
  }

  function bindEvents() {
    document.getElementById('people-search-input')?.addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      clearTimeout(searchDebounceTimer);
      searchDebounceTimer = setTimeout(loadDirectory, 250);
    });

    document.getElementById('people-role-filter')?.addEventListener('change', (e) => {
      state.filters.role_type = e.target.value;
      loadDirectory();
    });

    document.getElementById('researcher-pod-filter')?.addEventListener('change', (e) => {
      state.filters.pod_id = e.target.value;
      loadDirectory();
    });

    document.getElementById('people-interest-filter')?.addEventListener('change', (e) => {
      state.filters.interest = e.target.value;
      loadDirectory();
    });

    document.getElementById('people-clear-filters-btn')?.addEventListener('click', resetAllFilters);

    document.getElementById('admin-open-login-btn')?.addEventListener('click', () => openLoginModal());
    document.getElementById('admin-open-add-btn')?.addEventListener('click', () => openPersonFormModal(null));
    document.getElementById('admin-logout-btn')?.addEventListener('click', () => {
      clearSession();
      updateAdminControls();
      renderAllSections();
      notify('Signed out');
    });

    document.getElementById('person-detail-close')?.addEventListener('click', () => closeModal('person-detail-modal'));
    document.getElementById('admin-login-close')?.addEventListener('click', () => closeModal('admin-login-modal'));
    document.getElementById('person-form-close')?.addEventListener('click', () => closeModal('person-form-modal'));
    document.getElementById('person-form-cancel')?.addEventListener('click', () => closeModal('person-form-modal'));
    document.getElementById('delete-person-close')?.addEventListener('click', () => closeModal('delete-person-modal'));
    document.getElementById('delete-person-cancel')?.addEventListener('click', () => closeModal('delete-person-modal'));

    ['person-detail-modal', 'admin-login-modal', 'person-form-modal', 'delete-person-modal'].forEach((modalId) => {
      document.getElementById(modalId)?.addEventListener('click', (e) => {
        if (e.target.id === modalId) closeModal(modalId);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        ['delete-person-modal', 'person-form-modal', 'admin-login-modal', 'person-detail-modal'].forEach(closeModal);
      }
    });

    document.getElementById('admin-login-form')?.addEventListener('submit', handleLoginSubmit);
    document.getElementById('person-form')?.addEventListener('submit', handlePersonFormSubmit);
    document.getElementById('delete-person-confirm')?.addEventListener('click', confirmDeletePerson);

    document.getElementById('person-interest-add-btn')?.addEventListener('click', addInterestChipFromInput);
    document.getElementById('person-interest-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addInterestChipFromInput();
      }
    });

    document.getElementById('person-sec-role-add-btn')?.addEventListener('click', addSecondaryRoleFromInput);
    document.getElementById('person-sec-role-title')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addSecondaryRoleFromInput();
      }
    });

    document.getElementById('person-pod-add-btn')?.addEventListener('click', addPodAssignmentFromSelect);
    document.getElementById('person-link-add-btn')?.addEventListener('click', () => appendLinkRow());

    document.getElementById('person-avatar-file')?.addEventListener('change', handleAvatarFileSelected);
    document.getElementById('person-avatar-clear-file-btn')?.addEventListener('click', () => clearPendingAvatarFile(true));
    document.getElementById('person-avatar-remove-btn')?.addEventListener('click', handleRemoveStoredAvatar);
    document.getElementById('person-avatar-url')?.addEventListener('input', updateAvatarPreview);
    document.getElementById('person-name')?.addEventListener('input', updateAvatarPreview);
  }

  document.addEventListener('DOMContentLoaded', () => {
    renderCouncilsSection();
    updateAdminControls();
    bindEvents();
    loadMetadata();
    loadDirectory();
  });
})();
