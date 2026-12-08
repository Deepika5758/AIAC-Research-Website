/**
 * ============================================================================
 * AIAC Research Centre - Admin Portal Layout & Navigation Controller
 * Phase 2 Member 2 Module: Sidebar, Topbar, Dropdowns & Responsive Controls
 * ============================================================================
 * 
 * PURPOSE:
 * Manages all interactive layout components for the Admin Portal:
 * - Desktop sidebar collapse/expand with localStorage persistence
 * - Mobile sidebar drawer open/close with backdrop dismissal
 * - Active page navigation indicator
 * - Admin user profile dropdown menu (with outside click & ESC handling)
 * - Integration with AIAC Dark/Light theme manager (theme.js)
 * ============================================================================
 */

(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', function () {
    initDesktopSidebar();
    initMobileSidebar();
    initActiveNavLinks();
    initProfileDropdown();
    initLogoutAction();
  });

  /**
   * 1. Desktop Sidebar Collapse and Expand
   * Saves user preference in localStorage to remember collapsed state across page visits.
   */
  function initDesktopSidebar() {
    var sidebar = document.getElementById('admin-sidebar');
    var toggleBtn = document.getElementById('sidebar-toggle-btn');
    var storageKey = 'aiac_admin_sidebar_collapsed';

    if (!sidebar || !toggleBtn) return;

    // Check saved collapse state on load (desktop only)
    if (window.innerWidth > 768) {
      var isCollapsed = localStorage.getItem(storageKey) === 'true';
      if (isCollapsed) {
        sidebar.classList.add('collapsed');
        toggleBtn.setAttribute('aria-expanded', 'false');
      } else {
        toggleBtn.setAttribute('aria-expanded', 'true');
      }
    }

    // Toggle on button click
    toggleBtn.addEventListener('click', function (e) {
      e.preventDefault();
      var nowCollapsed = sidebar.classList.toggle('collapsed');
      toggleBtn.setAttribute('aria-expanded', nowCollapsed ? 'false' : 'true');
      localStorage.setItem(storageKey, nowCollapsed ? 'true' : 'false');
    });
  }

  /**
   * 2. Mobile Sidebar Open, Close & Backdrop Dismissal
   */
  function initMobileSidebar() {
    var sidebar = document.getElementById('admin-sidebar');
    var mobileToggleBtn = document.getElementById('mobile-sidebar-toggle-btn');
    var backdrop = document.getElementById('admin-sidebar-backdrop');
    var mobileCloseBtn = document.getElementById('mobile-sidebar-close-btn');

    if (!sidebar) return;

    var drawerControls = sidebar.querySelectorAll('a, button');

    function setDrawerTabStops(isOpen) {
      drawerControls.forEach(function (control) {
        control.setAttribute('tabindex', isOpen ? '0' : '-1');
      });
    }

    if (window.innerWidth <= 768) {
      setDrawerTabStops(false);
      sidebar.setAttribute('aria-hidden', 'true');
    }

    window.addEventListener('resize', function () {
      if (window.innerWidth <= 768) {
        if (!sidebar.classList.contains('mobile-open')) {
          setDrawerTabStops(false);
          sidebar.setAttribute('aria-hidden', 'true');
        }
      } else {
        sidebar.classList.remove('mobile-open');
        sidebar.removeAttribute('aria-hidden');
        setDrawerTabStops(true);
        if (backdrop) backdrop.classList.remove('open');
        document.body.style.overflow = '';
        if (mobileToggleBtn) mobileToggleBtn.setAttribute('aria-expanded', 'true');
      }
    });

    function openMobileSidebar() {
      sidebar.classList.add('mobile-open');
      sidebar.setAttribute('aria-hidden', 'false');
      setDrawerTabStops(true);
      if (mobileToggleBtn) mobileToggleBtn.setAttribute('aria-expanded', 'true');
      if (backdrop) {
        backdrop.classList.add('open');
      }
      document.body.style.overflow = 'hidden';
      if (mobileCloseBtn) {
        requestAnimationFrame(function () {
          mobileCloseBtn.focus();
        });
      }
    }

    function closeMobileSidebar(returnFocus) {
      sidebar.classList.remove('mobile-open');
      if (window.innerWidth <= 768) {
        sidebar.setAttribute('aria-hidden', 'true');
        setDrawerTabStops(false);
      }
      if (mobileToggleBtn) mobileToggleBtn.setAttribute('aria-expanded', 'false');
      if (backdrop) {
        backdrop.classList.remove('open');
      }
      document.body.style.overflow = '';
      if (returnFocus && mobileToggleBtn) mobileToggleBtn.focus();
    }

    if (mobileToggleBtn) {
      mobileToggleBtn.addEventListener('click', function (e) {
        e.preventDefault();
        openMobileSidebar();
      });
    }

    if (backdrop) {
      backdrop.addEventListener('click', function () {
        closeMobileSidebar(true);
      });
    }

    if (mobileCloseBtn) {
      mobileCloseBtn.addEventListener('click', function (e) {
        e.preventDefault();
        closeMobileSidebar(true);
      });
    }

    // Close on Escape key
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && sidebar.classList.contains('mobile-open')) {
        closeMobileSidebar(true);
      }
    });

    // Close on mobile link navigation
    var navLinks = sidebar.querySelectorAll('.admin-nav-item');
    navLinks.forEach(function (link) {
      link.addEventListener('click', function () {
        if (window.innerWidth <= 768) {
          closeMobileSidebar();
        }
      });
    });
  }

  /**
   * 3. Active Navigation Highlighting
   * Highlights the current route based on window.location.pathname.
   */
  function initActiveNavLinks() {
    var rawPath = window.location.pathname || '';
    var currentPath = rawPath.split('/').pop() || 'index.html';
    if (currentPath === 'admin') {
      currentPath = 'index.html';
    }

    var adminRoutes = ['index.html', 'users.html', 'applications.html'];
    var isKnownAdminRoute = adminRoutes.indexOf(currentPath) !== -1;
    var navLinks = document.querySelectorAll('.admin-nav-item');
    var matchedOne = false;

    navLinks.forEach(function (link) {
      var href = link.getAttribute('href') || '';
      var isHashOnly = href.charAt(0) === '#';
      var linkPath = href.split('#')[0].split('?')[0];

      var isMatch =
        !isHashOnly &&
        !matchedOne &&
        isKnownAdminRoute &&
        linkPath === currentPath;

      if (isMatch) {
        matchedOne = true;
        link.classList.add('active');
        link.setAttribute('aria-current', 'page');
      } else {
        link.classList.remove('active');
        link.removeAttribute('aria-current');
      }
    });
  }

  /**
   * 4. Admin Profile Dropdown Menu
   */
  function initProfileDropdown() {
    var profileBtn = document.getElementById('admin-profile-btn');
    var dropdownMenu = document.getElementById('admin-profile-dropdown');

    if (!profileBtn || !dropdownMenu) return;
    var dropdownLinks = dropdownMenu.querySelectorAll('a');
    dropdownLinks.forEach(function (link) {
      link.setAttribute('tabindex', '-1');
    });

    function toggleDropdown(forceState) {
      var isOpen = forceState !== undefined ? forceState : !dropdownMenu.classList.contains('open');
      if (isOpen) {
        dropdownMenu.classList.add('open');
        profileBtn.setAttribute('aria-expanded', 'true');
        dropdownLinks.forEach(function (link) { link.setAttribute('tabindex', '0'); });
      } else {
        dropdownMenu.classList.remove('open');
        profileBtn.setAttribute('aria-expanded', 'false');
        dropdownLinks.forEach(function (link) { link.setAttribute('tabindex', '-1'); });
      }
    }

    profileBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      toggleDropdown();
    });

    // Close when clicking outside
    document.addEventListener('click', function (e) {
      if (!profileBtn.contains(e.target) && !dropdownMenu.contains(e.target)) {
        toggleDropdown(false);
      }
    });

    // Close on Escape key
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && dropdownMenu.classList.contains('open')) {
        toggleDropdown(false);
        profileBtn.focus();
      }
    });
  }

  /**
   * 5. Lightweight Toast Notification Helper
   * Independent of external libraries; uses admin.css styling.
   */
  function showAdminToast(message, icon) {
    var toastIcon = icon || '✓';
    var container = document.getElementById('admin-toast-container');

    if (!container) {
      container = document.createElement('div');
      container.id = 'admin-toast-container';
      container.className = 'fixed bottom-6 right-6 z-50 flex flex-col gap-2 pointer-events-none';
      document.body.appendChild(container);
    }

    var toast = document.createElement('div');
    toast.className = 'admin-card flex items-center gap-3 py-3 px-4 shadow-xl border border-[var(--admin-border-strong)] bg-[var(--admin-bg-surface)] text-[var(--admin-text-main)] text-xs font-sans pointer-events-auto transition-all duration-300';
    toast.style.minWidth = '260px';
    toast.style.transform = 'translateY(10px)';
    toast.style.opacity = '0';

    var iconEl = document.createElement('span');
    iconEl.className = 'text-blue-500 font-bold text-sm';
    iconEl.textContent = toastIcon;
    var textEl = document.createElement('span');
    textEl.className = 'font-medium';
    textEl.textContent = message;
    toast.appendChild(iconEl);
    toast.appendChild(textEl);
    container.appendChild(toast);

    // Trigger animation in
    requestAnimationFrame(function () {
      toast.style.transform = 'translateY(0)';
      toast.style.opacity = '1';
    });

    // Auto dismiss after 3 seconds
    setTimeout(function () {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(10px)';
      setTimeout(function () {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast);
        }
      }, 300);
    }, 3200);
  }

  /**
   * 6. Logout Action (Phase 7B.1)
   * Calls Supabase Auth signOut() and clears transient UI state before returning to login.
   */
  function initLogoutAction() {
    var logoutLinks = document.querySelectorAll('a[href="#logout"]');
    if (!logoutLinks.length) return;

    logoutLinks.forEach(function (link) {
      link.addEventListener('click', async function (e) {
        e.preventDefault();

        // Reset transient layout UI state
        var dropdown = document.getElementById('admin-profile-dropdown');
        var profileBtn = document.getElementById('admin-profile-btn');
        var sidebar = document.getElementById('admin-sidebar');
        var backdrop = document.getElementById('admin-sidebar-backdrop');
        if (dropdown) dropdown.classList.remove('open');
        if (profileBtn) profileBtn.setAttribute('aria-expanded', 'false');
        if (sidebar) sidebar.classList.remove('mobile-open');
        if (backdrop) backdrop.classList.remove('open');
        document.body.style.overflow = '';

        try {
          if (window.AIAC_AUTH && typeof window.AIAC_AUTH.signOut === 'function') {
            await window.AIAC_AUTH.signOut();
          } else {
            var authModule = await import('../auth/auth-service.js');
            if (authModule && typeof authModule.signOut === 'function') {
              await authModule.signOut();
            }
          }
        } catch (_err) {
          // Proceed safely to login screen even if auth service failed to load
        }

        window.location.href = '../auth/login.html?logged_out=1';
      });
    });
  }

  // Expose toast helper for future admin pages
  window.showAdminToast = showAdminToast;
})();

