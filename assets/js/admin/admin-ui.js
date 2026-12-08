/**
 * ============================================================================
 * AIAC Admin Portal - Shared UI helpers (Phase 7B.6)
 * ============================================================================
 * Escaping, badges, dates, toasts, modals, confirmation dialogs, pagination
 * and loading/empty/error states shared by the live Admin pages.
 * All dynamic text is escaped; no API value is ever inserted as raw HTML.
 * ============================================================================
 */

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export const APP_STATUS = {
  submitted: { label: 'Submitted', badge: 'admin-badge-info' },
  under_review: { label: 'Under Review', badge: 'admin-badge-pending' },
  shortlisted: { label: 'Shortlisted', badge: 'admin-badge-indigo' },
  approved: { label: 'Approved', badge: 'admin-badge-active' },
  rejected: { label: 'Rejected', badge: 'admin-badge-suspended' }
};

export const ACCOUNT_STATUS = {
  active: { label: 'Active', badge: 'admin-badge-active' },
  pending: { label: 'Pending', badge: 'admin-badge-pending' },
  suspended: { label: 'Suspended', badge: 'admin-badge-suspended' },
  inactive: { label: 'Inactive', badge: 'admin-badge-inactive' }
};

export const PROVISIONING_STATUS = {
  not_requested: { label: 'Not provisioned', badge: 'admin-badge-inactive' },
  requested: { label: 'Requested', badge: 'admin-badge-pending' },
  auth_identity_created: { label: 'In progress', badge: 'admin-badge-pending' },
  account_created: { label: 'Account created', badge: 'admin-badge-info' },
  completed: { label: 'Provisioned', badge: 'admin-badge-active' },
  failed: { label: 'Failed', badge: 'admin-badge-suspended' },
  needs_reconciliation: { label: 'Needs reconciliation', badge: 'admin-badge-suspended' },
  cancelled: { label: 'Cancelled', badge: 'admin-badge-inactive' }
};

export const ROLE_BADGE = {
  admin: 'badge-role-admin',
  faculty: 'badge-role-faculty',
  pod_lead: 'badge-role-lead',
  scholar: 'badge-role-scholar',
  student: 'badge-role-student'
};

export const RECOMMENDATION_LABELS = {
  recommend_approve: 'Recommend approve',
  recommend_reject: 'Recommend reject',
  needs_followup: 'Needs follow-up'
};

export const CATEGORY_LABELS = {
  student_applicant: 'Student Applicant',
  research_applicant: 'Research Applicant'
};

export function badge(map, key, fallback) {
  const entry = map[key] || { label: fallback || key || 'Unknown', badge: 'admin-badge-inactive' };
  return '<span class="admin-badge ' + entry.badge + '">' + escapeHtml(entry.label) + '</span>';
}

export function formatDate(value, withTime) {
  if (!value) return '—';
  const d = new Date(value);
  if (isNaN(d.getTime())) return '—';
  const opts = { year: 'numeric', month: 'short', day: 'numeric' };
  if (withTime) { opts.hour = 'numeric'; opts.minute = '2-digit'; }
  return new Intl.DateTimeFormat(undefined, opts).format(d);
}

export function safeHttpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' ? url.href : null;
  } catch (_err) {
    return null;
  }
}

export function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value == null || value === '' ? '—' : String(value);
}

export function show(el, visible) {
  if (typeof el === 'string') el = document.getElementById(el);
  if (el) el.classList.toggle('hidden', !visible);
}

/* ---------------------------------------------------------------- Toasts */
export function toast(message, kind) {
  let container = document.getElementById('admin-toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'admin-toast-container';
    container.className = 'fixed bottom-6 right-6 z-[300] flex flex-col gap-2 pointer-events-none';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }
  const el = document.createElement('div');
  el.className = 'admin-card flex items-center gap-3 py-3 px-4 shadow-xl border border-[var(--admin-border-strong)] bg-[var(--admin-bg-surface)] text-[var(--admin-text-main)] text-xs pointer-events-auto' +
    (kind === 'error' ? ' admin-toast-error' : '');
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.dataset.kind = kind || 'success';
  const icon = document.createElement('span');
  icon.className = 'font-bold text-sm ' + (kind === 'error' ? 'text-red-500' : 'text-emerald-500');
  icon.textContent = kind === 'error' ? '!' : '✓';
  const text = document.createElement('span');
  text.className = 'font-medium';
  text.textContent = message;
  el.append(icon, text);
  container.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3500);
}

/* ---------------------------------------------------------------- Modals */
let lastFocus = null;
export function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  lastFocus = document.activeElement;
  modal.classList.add('open');
  document.body.style.overflow = 'hidden';
  const focusable = modal.querySelector('textarea, input, select, button:not([disabled])');
  if (focusable) setTimeout(() => focusable.focus(), 30);
}

export function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.classList.remove('open');
  if (!document.querySelector('.admin-modal-backdrop.open')) document.body.style.overflow = '';
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
}

export function initModalDismissal() {
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.close-modal-btn');
    if (btn && btn.dataset.modal) closeModal(btn.dataset.modal);
    if (e.target.classList && e.target.classList.contains('admin-modal-backdrop') && !e.target.dataset.busy) {
      closeModal(e.target.id);
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = [...document.querySelectorAll('.admin-modal-backdrop.open')].pop();
    if (open && !open.dataset.busy) closeModal(open.id);
  });
}

