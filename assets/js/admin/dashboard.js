/**
 * AIAC Admin Dashboard - Fictional mock-data renderer
 */
(function () {
  'use strict';

  var mockData;

  document.addEventListener('DOMContentLoaded', function () {
    if (typeof window.AIAC_MOCK_DATA === 'undefined') {
      console.error('[AIAC Dashboard] Mock data engine not found.');
      return;
    }

    mockData = window.AIAC_MOCK_DATA;
    renderCurrentDate();
    renderStatistics();
    renderApplicationOverview();
    renderResearchOverview();
    renderRecentActivity();
    renderQuickActions();
  });

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function setText(id, value) {
    var element = document.getElementById(id);
    if (element) element.textContent = value;
  }

  function renderCurrentDate() {
    var dateElement = document.getElementById('dashboard-current-date');
    if (!dateElement) return;

    var now = new Date();
    dateElement.dateTime = now.toISOString();
    dateElement.textContent = new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    }).format(now);
  }

  function statCard(item) {
    var linkStart = item.href ? '<a href="' + escapeHtml(item.href) + '" class="admin-stat-card admin-stat-card-link">' : '<div class="admin-stat-card">';
    var linkEnd = item.href ? '</a>' : '</div>';
    var icon = '<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">' + item.icon + '</svg>';

    return (
      linkStart +
      '<div class="admin-stat-header">' +
        '<span class="admin-stat-label">' + escapeHtml(item.label) + '</span>' +
        '<span class="admin-stat-icon ' + escapeHtml(item.tone) + '" aria-hidden="true">' + icon + '</span>' +
      '</div>' +
      '<div class="admin-stat-value-row">' +
        '<strong class="admin-stat-value" id="' + escapeHtml(item.id) + '" aria-label="' + escapeHtml(item.label + ': ' + item.value) + '">' + escapeHtml(item.value) + '</strong>' +
        '<span class="admin-demo-label">Demo</span>' +
      '</div>' +
      linkEnd
    );
  }

  function renderStatistics() {
    var grid = document.getElementById('dashboard-stat-grid');
    if (!grid) return;

    var stats = mockData.getDashboardStats();
    var overview = stats.overview || {};
    var cards = [
      {
        id: 'stat-total-users', label: 'Total Users', value: overview.total_users || 0, href: 'users.html', tone: 'blue',
        icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"/>'
      },
      {
        id: 'stat-active-users', label: 'Active Users', value: overview.active_users || 0, href: 'users.html', tone: 'emerald',
        icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/>'
      },
      {
        id: 'stat-pending-applications', label: 'Pending Applications', value: overview.pending_applications || 0, href: 'applications.html', tone: 'amber',
        icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>'
      },
      {
        id: 'stat-research-pods', label: 'Research Pods', value: overview.research_pods || 0, href: '../pods.html', tone: 'purple',
        icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/>'
      },
      {
        id: 'stat-active-projects', label: 'Active Projects', value: overview.active_projects || 0, href: '../projects.html', tone: 'cyan',
        icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/>'
      },
      {
        id: 'stat-published-outputs', label: 'Published Outputs', value: overview.published_outputs || 0, href: '../outputs.html', tone: 'rose',
        icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/>'
      }
    ];

    grid.innerHTML = cards.map(statCard).join('');
  }

  function renderApplicationOverview() {
    var container = document.getElementById('application-overview');
    if (!container) return;

    var stats = mockData.getDashboardStats();
    var counts = stats.application_status_counts || {};
    var statuses = ['Pending', 'Under Review', 'Approved', 'Rejected'];
    var applications = mockData.getApplications();
    var total = applications.length;
    var colors = {
      'Pending': 'amber',
      'Under Review': 'blue',
      'Approved': 'emerald',
      'Rejected': 'rose'
    };

    if (!total) {
      container.innerHTML = '<p class="admin-empty-state">No fictional application records available.</p>';
      return;
    }

    container.innerHTML =
      '<div class="admin-status-overview">' +
      statuses.map(function (status) {
        var count = counts[status] || 0;
        var percent = total ? Math.round((count / total) * 100) : 0;
        return (
          '<div class="admin-status-row">' +
            '<div class="admin-status-row-label"><span>' + escapeHtml(status) + '</span><strong>' + count + '</strong></div>' +
            '<div class="admin-progress-track" role="progressbar" aria-label="' + escapeHtml(status) + ' applications" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + percent + '">' +
              '<span class="admin-progress-fill ' + colors[status] + '" style="width:' + percent + '%"></span>' +
            '</div>' +
          '</div>'
        );
      }).join('') +
      '</div>' +
      '<div class="admin-overview-total"><span>Total fictional applications</span><strong>' + total + '</strong></div>';
  }

  function renderResearchOverview() {
    var container = document.getElementById('research-overview');
    if (!container) return;

    var pods = mockData.getPods();
    var projects = mockData.getProjects();
    var stats = mockData.getDashboardStats();
    var statusCounts = stats.project_status_counts || {};

    if (!pods.length && !projects.length) {
      container.innerHTML = '<p class="admin-empty-state">No fictional research records available.</p>';
      return;
    }

    var podHtml = pods.map(function (pod) {
      var progress = Math.max(0, Math.min(100, Number(pod.progress_percent) || 0));
      return (
        '<div class="admin-pod-row">' +
          '<div class="admin-pod-heading"><span>' + escapeHtml(pod.name) + '</span><strong>' + progress + '%</strong></div>' +
          '<div class="admin-progress-track" role="progressbar" aria-label="' + escapeHtml(pod.name + ' pod progress') + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + progress + '">' +
            '<span class="admin-progress-fill blue" style="width:' + progress + '%"></span>' +
          '</div>' +
          '<div class="admin-pod-meta"><span>' + escapeHtml(pod.lead_name) + '</span><span>' + escapeHtml(pod.active_projects) + ' active projects</span></div>' +
        '</div>'
      );
    }).join('');

    var projectHtml = Object.keys(statusCounts).map(function (status) {
      return '<div class="admin-project-status"><span>' + escapeHtml(status) + '</span><strong>' + statusCounts[status] + '</strong></div>';
    }).join('');

    container.innerHTML =
      '<div class="admin-research-pods">' + podHtml + '</div>' +
      '<div class="admin-project-distribution">' +
        '<h3>Project Status Distribution</h3>' +
        (projectHtml || '<p class="admin-empty-state">No project records.</p>') +
      '</div>';
  }

  function formatRelativeTime(timestamp) {
    var date = new Date(timestamp);
    if (isNaN(date.getTime())) return 'Date unavailable';

    var diffMs = Date.now() - date.getTime();
    var future = diffMs < 0;
    var diff = Math.abs(diffMs);
    var minute = 60000;
    var hour = 60 * minute;
    var day = 24 * hour;
    var month = 30 * day;

    var value;
    var unit;
    if (diff < hour) {
      value = Math.max(1, Math.floor(diff / minute));
      unit = value === 1 ? 'minute' : 'minutes';
    } else if (diff < day) {
      value = Math.floor(diff / hour);
      unit = value === 1 ? 'hour' : 'hours';
    } else if (diff < month) {
      value = Math.floor(diff / day);
      unit = value === 1 ? 'day' : 'days';
    } else {
      return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
    }
    return (future ? 'In ' : '') + value + ' ' + unit + (future ? '' : ' ago');
  }

  function renderRecentActivity() {
    var container = document.getElementById('recent-activity');
    if (!container) return;

    var activity = mockData.getRecentActivity();
    if (!activity.length) {
      container.innerHTML = '<p class="admin-empty-state">No recent activity is available.</p>';
      return;
    }

    container.innerHTML =
      '<ul class="admin-activity-list">' +
      activity.map(function (record) {
        var timestamp = record.time_iso || record.timestamp;
        return (
          '<li class="admin-activity-item">' +
            '<div class="admin-activity-marker" aria-hidden="true"></div>' +
            '<div class="admin-activity-body">' +
              '<p><strong>' + escapeHtml(record.user_name) + '</strong> ' + escapeHtml(record.action) + '</p>' +
              '<span>' + escapeHtml(record.target || '') + '</span>' +
            '</div>' +
            '<div class="admin-activity-meta">' +
              '<span class="admin-category-badge">' + escapeHtml(record.category) + '</span>' +
              '<time datetime="' + escapeHtml(record.time_iso || '') + '">' + escapeHtml(formatRelativeTime(timestamp)) + '</time>' +
            '</div>' +
          '</li>'
        );
      }).join('') +
      '</ul>';
  }

  function renderQuickActions() {
    var container = document.getElementById('quick-actions');
    if (!container) return;

    var actions = [
      { label: 'Manage Users', detail: 'Open user management', href: 'users.html', tone: 'blue', icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"/>' },
      { label: 'View Pods', detail: 'Open public pod directory', href: '../pods.html', tone: 'purple', icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/>' },
      { label: 'View Projects', detail: 'Open public project registry', href: '../projects.html', tone: 'cyan', icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z"/>' },
      { label: 'View Outputs', detail: 'Open public outputs', href: '../outputs.html', tone: 'rose', icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253"/>' },
      { label: 'Applications', detail: 'Open application review', href: 'applications.html', tone: 'amber', icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>' },
      { label: 'Settings', detail: 'Coming Soon', disabled: true, tone: 'slate', icon: '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"/>' }
    ];

    container.innerHTML = actions.map(function (action) {
      var content =
        '<span class="admin-quick-icon ' + escapeHtml(action.tone) + '" aria-hidden="true"><svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">' + action.icon + '</svg></span>' +
        '<span class="admin-quick-copy"><strong>' + escapeHtml(action.label) + '</strong><small>' + escapeHtml(action.detail) + '</small></span>' +
        (action.disabled ? '<span class="admin-coming-soon">Coming Soon</span>' : '<span class="admin-quick-arrow" aria-hidden="true">→</span>');

      if (action.disabled) {
        return '<div class="admin-quick-action disabled" aria-disabled="true">' + content + '</div>';
      }
      return '<a class="admin-quick-action" href="' + escapeHtml(action.href) + '">' + content + '</a>';
    }).join('');
  }
})();
