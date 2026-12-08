/**
 * ============================================================================
 * AIAC Research Centre - Application Management Controller
 * Member 2 Module: Application Queue, Details & Review Workflow UI (Demo Mode)
 * ============================================================================
 *
 * ARCHITECTURAL BOUNDARIES:
 * 1. API communication (`ApplicationsApiAdapter`) is kept strictly separate from
 *    DOM rendering (`renderApplicationsPage`, modal builders).
 * 2. In Demo Mode (`AIAC_ADMIN_CONFIG.USE_MOCK !== false` or missing backend),
 *    all records are read-only fictional fixtures from `AIAC_MOCK_DATA.getDetailedApplications()`.
 * 3. Application status (`Submitted`, `Under Review`, `Shortlisted`, `Approved`,
 *    `Rejected`) is kept strictly separate from account provisioning status
 *    (`Not provisioned`, `Active`, `Suspended`, `Inactive`).
 * 4. Shortlisting NEVER creates accounts; Admin approval NEVER implies automatic
 *    account provisioning or Supabase Auth user creation.
 * 5. No backend mutation is implemented here. Review / approval confirmation
 *    dialogs stay disabled with explicit pending-backend notices.
 * 6. The UI Role Preview selector (`admin`, `faculty`, `pod_lead`) previews
 *    permission matrix visibility only; it is NEVER authorization and never
 *    writes roles or permissions to `localStorage`/`sessionStorage`.
 * ============================================================================
 */

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // 1. Future Backend Operations Mapping (Phase 7A Contract Alignment)
  // ---------------------------------------------------------------------------
  var PLANNED_OPERATIONS = {
    LIST_APPLICATIONS: {
      method: 'GET',
      path: '/api/v1/admin/applications',
      roles: ['admin', 'faculty', 'pod_lead'],
      status: 'Planned in docs/phase7a/api-contracts.md (Not implemented yet)'
    },
    GET_APPLICATION_DETAIL: {
      method: 'GET',
      path: '/api/v1/admin/applications/{application_id}',
      roles: ['admin', 'faculty', 'pod_lead'],
      status: 'PENDING COORDINATION (detail route / payload confirmation with Member 1)'
    },
    REVIEW_APPLICATION: {
      method: 'POST',
      path: '/api/v1/admin/applications/{application_id}/review',
      roles: ['admin', 'faculty', 'pod_lead'],
      status: 'Planned in docs/phase7a/api-contracts.md (Not implemented yet)'
    },
    UPDATE_APPLICATION_STATUS: {
      method: 'PATCH',
      path: '/api/v1/admin/applications/{application_id}/status',
      roles: ['admin'],
      status: 'Planned in docs/phase7a/api-contracts.md (Admin final decision only)'
    },
    PROVISION_OR_INVITE_ACCOUNT: {
      method: 'POST',
      path: '/api/v1/admin/applications/{application_id}/provision (unconfirmed)',
      roles: ['admin'],
      status: 'PENDING COORDINATION (separate post-approval account provisioning & invite setup with Member 1)'
    }
  };

  /**
   * Data adapter boundary isolating future FastAPI calls from UI rendering.
   * Currently serves only in-memory fictional demo data and fails closed on live/mutation calls.
   */
  var ApplicationsApiAdapter = {
    fetchApplications: function () {
      return new Promise(function (resolve, reject) {
        if (typeof window.AIAC_MOCK_DATA === 'undefined' || typeof window.AIAC_MOCK_DATA.getDetailedApplications !== 'function') {
          reject(new Error('AIAC_MOCK_DATA.getDetailedApplications() is unavailable.'));
          return;
        }
        resolve({
          mode: 'demo',
          items: window.AIAC_MOCK_DATA.getDetailedApplications()
        });
      });
    },

    submitReviewOrDecision: function () {
      return Promise.resolve({
        ok: false,
        code: 'BACKEND_INTEGRATION_PENDING',
        message: 'Backend integration is pending. No application status change or account provisioning was executed.'
      });
    }
  };

  // ---------------------------------------------------------------------------
  // 2. Constants & In-Memory State (Zero localStorage Authoritative State)
  // ---------------------------------------------------------------------------
  var APPLICATION_STATUS_BADGES = {
    'Submitted': 'badge-role-lead',
    'Under Review': 'admin-badge-pending',
    'Shortlisted': 'badge-role-faculty',
    'Approved': 'admin-badge-active',
    'Rejected': 'admin-badge-suspended'
  };

  var ACCOUNT_STATUS_BADGES = {
    'Not provisioned': 'admin-badge-inactive',
    'Active': 'admin-badge-active',
    'Suspended': 'admin-badge-suspended',
    'Inactive': 'admin-badge-pending'
  };

  // UI preview perspective scopes aligned with docs/rbac-permission-matrix.md.
  var PREVIEW_SCOPES = {
    admin: {
      label: 'Admin (Global Scope)',
      scopedPodId: null,
      canReview: true,
      canShortlist: true,
      canFinalDecide: true
    },
    faculty: {
      label: 'Faculty (Pod 01 Demo Scope — Recommendations Only)',
      scopedPodId: 'pod-01',
      canReview: true,
      canShortlist: true,
      canFinalDecide: false
    },
    pod_lead: {
      label: 'Pod Lead (Pod 01 Demo Scope — Technical Review Only)',
      scopedPodId: 'pod-01',
      canReview: true,
      canShortlist: true,
      canFinalDecide: false
    }
  };

  var ACTION_DEFINITIONS = {
    under_review: {
      title: 'Move Application to Under Review',
      endpoint: PLANNED_OPERATIONS.REVIEW_APPLICATION.method + ' ' + PLANNED_OPERATIONS.REVIEW_APPLICATION.path,
      roles: 'admin, faculty (assigned pod), pod_lead (assigned pod)',
      requiresAdmin: false,
      isRejection: false,
      governanceNote: 'Records review progress and evaluation notes within authorized pod scope. Does not approve or provision an account.'
    },
    shortlist: {
      title: 'Shortlist Application for Final Review',
      endpoint: PLANNED_OPERATIONS.REVIEW_APPLICATION.method + ' ' + PLANNED_OPERATIONS.REVIEW_APPLICATION.path + ' (status confirmation pending)',
      roles: 'admin, faculty (assigned pod), pod_lead (assigned pod)',
      requiresAdmin: false,
      isRejection: false,
      governanceNote: 'Shortlisting marks technical readiness for final Admin review. Shortlisting does NOT grant final admission and does NOT create any user account.'
    },
    recommend: {
      title: 'Record Review Recommendation',
      endpoint: PLANNED_OPERATIONS.REVIEW_APPLICATION.method + ' ' + PLANNED_OPERATIONS.REVIEW_APPLICATION.path,
      roles: 'admin, faculty (assigned pod), pod_lead (assigned pod)',
      requiresAdmin: false,
      isRejection: false,
      governanceNote: 'Submits a recommendation (recommend_approve / recommend_reject / needs_followup). Faculty and Pod Leads cannot grant final approval.'
    },
    approve: {
      title: 'Final Institutional Approval (Admin Only)',
      endpoint: PLANNED_OPERATIONS.UPDATE_APPLICATION_STATUS.method + ' ' + PLANNED_OPERATIONS.UPDATE_APPLICATION_STATUS.path,
      roles: 'admin only',
      requiresAdmin: true,
      isRejection: false,
      governanceNote: 'Only an active Admin can grant final institutional approval. Approving an application does NOT automatically provision an account or assign elevated roles; provisioning & invitation setup occur separately (' + PLANNED_OPERATIONS.PROVISION_OR_INVITE_ACCOUNT.status + ').'
    },
    reject: {
      title: 'Reject Application (Admin Only)',
      endpoint: PLANNED_OPERATIONS.UPDATE_APPLICATION_STATUS.method + ' ' + PLANNED_OPERATIONS.UPDATE_APPLICATION_STATUS.path,
      roles: 'admin only',
      requiresAdmin: true,
      isRejection: true,
      governanceNote: 'Only an active Admin can issue a final rejection decision (rejection_reason minimum 5 characters). Existing rejected records remain archived and are never hard-deleted.'
    }
  };

  var state = {
    applications: [],
    filtered: [],
    loading: false,
    errorMessage: '',
    searchQuery: '',
    categoryFilter: 'all',
    statusFilter: 'all',
    sortBy: 'date-desc',
    currentPage: 1,
    pageSize: 6,
    simulatedRole: 'admin',
    modalOpener: null
  };

  document.addEventListener('DOMContentLoaded', function () {
    initEventListeners();
    loadApplications();
  });

  // ---------------------------------------------------------------------------
  // 3. Data Loading & State Transitions
  // ---------------------------------------------------------------------------
  function loadApplications() {
    state.loading = true;
    state.errorMessage = '';
    renderViewStates();

    ApplicationsApiAdapter.fetchApplications()
      .then(function (result) {
        state.applications = Array.isArray(result.items) ? result.items : [];
        state.loading = false;
        state.errorMessage = '';
        applyFiltersAndRender();
      })
      .catch(function (err) {
        state.applications = [];
        state.filtered = [];
        state.loading = false;
        state.errorMessage = (err && err.message) || 'Unable to load demonstration application data.';
        renderStats([]);
        renderViewStates();
      });
  }

  function initEventListeners() {
    var searchInput = document.getElementById('app-search-input');
    var categoryFilter = document.getElementById('category-filter');
    var statusFilter = document.getElementById('status-filter');
    var sortSelect = document.getElementById('sort-select');
    var roleSelect = document.getElementById('role-perspective-select');

    if (searchInput) {
      searchInput.addEventListener('input', function (e) {
        state.searchQuery = e.target.value.trim().toLowerCase();
        state.currentPage = 1;
        applyFiltersAndRender();
      });
    }

    if (categoryFilter) {
      categoryFilter.addEventListener('change', function (e) {
        state.categoryFilter = e.target.value;
        state.currentPage = 1;
        applyFiltersAndRender();
      });
    }

    if (statusFilter) {
      statusFilter.addEventListener('change', function (e) {
        state.statusFilter = e.target.value;
        state.currentPage = 1;
        applyFiltersAndRender();
      });
    }

    if (sortSelect) {
      sortSelect.addEventListener('change', function (e) {
        state.sortBy = e.target.value;
        applyFiltersAndRender();
      });
    }

    if (roleSelect) {
      roleSelect.addEventListener('change', function (e) {
        if (PREVIEW_SCOPES[e.target.value]) {
          state.simulatedRole = e.target.value;
          state.currentPage = 1;
          applyFiltersAndRender();
        }
      });
    }

    function resetFilters() {
      state.searchQuery = '';
      state.categoryFilter = 'all';
      state.statusFilter = 'all';
      state.sortBy = 'date-desc';
      state.currentPage = 1;

      if (searchInput) searchInput.value = '';
      if (categoryFilter) categoryFilter.value = 'all';
      if (statusFilter) statusFilter.value = 'all';
      if (sortSelect) sortSelect.value = 'date-desc';

      applyFiltersAndRender();
    }

    var clearBtn = document.getElementById('clear-filters-btn');
    var emptyResetBtn = document.getElementById('empty-reset-btn');
    var retryBtn = document.getElementById('retry-load-btn');
    if (clearBtn) clearBtn.addEventListener('click', resetFilters);
    if (emptyResetBtn) emptyResetBtn.addEventListener('click', resetFilters);
    if (retryBtn) retryBtn.addEventListener('click', loadApplications);

    ['applications-table-body', 'applications-card-list'].forEach(function (id) {
      var container = document.getElementById(id);
      if (!container) return;
      container.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-action]');
        if (!btn || !container.contains(btn)) return;
        handleApplicationAction(btn.getAttribute('data-action'), btn.getAttribute('data-app-id'), btn);
      });
    });

    var viewModalActions = document.getElementById('view-app-action-buttons');
    if (viewModalActions) {
      viewModalActions.addEventListener('click', function (e) {
        var btn = e.target.closest('[data-action]');
        if (!btn || btn.disabled) return;
        handleApplicationAction(btn.getAttribute('data-action'), btn.getAttribute('data-app-id'), btn);
      });
    }

    var actionForm = document.getElementById('application-action-form');
    if (actionForm) {
      actionForm.addEventListener('submit', function (e) {
        e.preventDefault();
        ApplicationsApiAdapter.submitReviewOrDecision().then(function (res) {
          if (typeof window.showAdminToast === 'function') {
            window.showAdminToast(res.message, 'info');
          }
        });
      });
    }

    document.querySelectorAll('.close-modal-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var modalId = btn.getAttribute('data-modal');
        if (modalId) closeModal(modalId);
      });
    });

    document.querySelectorAll('.admin-modal-backdrop').forEach(function (backdrop) {
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) {
          closeModal(backdrop.id);
        }
      });
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var openModalEl = document.querySelector('.admin-modal-backdrop.open');
        if (openModalEl) closeModal(openModalEl.id);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Filtering, Sorting & Rendering
  // ---------------------------------------------------------------------------
  function getScopedPool() {
    var scope = PREVIEW_SCOPES[state.simulatedRole] || PREVIEW_SCOPES.admin;
    if (!scope.scopedPodId) {
      return state.applications.slice();
    }
    return state.applications.filter(function (app) {
      return app.target_pod_id === scope.scopedPodId;
    });
  }

  function applyFiltersAndRender() {
    var scopedApps = getScopedPool();
    renderStats(scopedApps);

    var filtered = scopedApps.filter(function (app) {
      if (state.categoryFilter !== 'all' && app.application_category !== state.categoryFilter) {
        return false;
      }
      if (state.statusFilter !== 'all' && app.application_status !== state.statusFilter) {
        return false;
      }
      if (state.searchQuery) {
        var haystack = [
          app.full_name,
          app.college_email,
          app.application_ref,
          app.usn,
          app.target_pod_name
        ].join(' ').toLowerCase();
        if (haystack.indexOf(state.searchQuery) === -1) {
          return false;
        }
      }
      return true;
    });

    filtered.sort(function (a, b) {
      if (state.sortBy === 'date-asc') {
        return new Date(a.submitted_at).getTime() - new Date(b.submitted_at).getTime();
      }
      if (state.sortBy === 'name-asc') {
        return String(a.full_name).localeCompare(String(b.full_name));
      }
      if (state.sortBy === 'name-desc') {
        return String(b.full_name).localeCompare(String(a.full_name));
      }
      if (state.sortBy === 'ref-asc') {
        return String(a.application_ref).localeCompare(String(b.application_ref));
      }
      return new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime();
    });

    state.filtered = filtered;
    var totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
    if (state.currentPage > totalPages) state.currentPage = totalPages;

    renderViewStates();
    if (!state.loading && !state.errorMessage) {
      renderPageItems();
      renderPagination();
    }
  }

  function renderStats(pool) {
    var counts = {
      'Submitted': 0,
      'Under Review': 0,
      'Shortlisted': 0,
      'Approved': 0,
      'Rejected': 0
    };
    pool.forEach(function (app) {
      if (Object.prototype.hasOwnProperty.call(counts, app.application_status)) {
        counts[app.application_status]++;
      }
    });

    setText('stat-total-apps', String(pool.length));
    setText('stat-submitted-apps', String(counts['Submitted']));
    setText('stat-under-review-apps', String(counts['Under Review']));
    setText('stat-shortlisted-apps', String(counts['Shortlisted']));
    setText('stat-approved-apps', String(counts['Approved']));
    setText('stat-rejected-apps', String(counts['Rejected']));
  }

  function renderViewStates() {
    var loadingEl = document.getElementById('applications-loading-state');
    var errorEl = document.getElementById('applications-error-state');
    var errorMsgEl = document.getElementById('applications-error-message');
    var dataRegion = document.getElementById('applications-data-region');
    var emptyEl = document.getElementById('applications-empty-state');
    var tbody = document.getElementById('applications-table-body');
    var cardList = document.getElementById('applications-card-list');

    if (loadingEl) loadingEl.classList.toggle('hidden', !state.loading);
    if (errorEl) errorEl.classList.toggle('hidden', state.loading || !state.errorMessage);
    if (errorMsgEl && state.errorMessage) errorMsgEl.textContent = state.errorMessage;
    if (dataRegion) dataRegion.classList.toggle('hidden', state.loading || Boolean(state.errorMessage));

    var isEmpty = !state.loading && !state.errorMessage && state.filtered.length === 0;
    if (emptyEl) emptyEl.classList.toggle('hidden', !isEmpty);
    if (isEmpty) {
      if (tbody) tbody.innerHTML = '';
      if (cardList) cardList.innerHTML = '';
    }
  }

  function renderPageItems() {
    var tbody = document.getElementById('applications-table-body');
    var cardList = document.getElementById('applications-card-list');
    if (!tbody || !cardList) return;

    if (state.filtered.length === 0) {
      tbody.innerHTML = '';
      cardList.innerHTML = '';
      return;
    }

    var startIdx = (state.currentPage - 1) * state.pageSize;
    var pageItems = state.filtered.slice(startIdx, startIdx + state.pageSize);
    var scope = PREVIEW_SCOPES[state.simulatedRole] || PREVIEW_SCOPES.admin;

    tbody.innerHTML = pageItems.map(function (app) {
      var appBadgeClass = APPLICATION_STATUS_BADGES[app.application_status] || 'admin-badge-inactive';
      var acctBadgeClass = ACCOUNT_STATUS_BADGES[app.account_status] || 'admin-badge-inactive';
      var canFinal = scope.canFinalDecide;

      return (
        '<tr>' +
          '<td class="font-mono text-xs text-[#091124] dark:text-white whitespace-nowrap">' + escapeHtml(app.application_ref) + '</td>' +
          '<td>' +
            '<div class="font-semibold text-[#091124] dark:text-white">' + escapeHtml(app.full_name) + '</div>' +
            '<div class="text-[11px] font-mono text-[#64748b] dark:text-[#94a3b8]">' + escapeHtml(app.college_email) + '</div>' +
            '<div class="text-[10px] font-mono text-[#64748b]">USN: ' + escapeHtml(app.usn) + '</div>' +
          '</td>' +
          '<td>' +
            '<div class="text-xs font-medium text-[#091124] dark:text-white">' + escapeHtml(app.application_category) + '</div>' +
            '<div class="text-[11px] text-[#64748b] dark:text-[#94a3b8]">' + escapeHtml(app.target_pod_name) + '</div>' +
          '</td>' +
          '<td><span class="admin-badge ' + escapeHtml(appBadgeClass) + '">' + escapeHtml(app.application_status) + '</span></td>' +
          '<td>' +
            '<span class="admin-badge ' + escapeHtml(acctBadgeClass) + '">' + escapeHtml(app.account_status) + '</span>' +
            (app.assigned_role ? '<span class="block text-[10px] font-mono text-[#64748b] mt-1">Role: ' + escapeHtml(app.assigned_role) + '</span>' : '') +
          '</td>' +
          '<td class="hidden xl:table-cell font-mono text-xs text-[#64748b] dark:text-[#94a3b8] whitespace-nowrap">' + escapeHtml(formatDate(app.submitted_at)) + '</td>' +
          '<td class="text-right whitespace-nowrap">' +
            '<div class="inline-flex items-center justify-end gap-1.5">' +
              '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="view" data-app-id="' + escapeHtml(app.id) + '">View</button>' +
              '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="shortlist" data-app-id="' + escapeHtml(app.id) + '">Shortlist</button>' +
              (canFinal
                ? '<button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-action="approve" data-app-id="' + escapeHtml(app.id) + '">Decide</button>'
                : '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="recommend" data-app-id="' + escapeHtml(app.id) + '">Recommend</button>') +
            '</div>' +
          '</td>' +
        '</tr>'
      );
    }).join('');

    cardList.innerHTML = pageItems.map(function (app) {
      var appBadgeClass = APPLICATION_STATUS_BADGES[app.application_status] || 'admin-badge-inactive';
      var acctBadgeClass = ACCOUNT_STATUS_BADGES[app.account_status] || 'admin-badge-inactive';

      return (
        '<li class="p-4 space-y-3">' +
          '<div class="flex items-start justify-between gap-3">' +
            '<div class="min-w-0">' +
              '<div class="text-[11px] font-mono text-blue-600 dark:text-blue-400">' + escapeHtml(app.application_ref) + '</div>' +
              '<div class="font-semibold text-sm text-[#091124] dark:text-white">' + escapeHtml(app.full_name) + '</div>' +
              '<div class="text-[11px] font-mono text-[#64748b] truncate">' + escapeHtml(app.college_email) + '</div>' +
            '</div>' +
            '<span class="admin-badge ' + escapeHtml(appBadgeClass) + '">' + escapeHtml(app.application_status) + '</span>' +
          '</div>' +
          '<div class="grid grid-cols-2 gap-2 text-[11px]">' +
            '<div><span class="text-[#64748b] block font-mono uppercase text-[10px]">Category</span><span>' + escapeHtml(app.application_category) + '</span></div>' +
            '<div><span class="text-[#64748b] block font-mono uppercase text-[10px]">Target Pod</span><span>' + escapeHtml(app.target_pod_name) + '</span></div>' +
            '<div><span class="text-[#64748b] block font-mono uppercase text-[10px]">Account Status</span><span class="admin-badge ' + escapeHtml(acctBadgeClass) + ' mt-0.5">' + escapeHtml(app.account_status) + '</span></div>' +
            '<div><span class="text-[#64748b] block font-mono uppercase text-[10px]">Submitted</span><span class="font-mono">' + escapeHtml(formatDate(app.submitted_at)) + '</span></div>' +
          '</div>' +
          '<div class="flex flex-wrap items-center gap-2 pt-1">' +
            '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="view" data-app-id="' + escapeHtml(app.id) + '">View Details</button>' +
            '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="shortlist" data-app-id="' + escapeHtml(app.id) + '">Shortlist</button>' +
            (scope.canFinalDecide
              ? '<button type="button" class="admin-btn admin-btn-primary admin-btn-sm" data-action="approve" data-app-id="' + escapeHtml(app.id) + '">Final Decision</button>'
              : '<button type="button" class="admin-btn admin-btn-secondary admin-btn-sm" data-action="recommend" data-app-id="' + escapeHtml(app.id) + '">Recommend</button>') +
          '</div>' +
        '</li>'
      );
    }).join('');
  }

  function renderPagination() {
    var info = document.getElementById('pagination-info');
    var controls = document.getElementById('pagination-controls');
    if (!info || !controls) return;

    if (state.errorMessage) {
      info.textContent = 'Error loading demonstration records';
      controls.innerHTML = '';
      return;
    }

    var total = state.filtered.length;
    if (total === 0) {
      info.textContent = 'Showing 0 applications';
      controls.innerHTML = '';
      return;
    }

    var totalPages = Math.max(1, Math.ceil(total / state.pageSize));
    var startNum = (state.currentPage - 1) * state.pageSize + 1;
    var endNum = Math.min(total, state.currentPage * state.pageSize);
    info.textContent = 'Showing ' + startNum + '–' + endNum + ' of ' + total + ' fictional applications (Page ' + state.currentPage + ' of ' + totalPages + ')';

    controls.innerHTML = '';

    var prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'admin-btn admin-btn-secondary admin-btn-sm';
    prevBtn.textContent = 'Prev';
    prevBtn.disabled = state.currentPage <= 1;
    prevBtn.addEventListener('click', function () {
      if (state.currentPage > 1) {
        state.currentPage--;
        renderPageItems();
        renderPagination();
      }
    });
    controls.appendChild(prevBtn);

    for (var p = 1; p <= totalPages; p++) {
      (function (pageNum) {
        var pageBtn = document.createElement('button');
        pageBtn.type = 'button';
        pageBtn.className = pageNum === state.currentPage ? 'admin-btn admin-btn-primary admin-btn-sm' : 'admin-btn admin-btn-secondary admin-btn-sm';
        pageBtn.textContent = String(pageNum);
        pageBtn.setAttribute('aria-current', pageNum === state.currentPage ? 'page' : 'false');
        pageBtn.addEventListener('click', function () {
          state.currentPage = pageNum;
          renderPageItems();
          renderPagination();
        });
        controls.appendChild(pageBtn);
      })(p);
    }

    var nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'admin-btn admin-btn-secondary admin-btn-sm';
    nextBtn.textContent = 'Next';
    nextBtn.disabled = state.currentPage >= totalPages;
    nextBtn.addEventListener('click', function () {
      if (state.currentPage < totalPages) {
        state.currentPage++;
        renderPageItems();
        renderPagination();
      }
    });
    controls.appendChild(nextBtn);
  }

  // ---------------------------------------------------------------------------
  // 5. Application Details & Confirmation Dialogs
  // ---------------------------------------------------------------------------
  function findApplicationById(id) {
    return state.applications.find(function (app) { return app.id === id; }) || null;
  }

  function handleApplicationAction(action, appId, openerEl) {
    var app = findApplicationById(appId);
    if (!app) return;

    if (action === 'view') {
      openViewModal(app, openerEl);
      return;
    }

    if (Object.prototype.hasOwnProperty.call(ACTION_DEFINITIONS, action)) {
      openActionConfirmationModal(action, app, openerEl);
    }
  }

  function openViewModal(app, openerEl) {
    state.modalOpener = openerEl || document.activeElement;

    setText('view-app-ref', app.application_ref + ' · ' + app.intake_cycle);
    setText('view-app-name', app.full_name);
    setText('view-app-email', app.college_email);
    setText('view-app-usn', app.usn);
    setText('view-app-phone', app.phone);
    setText('view-app-college', app.college);
    setText('view-app-program', app.program + ' (' + app.study_year + ')');
    setText('view-app-category', app.application_category);
    setText('view-app-pod', app.target_pod_name + ' · ' + app.intake_cycle);
    setText('view-app-hours', app.weekly_hours);
    setText('view-app-eval-ack', app.evaluation_acknowledged ? 'Yes (Confirmed on intake)' : 'No');
    setText('view-app-submitted', formatDateTime(app.submitted_at));
    setText('view-app-interest', app.research_interest);
    setText('view-app-experience', app.experience);
    setText('view-app-motivation', app.motivation);
    setText('view-app-assigned-role', app.assigned_role || 'None (Not provisioned)');

    var statusBadgeEl = document.getElementById('view-app-status-badge');
    if (statusBadgeEl) {
      statusBadgeEl.innerHTML = '<span class="admin-badge ' + escapeHtml(APPLICATION_STATUS_BADGES[app.application_status] || 'admin-badge-inactive') + '">' + escapeHtml(app.application_status) + '</span>';
    }

    var accountBadgeEl = document.getElementById('view-app-account-badge');
    if (accountBadgeEl) {
      accountBadgeEl.innerHTML = '<span class="admin-badge ' + escapeHtml(ACCOUNT_STATUS_BADGES[app.account_status] || 'admin-badge-inactive') + '">' + escapeHtml(app.account_status) + '</span>' +
        (app.account_id ? '<span class="block text-[10px] font-mono text-[#64748b] mt-1">Account: ' + escapeHtml(app.account_id) + '</span>' : '');
    }

    var githubWrap = document.getElementById('view-app-github');
    if (githubWrap) {
      githubWrap.textContent = '';
      if (isSafeHttpsUrl(app.github_url)) {
        var link = document.createElement('a');
        link.href = app.github_url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'font-mono text-blue-600 dark:text-blue-400 hover:underline break-all';
        link.textContent = app.github_url;
        githubWrap.appendChild(link);
      } else {
        githubWrap.textContent = 'Invalid or unavailable URL';
      }
    }

    setText(
      'view-app-reviewer',
      app.reviewed_by ? app.reviewed_by + (app.review_recommendation ? ' [' + app.review_recommendation + ']' : '') : 'Pending review'
    );
    setText(
      'view-app-decision',
      app.decided_by ? app.decided_by + ' (' + formatDate(app.decided_at) + ')' : 'Pending Admin final decision'
    );
    setText('view-app-review-notes', app.review_notes || 'No review notes recorded yet.');

    var rejectionWrap = document.getElementById('view-app-rejection-wrap');
    if (rejectionWrap) {
      rejectionWrap.classList.toggle('hidden', !app.rejection_reason);
      setText('view-app-rejection-reason', app.rejection_reason || '');
    }

    renderViewModalActions(app);
    openModal('view-application-modal');
  }

  function renderViewModalActions(app) {
    var container = document.getElementById('view-app-action-buttons');
    var scopeLabel = document.getElementById('view-app-scope-label');
    if (!container) return;

    var scope = PREVIEW_SCOPES[state.simulatedRole] || PREVIEW_SCOPES.admin;
    if (scopeLabel) scopeLabel.textContent = scope.label;

    var actions = [
      { key: 'under_review', label: 'Move to Under Review', cls: 'admin-btn-secondary', adminOnly: false },
      { key: 'shortlist', label: 'Shortlist', cls: 'admin-btn-secondary', adminOnly: false },
      { key: 'recommend', label: 'Recommend', cls: 'admin-btn-secondary', adminOnly: false },
      { key: 'approve', label: 'Final Approve (Admin)', cls: 'admin-btn-primary', adminOnly: true },
      { key: 'reject', label: 'Reject (Admin)', cls: 'admin-btn-danger', adminOnly: true }
    ];

    container.innerHTML = '';
    actions.forEach(function (act) {
      var btn = document.createElement('button');
      btn.type = 'button';
      var lockedForRole = act.adminOnly && !scope.canFinalDecide;
      btn.className = 'admin-btn ' + act.cls + ' admin-btn-sm' + (lockedForRole ? ' opacity-50 cursor-not-allowed' : '');
      btn.setAttribute('data-action', act.key);
      btn.setAttribute('data-app-id', app.id);
      if (lockedForRole) {
        btn.disabled = true;
        btn.title = 'Admin final decision only (locked in Faculty / Pod Lead preview)';
        btn.textContent = act.label + ' [Admin Only]';
      } else {
        btn.textContent = act.label;
      }
      container.appendChild(btn);
    });
  }

  function openActionConfirmationModal(actionKey, app, openerEl) {
    var def = ACTION_DEFINITIONS[actionKey];
    if (!def) return;

    var scope = PREVIEW_SCOPES[state.simulatedRole] || PREVIEW_SCOPES.admin;
    if (def.requiresAdmin && !scope.canFinalDecide) {
      if (typeof window.showAdminToast === 'function') {
        window.showAdminToast('Only an Admin can perform final approval or rejection decisions.', 'warning');
      }
      return;
    }

    var viewModal = document.getElementById('view-application-modal');
    if (viewModal && viewModal.classList.contains('open')) {
      viewModal.classList.remove('open');
    } else {
      state.modalOpener = openerEl || document.activeElement;
    }

    setText('action-modal-title', def.title);
    setText('action-modal-subtitle', app.application_ref + ' · ' + app.full_name);
    setText('action-modal-app-status', app.application_status);
    setText('action-modal-account-status', app.account_status);
    setText('action-modal-endpoint', def.endpoint);
    setText('action-modal-roles', def.roles);
    setText('action-governance-note', def.governanceNote);

    var notesInput = document.getElementById('action-review-notes');
    if (notesInput) notesInput.value = app.review_notes || '';

    var rejGroup = document.getElementById('action-rejection-group');
    var rejInput = document.getElementById('action-rejection-reason');
    if (rejGroup) rejGroup.classList.toggle('hidden', !def.isRejection);
    if (rejInput) rejInput.value = app.rejection_reason || '';

    openModal('application-action-modal');
  }

  // ---------------------------------------------------------------------------
  // 6. Modal Focus & Utilities
  // ---------------------------------------------------------------------------
  function openModal(modalId) {
    var modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';

    var focusTarget = modal.querySelector('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled])');
    if (focusTarget) {
      requestAnimationFrame(function () {
        focusTarget.focus();
      });
    }
  }

  function closeModal(modalId) {
    var modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.remove('open');
    if (!document.querySelector('.admin-modal-backdrop.open')) {
      document.body.style.overflow = '';
    }
    if (state.modalOpener && typeof state.modalOpener.focus === 'function') {
      state.modalOpener.focus();
      state.modalOpener = null;
    }
  }

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function isSafeHttpsUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return /^https:\/\/[^\s]+$/i.test(url.trim());
  }

  function formatDate(iso) {
    if (!iso) return '--';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(d);
  }

  function formatDateTime(iso) {
    if (!iso) return '--';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
  }

  // Test-only inspection helpers (no auth bypass or fake persistence)
  window.AIAC_APPLICATIONS_UI = {
    getPlannedOperations: function () {
      return JSON.parse(JSON.stringify(PLANNED_OPERATIONS));
    },
    setLoadingPreview: function (isLoading) {
      state.loading = Boolean(isLoading);
      renderViewStates();
    },
    setErrorPreview: function (message) {
      state.loading = false;
      state.errorMessage = String(message || 'Simulated demonstration error state.');
      renderViewStates();
    },
    reloadDemoData: loadApplications
  };
})();
