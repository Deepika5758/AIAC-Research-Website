"""
Builds the authenticated user's own profile for GET /api/v1/auth/me.

Permission strings are informational hints for the frontend, derived from
docs/rbac-permission-matrix.md. They are NOT used for server authorization:
every protected route enforces access with the dependencies in
app/core/dependencies.py against the live database role and status.
"""

from __future__ import annotations

from typing import Dict, Tuple

from app.core.dependencies import CurrentUser
from app.schemas.auth import AssignedPodResponse, AuthMeResponse, PodAssignmentResponse
from app.services.account_repository import AccountRepository

_OWN_PROFILE = ("view_own_profile", "edit_own_profile")

ROLE_PERMISSIONS: Dict[str, Tuple[str, ...]] = {
    "admin": _OWN_PROFILE + (
        "view_admin_dashboard",
        "manage_users",
        "review_applications",
        "decide_applications",
        "manage_pods",
        "manage_projects",
        "manage_outputs",
        "manage_people",
        "view_audit_logs",
    ),
    "faculty": _OWN_PROFILE + (
        "view_assigned_pods",
        "review_scoped_applications",
        "supervise_assigned_projects",
        "publish_assigned_outputs",
    ),
    "pod_lead": _OWN_PROFILE + (
        "view_assigned_pods",
        "review_scoped_applications",
        "propose_projects",
        "create_output_draft",
    ),
    "scholar": _OWN_PROFILE + (
        "view_assigned_pods",
        "submit_project_deliverables",
        "create_output_draft",
    ),
    "student": _OWN_PROFILE + ("view_own_applications",),
}

PENDING_PERMISSIONS: Tuple[str, ...] = ("view_own_profile",)

POD_SCOPE = {
    "admin": "global",
    "faculty": "assigned",
    "pod_lead": "assigned",
    "scholar": "assigned",
    "student": "none",
}


def build_me_response(user: CurrentUser, repository: AccountRepository) -> AuthMeResponse:
    account = user.account
    is_active = account.account_status == "active"

    pods = []
    # Pod assignments are only loaded for active, directory-linked accounts in
    # a pod-scoped role. The role <-> assignment_role mapping is still PENDING
    # CONFIRMATION, so these are reported as assignments, not grants.
    if is_active and account.person_id is not None and POD_SCOPE[user.role] == "assigned":
        pods = [
            PodAssignmentResponse(
                pod_id=p.pod_id,
                pod_badge=p.pod_badge,
                pod_name=p.pod_name,
                assignment_role=p.assignment_role,
            )
            for p in repository.get_pod_assignments(account.person_id)
        ]

    # Institutional pod assignment (Phase 7B.4): shown to every ACTIVE role.
    # Role and status above still come only from PostgreSQL.
    assigned_pod = None
    if is_active:
        pod = repository.get_account_pod(account.account_id)
        if pod is not None:
            assigned_pod = AssignedPodResponse(pod_id=pod.pod_id, pod_badge=pod.pod_badge, pod_name=pod.pod_name)

    return AuthMeResponse(
        user_id=account.account_id,
        person_id=account.person_id,
        full_name=account.full_name,
        email=account.email,
        usn_or_employee_id=account.usn_or_employee_id,
        department=account.department,
        account_category=account.account_category,
        account_status=account.account_status,
        role=user.role,
        pod_scope=POD_SCOPE[user.role] if is_active else "none",
        pods=pods,
        assigned_pod=assigned_pod,
        permissions=list(ROLE_PERMISSIONS[user.role] if is_active else PENDING_PERMISSIONS),
    )
