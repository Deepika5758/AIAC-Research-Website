/**
 * ============================================================================
 * AIAC Research Centre - Admin Portal Mock Data Engine
 * Phase 1 Member 2 Module: In-Memory Demonstration Data Store
 * ============================================================================
 * 
 * DISCLAIMER & NOTICE:
 * All records, user profiles, metrics, and activity logs contained in this file
 * are entirely FICTIONAL DEMONSTRATION DATA created specifically for client-side
 * frontend interface development, testing, and UI validation.
 * 
 * - No real user accounts, credentials, or actual AIAC students are stored here.
 * - This mock store will be substituted by Member 1's FastAPI + Supabase PostgreSQL
 *   backend once services and database migrations are ready.
 * - NEVER store real passwords, authentication hashes, or sensitive tokens here.
 * ============================================================================
 */

(function (root, factory) {
  if (typeof define === 'function' && define.amd) {
    define([], factory);
  } else if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AIAC_MOCK_DATA = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 1. Role Definitions & Frontend RBAC Permission Mapping (for UI Display Only)
  const ROLE_DEFINITIONS = {
    Admin: {
      name: 'Admin',
      badgeClass: 'badge-role-admin',
      description: 'Full administrative authority across user accounts, platform settings, and audit logs.',
      permissions: [
        'manage_users',
        'assign_roles',
        'suspend_users',
        'review_applications',
        'update_pod_milestones',
        'manage_projects',
        'publish_outputs',
        'view_audit_logs',
        'export_data'
      ]
    },
    Faculty: {
      name: 'Faculty',
      badgeClass: 'badge-role-faculty',
      description: 'Academic director and faculty advisors with evaluation, audit, and publishing privileges.',
      permissions: [
        'view_users',
        'review_applications',
        'update_pod_milestones',
        'manage_projects',
        'publish_outputs',
        'view_audit_logs'
      ]
    },
    'Pod Lead': {
      name: 'Pod Lead',
      badgeClass: 'badge-role-lead',
      description: 'Senior student researcher overseeing technical execution and milestones within a specific squad.',
      permissions: [
        'view_users',
        'update_pod_milestones',
        'manage_projects',
        'view_applications'
      ]
    },
    Scholar: {
      name: 'Scholar',
      badgeClass: 'badge-role-scholar',
      description: 'Active research contributor enrolled in an applied compute squad.',
      permissions: [
        'view_projects',
        'view_pods',
        'submit_project_deliverables',
        'view_outputs'
      ]
    },
    Student: {
      name: 'Student',
      badgeClass: 'badge-role-student',
      description: 'Prospective applicant or undergraduate student exploring research pathways.',
      permissions: [
        'view_public_data',
        'submit_application',
        'view_own_status'
      ]
    }
  };

  // 2. Fictional Demonstration Users (25 diverse records covering all 5 roles).
  // ALL records below are FICTIONAL demo data. account_category / research_interests /
  // terms_accepted mimic registration info for display only; account_category is a
  // classification label and never grants or implies a role or permission.
  const MOCK_USERS = [
    {
      id: 'usr-001',
      full_name: 'Dr. Ramesh Chandra',
      email: 'ramesh.chandra@bmsit.in',
      usn_or_employee_id: 'EMP-CSE-012',
      role: 'Faculty',
      department: 'Department of CSE',
      pod: 'All Pods / Cross-Lab',
      status: 'active',
      created_at: '2025-08-01T09:00:00Z',
      account_category: 'research_applicant',
      research_interests: 'Applied machine learning, research governance',
      terms_accepted: true,
      terms_accepted_at: '2025-08-01T09:00:00Z'
    },
    {
      id: 'usr-002',
      full_name: 'Harshitha V. Gowda',
      email: 'harshitha.v@bmsit.in',
      usn_or_employee_id: '1BM23CS048',
      role: 'Admin',
      department: 'Department of CSE',
      pod: 'All Pods / Cross-Lab',
      status: 'active',
      created_at: '2025-08-10T10:15:00Z',
      account_category: 'research_applicant',
      research_interests: 'Applied machine learning, research governance',
      terms_accepted: true,
      terms_accepted_at: '2025-08-10T10:15:00Z'
    },
    {
      id: 'usr-003',
      full_name: 'Karthik Narayanan',
      email: 'karthik.n@bmsit.in',
      usn_or_employee_id: 'EMP-CSE-039',
      role: 'Admin',
      department: 'Department of CSE',
      pod: 'All Pods / Cross-Lab',
      status: 'active',
      created_at: '2025-08-12T11:30:00Z',
      account_category: 'research_applicant',
      research_interests: 'Applied machine learning, research governance',
      terms_accepted: true,
      terms_accepted_at: '2025-08-12T11:30:00Z'
    },
    {
      id: 'usr-004',
      full_name: 'Dr. Sunita Kulkarni',
      email: 'sunita.k@bmsit.in',
      usn_or_employee_id: 'EMP-CSE-024',
      role: 'Faculty',
      department: 'Department of CSE',
      pod: 'Pod 01: Regional NLP',
      status: 'active',
      created_at: '2025-09-01T08:45:00Z',
      account_category: 'research_applicant',
      research_interests: 'Indic NLP, low-resource language modelling',
      terms_accepted: true,
      terms_accepted_at: '2025-09-01T08:45:00Z'
    },
    {
      id: 'usr-005',
      full_name: 'Darshan K. Hegde',
      email: 'darshan.hegde@bmsit.in',
      usn_or_employee_id: '1BM23CS035',
      role: 'Pod Lead',
      department: 'Department of CSE',
      pod: 'Pod 01: Regional NLP',
      status: 'active',
      created_at: '2025-09-15T14:20:00Z',
      account_category: 'research_applicant',
      research_interests: 'Indic NLP, low-resource language modelling',
      terms_accepted: true,
      terms_accepted_at: '2025-09-15T14:20:00Z'
    },
    {
      id: 'usr-006',
      full_name: 'Aditi Sundaram',
      email: 'aditi.s@bmsit.in',
      usn_or_employee_id: '1BM23CS007',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 01: Regional NLP',
      status: 'active',
      created_at: '2025-09-20T16:00:00Z',
      account_category: 'research_applicant',
      research_interests: 'Indic NLP, low-resource language modelling',
      terms_accepted: true,
      terms_accepted_at: '2025-09-20T16:00:00Z'
    },
    {
      id: 'usr-007',
      full_name: 'Bhavana V. Murthy',
      email: 'bhavana.v@bmsit.in',
      usn_or_employee_id: '1BM23CS028',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 01: Regional NLP',
      status: 'active',
      created_at: '2025-10-02T11:10:00Z',
      account_category: 'research_applicant',
      research_interests: 'Indic NLP, low-resource language modelling',
      terms_accepted: true,
      terms_accepted_at: '2025-10-02T11:10:00Z'
    },
    {
      id: 'usr-008',
      full_name: 'Vikas Rao',
      email: 'vikas.rao@bmsit.in',
      usn_or_employee_id: '1BM23CS189',
      role: 'Pod Lead',
      department: 'Department of CSE',
      pod: 'Pod 02: Edge AI & Vision',
      status: 'active',
      created_at: '2025-09-15T15:00:00Z',
      account_category: 'research_applicant',
      research_interests: 'Edge vision, model quantization',
      terms_accepted: true,
      terms_accepted_at: '2025-09-15T15:00:00Z'
    },
    {
      id: 'usr-009',
      full_name: 'Meghana R. Prabhu',
      email: 'meghana.p@bmsit.in',
      usn_or_employee_id: '1BM23CS092',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 02: Edge AI & Vision',
      status: 'active',
      created_at: '2025-10-05T09:30:00Z',
      account_category: 'research_applicant',
      research_interests: 'Edge vision, model quantization',
      terms_accepted: true,
      terms_accepted_at: '2025-10-05T09:30:00Z'
    },
    {
      id: 'usr-010',
      full_name: 'Sneha B. Nayak',
      email: 'sneha.nayak@bmsit.in',
      usn_or_employee_id: '1BM23CS156',
      role: 'Pod Lead',
      department: 'Department of CSE',
      pod: 'Pod 03: Agentic AI',
      status: 'active',
      created_at: '2025-09-15T15:45:00Z',
      account_category: 'research_applicant',
      research_interests: 'Multi-agent systems, tool-using LLMs',
      terms_accepted: true,
      terms_accepted_at: '2025-09-15T15:45:00Z'
    },
    {
      id: 'usr-011',
      full_name: 'Farhan A. Khan',
      email: 'farhan.k@bmsit.in',
      usn_or_employee_id: '1BM23CS051',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 03: Agentic AI',
      status: 'active',
      created_at: '2025-10-10T10:00:00Z',
      account_category: 'research_applicant',
      research_interests: 'Multi-agent systems, tool-using LLMs',
      terms_accepted: true,
      terms_accepted_at: '2025-10-10T10:00:00Z'
    },
    {
      id: 'usr-012',
      full_name: 'Esha N. Deshmukh',
      email: 'esha.d@bmsit.in',
      usn_or_employee_id: '1BM23CS045',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 03: Agentic AI',
      status: 'active',
      created_at: '2025-10-12T13:40:00Z',
      account_category: 'research_applicant',
      research_interests: 'Multi-agent systems, tool-using LLMs',
      terms_accepted: true,
      terms_accepted_at: '2025-10-12T13:40:00Z'
    },
    {
      id: 'usr-013',
      full_name: 'Nikhil P. Varma',
      email: 'nikhil.varma@bmsit.in',
      usn_or_employee_id: '1BM23CS112',
      role: 'Pod Lead',
      department: 'Department of CSE',
      pod: 'Pod 04: Healthcare & Bio-Signals',
      status: 'active',
      created_at: '2025-09-18T12:00:00Z',
      account_category: 'research_applicant',
      research_interests: 'Bio-signal analysis, clinical ML',
      terms_accepted: true,
      terms_accepted_at: '2025-09-18T12:00:00Z'
    },
    {
      id: 'usr-014',
      full_name: 'Ananya S. Joshi',
      email: 'ananya.joshi@bmsit.in',
      usn_or_employee_id: '1BM23CS015',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 04: Healthcare & Bio-Signals',
      status: 'active',
      created_at: '2025-10-15T11:25:00Z',
      account_category: 'research_applicant',
      research_interests: 'Bio-signal analysis, clinical ML',
      terms_accepted: true,
      terms_accepted_at: '2025-10-15T11:25:00Z'
    },
    {
      id: 'usr-015',
      full_name: 'Kavya T. Reddy',
      email: 'kavya.reddy@bmsit.in',
      usn_or_employee_id: '1BM23CS074',
      role: 'Pod Lead',
      department: 'Department of CSE',
      pod: 'Pod 05: Secure AI',
      status: 'active',
      created_at: '2025-09-22T09:15:00Z',
      account_category: 'research_applicant',
      research_interests: 'Adversarial robustness, privacy-preserving ML',
      terms_accepted: true,
      terms_accepted_at: '2025-09-22T09:15:00Z'
    },
    {
      id: 'usr-016',
      full_name: 'Rohit C. Patil',
      email: 'rohit.patil@bmsit.in',
      usn_or_employee_id: '1BM23CS138',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 05: Secure AI',
      status: 'suspended',
      created_at: '2025-10-18T14:50:00Z',
      account_category: 'research_applicant',
      research_interests: 'Adversarial robustness, privacy-preserving ML',
      terms_accepted: true,
      terms_accepted_at: '2025-10-18T14:50:00Z'
    },
    {
      id: 'usr-017',
      full_name: 'Arjun S. Bharadwaj',
      email: 'arjun.s@bmsit.in',
      usn_or_employee_id: '1BM23CS021',
      role: 'Pod Lead',
      department: 'Department of CSE',
      pod: 'Pod 06: Systems & HPC',
      status: 'active',
      created_at: '2025-09-16T17:00:00Z',
      account_category: 'research_applicant',
      research_interests: 'GPU systems, distributed training',
      terms_accepted: true,
      terms_accepted_at: '2025-09-16T17:00:00Z'
    },
    {
      id: 'usr-018',
      full_name: 'Priyanka M. Shenoy',
      email: 'priyanka.s@bmsit.in',
      usn_or_employee_id: '1BM23CS129',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 06: Systems & HPC',
      status: 'active',
      created_at: '2025-10-20T16:15:00Z',
      account_category: 'research_applicant',
      research_interests: 'GPU systems, distributed training',
      terms_accepted: true,
      terms_accepted_at: '2025-10-20T16:15:00Z'
    },
    {
      id: 'usr-019',
      full_name: 'Varun K. Shetty',
      email: 'varun.shetty@bmsit.in',
      usn_or_employee_id: '1BM24CS194',
      role: 'Student',
      department: 'Department of CSE',
      pod: 'Pod 01: Regional NLP',
      status: 'pending',
      created_at: '2026-02-01T10:05:00Z',
      account_category: 'student_applicant',
      research_interests: 'Indic NLP, low-resource language modelling',
      terms_accepted: true,
      terms_accepted_at: '2026-02-01T10:05:00Z'
    },
    {
      id: 'usr-020',
      full_name: 'Deepa M. Bhat',
      email: 'deepa.bhat@bmsit.in',
      usn_or_employee_id: '1BM24CS038',
      role: 'Student',
      department: 'Department of CSE',
      pod: 'Pod 02: Edge AI & Vision',
      status: 'pending',
      created_at: '2026-02-03T11:45:00Z',
      account_category: 'student_applicant',
      research_interests: 'Edge vision, model quantization',
      terms_accepted: true,
      terms_accepted_at: '2026-02-03T11:45:00Z'
    },
    {
      id: 'usr-021',
      full_name: 'Siddharth M. Jain',
      email: 'siddharth.j@bmsit.in',
      usn_or_employee_id: '1BM24CS167',
      role: 'Student',
      department: 'Department of CSE',
      pod: 'Pod 03: Agentic AI',
      status: 'pending',
      created_at: '2026-02-05T14:10:00Z',
      account_category: 'student_applicant',
      research_interests: 'Multi-agent systems, tool-using LLMs',
      terms_accepted: true,
      terms_accepted_at: '2026-02-05T14:10:00Z'
    },
    {
      id: 'usr-022',
      full_name: 'Preeti G. Menon',
      email: 'preeti.m@bmsit.in',
      usn_or_employee_id: '1BM24CS122',
      role: 'Student',
      department: 'Department of CSE',
      pod: 'Pod 04: Healthcare & Bio-Signals',
      status: 'active',
      created_at: '2026-02-08T09:20:00Z',
      account_category: 'student_applicant',
      research_interests: 'Bio-signal analysis, clinical ML',
      terms_accepted: true,
      terms_accepted_at: '2026-02-08T09:20:00Z'
    },
    {
      id: 'usr-023',
      full_name: 'Tanvi R. Acharya',
      email: 'tanvi.a@bmsit.in',
      usn_or_employee_id: '1BM24CS181',
      role: 'Student',
      department: 'Department of CSE',
      pod: 'Pod 05: Secure AI',
      status: 'pending',
      created_at: '2026-02-10T15:30:00Z',
      account_category: 'student_applicant',
      research_interests: 'Adversarial robustness, privacy-preserving ML',
      terms_accepted: true,
      terms_accepted_at: '2026-02-10T15:30:00Z'
    },
    {
      id: 'usr-024',
      full_name: 'Yashaswini K.',
      email: 'yashaswini.k@bmsit.in',
      usn_or_employee_id: '1BM24CS201',
      role: 'Student',
      department: 'Department of CSE',
      pod: 'Pod 06: Systems & HPC',
      status: 'active',
      created_at: '2026-02-12T16:00:00Z',
      account_category: 'student_applicant',
      research_interests: 'GPU systems, distributed training',
      terms_accepted: true,
      terms_accepted_at: '2026-02-12T16:00:00Z'
    },
    {
      id: 'usr-025',
      full_name: 'Mahesh T. Rao',
      email: 'mahesh.rao@bmsit.in',
      usn_or_employee_id: '1BM22CS117',
      role: 'Scholar',
      department: 'Department of CSE',
      pod: 'Pod 03: Agentic AI',
      status: 'inactive',
      created_at: '2025-10-05T12:00:00Z',
      account_category: 'research_applicant',
      research_interests: '',
      terms_accepted: true,
      terms_accepted_at: '2025-10-05T12:00:00Z'
    }
  ];

  // 3. Mock Recent Activity / Audit Log Records
  const MOCK_RECENT_ACTIVITY = [
    {
      id: 'act-001',
      user_name: 'Darshan K. Hegde',
      action: 'updated milestone progress',
      target: 'Pod 01: Stage 2 (40% Complete)',
      category: 'pod',
      time_iso: '2026-11-06T19:50:00Z'
    },
    {
      id: 'act-002',
      user_name: 'Harshitha V. Gowda',
      action: 'promoted user role',
      target: 'Aditi Sundaram -> Scholar',
      category: 'user',
      time_iso: '2026-11-06T19:00:00Z'
    },
    {
      id: 'act-003',
      user_name: 'Dr. Ramesh Chandra',
      action: 'approved technical report',
      target: 'AIAC-TR-2026-01 (Kannada Morphology)',
      category: 'output',
      time_iso: '2026-11-06T17:00:00Z'
    },
    {
      id: 'act-004',
      user_name: 'Varun K. Shetty',
      action: 'submitted intake application',
      target: 'Application #AIAC-1730902800',
      category: 'intake',
      time_iso: '2026-11-06T15:00:00Z'
    },
    {
      id: 'act-005',
      user_name: 'Sneha B. Nayak',
      action: 'pushed new benchmark suite',
      target: 'LangGraph Deterministic Tool Calling',
      category: 'project',
      time_iso: '2026-11-05T18:00:00Z'
    },
    {
      id: 'act-006',
      user_name: 'Arjun S. Bharadwaj',
      action: 'configured GPU telemetry',
      target: 'Prometheus Node Exporter on Jetson Box',
      category: 'system',
      time_iso: '2026-11-04T11:30:00Z'
    },
    {
      id: 'act-007',
      user_name: 'Kavya T. Reddy',
      action: 'flagged security policy exception',
      target: 'User #usr-016 (Rohit C. Patil) suspended',
      category: 'security',
      time_iso: '2026-11-03T14:10:00Z'
    }
  ];

  // 5. Fictional intake applications for dashboard-only demonstration.
  const MOCK_APPLICATIONS = [
    { id: 'app-demo-001', applicant_label: 'Demo Applicant 01', pod_name: 'Pod 01: Regional NLP', status: 'Pending', submitted_at: '2026-11-06T14:30:00Z' },
    { id: 'app-demo-002', applicant_label: 'Demo Applicant 02', pod_name: 'Pod 02: Edge AI & Vision', status: 'Under Review', submitted_at: '2026-11-06T12:10:00Z' },
    { id: 'app-demo-003', applicant_label: 'Demo Applicant 03', pod_name: 'Pod 03: Agentic AI', status: 'Approved', submitted_at: '2026-11-05T16:45:00Z' },
    { id: 'app-demo-004', applicant_label: 'Demo Applicant 04', pod_name: 'Pod 04: Healthcare & Bio-Signals', status: 'Rejected', submitted_at: '2026-11-05T10:20:00Z' },
    { id: 'app-demo-005', applicant_label: 'Demo Applicant 05', pod_name: 'Pod 05: Secure AI', status: 'Pending', submitted_at: '2026-11-04T15:35:00Z' },
    { id: 'app-demo-006', applicant_label: 'Demo Applicant 06', pod_name: 'Pod 06: Systems & HPC', status: 'Under Review', submitted_at: '2026-11-04T09:05:00Z' },
    { id: 'app-demo-007', applicant_label: 'Demo Applicant 07', pod_name: 'Pod 01: Regional NLP', status: 'Approved', submitted_at: '2026-11-03T13:40:00Z' },
    { id: 'app-demo-008', applicant_label: 'Demo Applicant 08', pod_name: 'Pod 03: Agentic AI', status: 'Pending', submitted_at: '2026-11-02T11:15:00Z' }
  ];

  // 6. Fictional research outputs for dashboard-only demonstration.
  const MOCK_OUTPUTS = [
    { id: 'out-demo-001', title: 'Kannada Morphology Benchmark Report', status: 'Published', updated_at: '2026-11-06T17:00:00Z' },
    { id: 'out-demo-002', title: 'Jetson Vision Latency Study', status: 'Published', updated_at: '2026-11-05T13:20:00Z' },
    { id: 'out-demo-003', title: 'Deterministic Agent Evaluation Draft', status: 'Under Review', updated_at: '2026-11-04T18:10:00Z' },
    { id: 'out-demo-004', title: 'ECG Anomaly Detection Poster', status: 'Draft', updated_at: '2026-11-03T12:30:00Z' },
    { id: 'out-demo-005', title: 'Adversarial Defense Reproducibility Notes', status: 'Published', updated_at: '2026-11-02T15:45:00Z' },
    { id: 'out-demo-006', title: 'CUDA Telemetry Operating Guide', status: 'Published', updated_at: '2026-11-01T10:25:00Z' }
  ];

  // 7. Mock Research Pods Overview (Aligning with public pods-data.js)
  const MOCK_RESEARCH_PODS = [
    {
      id: 'pod-01',
      number: '01',
      badge: 'POD 01',
      name: 'Regional NLP & Indic LLMs',
      lead_name: 'Darshan K. Hegde',
      completed_milestones: 2,
      progress_percent: 40,
      active_projects: 3,
      members_count: 5
    },
    {
      id: 'pod-02',
      number: '02',
      badge: 'POD 02',
      name: 'Edge AI & Vision Systems',
      lead_name: 'Vikas Rao',
      completed_milestones: 3,
      progress_percent: 60,
      active_projects: 2,
      members_count: 4
    },
    {
      id: 'pod-03',
      number: '03',
      badge: 'POD 03',
      name: 'Agentic AI & Autonomous Loops',
      lead_name: 'Sneha B. Nayak',
      completed_milestones: 3,
      progress_percent: 60,
      active_projects: 3,
      members_count: 5
    },
    {
      id: 'pod-04',
      number: '04',
      badge: 'POD 04',
      name: 'Healthcare & Bio-Signals',
      lead_name: 'Nikhil P. Varma',
      completed_milestones: 2,
      progress_percent: 40,
      active_projects: 2,
      members_count: 3
    },
    {
      id: 'pod-05',
      number: '05',
      badge: 'POD 05',
      name: 'Secure AI & Model Ethics',
      lead_name: 'Kavya T. Reddy',
      completed_milestones: 3,
      progress_percent: 60,
      active_projects: 2,
      members_count: 3
    },
    {
      id: 'pod-06',
      number: '06',
      badge: 'POD 06',
      name: 'Systems, HPC & MLOps',
      lead_name: 'Arjun S. Bharadwaj',
      completed_milestones: 4,
      progress_percent: 80,
      active_projects: 2,
      members_count: 4
    }
  ];

  // 8. Mock Research Projects Registry (Aligning with public projects-data.js)
  const MOCK_RESEARCH_PROJECTS = [
    {
      id: 'proj-01-kannada-ner',
      title: 'Kannada Named Entity & Morphological Segmentation Benchmark',
      pod_id: 'pod-01',
      pod_name: 'Regional NLP & Indic LLMs',
      lead_researcher: 'Darshan K. Hegde',
      status: 'Active',
      cycle: 'Cycle 2026.1'
    },
    {
      id: 'proj-01-pseudo-label',
      title: 'Cross-Lingual Pseudo-Labeling for Regional Sentiment Analysis',
      pod_id: 'pod-01',
      pod_name: 'Regional NLP & Indic LLMs',
      lead_researcher: 'Bhavana V. Murthy',
      status: 'Validating',
      cycle: 'Cycle 2026.1'
    },
    {
      id: 'proj-02-quantized-yolo',
      title: 'Low-Latency INT8 Quantized Object Detection on Embedded Jetson',
      pod_id: 'pod-02',
      pod_name: 'Edge AI & Vision Systems',
      lead_researcher: 'Vikas Rao',
      status: 'Active',
      cycle: 'Cycle 2026.1'
    },
    {
      id: 'proj-03-deterministic-graphs',
      title: 'Deterministic State Graphs for Multi-Agent PR Review Runtimes',
      pod_id: 'pod-03',
      pod_name: 'Agentic AI & Autonomous Loops',
      lead_researcher: 'Sneha B. Nayak',
      status: 'Active',
      cycle: 'Cycle 2026.1'
    },
    {
      id: 'proj-04-ecg-cnn',
      title: '1D-CNN Real-Time Single-Lead ECG Anomaly Detection',
      pod_id: 'pod-04',
      pod_name: 'Healthcare & Bio-Signals',
      lead_researcher: 'Nikhil P. Varma',
      status: 'Active',
      cycle: 'Cycle 2026.1'
    },
    {
      id: 'proj-05-adversarial-defense',
      title: 'Adversarial Perturbation Defenses in Low-Compute Vision Models',
      pod_id: 'pod-05',
      pod_name: 'Secure AI & Model Ethics',
      lead_researcher: 'Kavya T. Reddy',
      status: 'Proposed',
      cycle: 'Cycle 2026.1'
    },
    {
      id: 'proj-06-gpu-telemetry',
      title: 'Automated CUDA Kernel Profiling & VRAM Scraping Infrastructure',
      pod_id: 'pod-06',
      pod_name: 'Systems, HPC & MLOps',
      lead_researcher: 'Arjun S. Bharadwaj',
      status: 'Active',
      cycle: 'Cycle 2026.1'
    }
  ];

  // 9. Helper Data Access Functions (Clean & Beginner-Friendly)
  return {
    isMock: true,
    version: '1.0.0-mock',

    // User Records
    getUsers: function () {
      return JSON.parse(JSON.stringify(MOCK_USERS));
    },
    getUserById: function (id) {
      const user = MOCK_USERS.find(function (u) { return u.id === id; });
      return user ? JSON.parse(JSON.stringify(user)) : null;
    },

    // Role Metadata
    getRoles: function () {
      return Object.keys(ROLE_DEFINITIONS);
    },
    getRoleDefinitions: function () {
      return JSON.parse(JSON.stringify(ROLE_DEFINITIONS));
    },
    getRolePermissions: function (roleName) {
      const def = ROLE_DEFINITIONS[roleName];
      return def ? def.permissions : [];
    },

    // Dashboard & Metrics
    getDashboardStats: function () {
      var users = JSON.parse(JSON.stringify(MOCK_USERS));
      var pods = JSON.parse(JSON.stringify(MOCK_RESEARCH_PODS));
      var projects = JSON.parse(JSON.stringify(MOCK_RESEARCH_PROJECTS));
      var applications = JSON.parse(JSON.stringify(MOCK_APPLICATIONS));
      var outputs = JSON.parse(JSON.stringify(MOCK_OUTPUTS));
      var countBy = function (records, key, value) {
        return records.filter(function (record) {
          return record[key] === value;
        }).length;
      };
      var applicationStatusCounts = {
        Pending: countBy(applications, 'status', 'Pending'),
        'Under Review': countBy(applications, 'status', 'Under Review'),
        Approved: countBy(applications, 'status', 'Approved'),
        Rejected: countBy(applications, 'status', 'Rejected')
      };
      var projectStatusCounts = {};
      projects.forEach(function (project) {
        projectStatusCounts[project.status] = (projectStatusCounts[project.status] || 0) + 1;
      });

      return {
        overview: {
          total_users: users.length,
          active_users: countBy(users, 'status', 'active'),
          pending_applications: applicationStatusCounts.Pending,
          research_pods: pods.length,
          active_projects: countBy(projects, 'status', 'Active'),
          published_outputs: countBy(outputs, 'status', 'Published')
        },
        application_status_counts: applicationStatusCounts,
        project_status_counts: projectStatusCounts,
        application_status_distribution: applicationStatusCounts,
        project_status_distribution: projectStatusCounts
      };
    },
    getRecentActivity: function () {
      return JSON.parse(JSON.stringify(MOCK_RECENT_ACTIVITY));
    },

    // Pods & Projects
    getPods: function () {
      return JSON.parse(JSON.stringify(MOCK_RESEARCH_PODS));
    },
    getProjects: function () {
      return JSON.parse(JSON.stringify(MOCK_RESEARCH_PROJECTS));
    },
    getApplications: function () {
      return JSON.parse(JSON.stringify(MOCK_APPLICATIONS));
    },
    getOutputs: function () {
      return JSON.parse(JSON.stringify(MOCK_OUTPUTS));
    }
  };
});