/* ---------------------------------------------------- Confirmation dialog */
/**
 * Generic confirmation dialog built on the existing admin modal styles.
 * opts: { title, message, confirmLabel, danger, fields: [{ id, label, type:
 *   'textarea'|'select', required, minLength, maxLength, options, placeholder,
 *   help }], onConfirm(values) => Promise }  onConfirm may throw to show an
 * inline error; the dialog stays open and can be retried.
 */
export function confirmDialog(opts) {
  let modal = document.getElementById('aiac-confirm-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'aiac-confirm-modal';
    modal.className = 'admin-modal-backdrop';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'aiac-confirm-title');
    document.body.appendChild(modal);
  }
  const fields = opts.fields || [];
  modal.innerHTML =
    '<div class="admin-modal max-w-lg"><form id="aiac-confirm-form" novalidate>' +
      '<div class="admin-modal-header"><h3 id="aiac-confirm-title" class="admin-modal-title">' + escapeHtml(opts.title) + '</h3>' +
        '<button type="button" class="close-modal-btn admin-btn-icon" data-modal="aiac-confirm-modal" aria-label="Close dialog">✕</button></div>' +
      '<div class="admin-modal-body space-y-4">' +
        '<p class="text-xs leading-relaxed text-[var(--admin-text-body)]" id="aiac-confirm-message"></p>' +
        fields.map((f) => {
          const req = f.required ? ' <span class="text-red-500">*</span>' : '';
          let control;
          if (f.type === 'select') {
            control = '<select id="' + f.id + '" class="admin-select">' + (f.options || []).map((o) =>
              '<option value="' + escapeHtml(o.value) + '"' + (o.selected ? ' selected' : '') + '>' + escapeHtml(o.label) + '</option>').join('') + '</select>';
          } else {
            control = '<textarea id="' + f.id + '" rows="3" class="admin-input" maxlength="' + (f.maxLength || 2000) + '" placeholder="' + escapeHtml(f.placeholder || '') + '"></textarea>';
          }
          return '<div><label for="' + f.id + '" class="admin-label">' + escapeHtml(f.label) + req + '</label>' + control +
            (f.help ? '<span class="block text-[10px] text-[var(--admin-text-muted)] mt-1">' + escapeHtml(f.help) + '</span>' : '') + '</div>';
        }).join('') +
        '<div id="aiac-confirm-error" class="admin-inline-error hidden" role="alert"></div>' +
      '</div>' +
      '<div class="admin-modal-footer">' +
        '<button type="button" class="close-modal-btn admin-btn admin-btn-secondary" data-modal="aiac-confirm-modal">Cancel</button>' +
        '<button type="submit" id="aiac-confirm-submit" class="admin-btn ' + (opts.danger ? 'admin-btn-danger' : 'admin-btn-primary') + '"></button>' +
      '</div></form></div>';
  modal.querySelector('#aiac-confirm-message').textContent = opts.message || '';
  const submit = modal.querySelector('#aiac-confirm-submit');
  submit.textContent = opts.confirmLabel || 'Confirm';
  const errorBox = modal.querySelector('#aiac-confirm-error');

  modal.querySelector('#aiac-confirm-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (modal.dataset.busy) return;
    const values = {};
    for (const f of fields) {
      const el = modal.querySelector('#' + f.id);
      const value = el.value.trim();
      if (f.required && value.length < (f.minLength || 1)) {
        errorBox.textContent = f.label + ' is required' + (f.minLength > 1 ? ' (at least ' + f.minLength + ' characters).' : '.');
        show(errorBox, true);
        el.focus();
        return;
      }
      values[f.id] = value;
    }
    show(errorBox, false);
    modal.dataset.busy = '1';
    submit.disabled = true;
    submit.textContent = 'Working…';
    try {
      await opts.onConfirm(values);
      delete modal.dataset.busy;
      closeModal('aiac-confirm-modal');
    } catch (err) {
      delete modal.dataset.busy;
      submit.disabled = false;
      submit.textContent = opts.confirmLabel || 'Confirm';
      errorBox.textContent = (err && err.message) || 'The request failed.';
      show(errorBox, true);
    }
  });
  openModal('aiac-confirm-modal');
}

/* ------------------------------------------------------------ Pagination */
export function renderPagination(infoEl, controlsEl, page, pageSize, total, onPage) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  if (infoEl) infoEl.textContent = total ? 'Showing ' + from + '–' + to + ' of ' + total : 'No records';
  if (!controlsEl) return;
  controlsEl.innerHTML = '';
  if (pages <= 1) return;
  const make = (label, target, disabled, current) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'admin-pagination-btn' + (current ? ' active' : '');
    b.textContent = label;
    b.disabled = disabled;
    if (current) b.setAttribute('aria-current', 'page');
    b.addEventListener('click', () => onPage(target));
    controlsEl.appendChild(b);
  };
  make('‹', page - 1, page <= 1, false);
  const start = Math.max(1, Math.min(page - 2, pages - 4));
  for (let p = start; p <= Math.min(pages, start + 4); p++) make(String(p), p, false, p === page);
  make('›', page + 1, page >= pages, false);
}

/** Debounce helper for search inputs. */
export function debounce(fn, ms) {
  let t = null;
  return function () {
    const args = arguments;
    clearTimeout(t);
    t = setTimeout(() => fn.apply(null, args), ms);
  };
}

/** Backend search parameters only accept [A-Za-z0-9 @._+-]{1,100}. */
export const SEARCH_ALLOWED = /^[A-Za-z0-9 @._+\-]{1,100}$/;
