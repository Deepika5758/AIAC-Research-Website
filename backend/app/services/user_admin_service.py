"""
Admin User Management + basic pod assignment business logic (Phase 7B.4).

All operations are Admin-only (router dependency + this service + the SQL
functions, which re-check the actor under lock). Privilege rules enforced in
SQL and pre-checked here for clear errors:
  * the role API can never grant `admin` (bootstrap is out-of-band, audited);
  * an admin cannot change their own role or status;
  * the last ACTIVE admin can never be demoted, suspended or deactivated;
  * no deletion endpoint exists.
"""

from __future__ import annotations

from typing import Any, Dict, Optional
from uuid import UUID

from app.core.dependencies import CurrentUser
from app.schemas.admin_users import (
    AssignedPod,
    PodAssignmentResponse,
    PodListResponse,
    PodOption,
    RoleUpdateRequest,
    RoleUpdateResponse,
    StatusUpdateRequest,
    StatusUpdateResponse,
    UserDetail,
    UserListItem,
    UserListResponse,
    UserPodResponse,
    UserStatusSummary,
)
from app.services.account_repository import ACCOUNT_STATUSES
from app.services.admin_store import AdminConflict, AdminForbidden, AdminNotFound
from app.services.user_admin_repository import UserAdminRepository, UserListQuery, assigned_pod_of, role_of


def _require_admin(user: CurrentUser) -> None:
    if user.role != "admin" or user.account.account_status != "active":
        raise AdminForbidden("FORBIDDEN")


def _pod(row: Dict[str, Any]) -> Optional[AssignedPod]:
    data = assigned_pod_of(row)
    return AssignedPod(**data) if data else None


def _item(row: Dict[str, Any]) -> Dict[str, Any]:
    return dict(user_id=row["id"], full_name=row["full_name"], email=row["email"],
                usn_or_employee_id=row.get("usn_or_employee_id"), department=row.get("department"),
                account_category=row.get("account_category"), account_status=row["account_status"],
                role=role_of(row), assigned_pod=_pod(row), created_at=row.get("created_at"))


def list_users(repo: UserAdminRepository, user: CurrentUser, query: UserListQuery,
               include_summary: bool) -> UserListResponse:
    _require_admin(user)
    rows, total = repo.list_users(query)
    summary = None
    if include_summary:
        counts = repo.status_counts()
        summary = UserStatusSummary(total=sum(counts.get(s, 0) for s in ACCOUNT_STATUSES),
                                    **{s: counts.get(s, 0) for s in ACCOUNT_STATUSES})
    return UserListResponse(items=[UserListItem(**_item(r)) for r in rows], total=total,
                            page=query.page, page_size=query.page_size, summary=summary)


def _get_row(repo: UserAdminRepository, user_id: UUID) -> Dict[str, Any]:
    row = repo.get_user(user_id)
    if row is None:
        raise AdminNotFound("ACCOUNT_NOT_FOUND")
    return row


def get_user(repo: UserAdminRepository, user: CurrentUser, user_id: UUID) -> UserDetail:
    _require_admin(user)
    row = _get_row(repo, user_id)
    return UserDetail(**_item(row), activated_at=row.get("activated_at"), updated_at=row.get("updated_at"),
                      linked_directory_profile=row.get("person_id") is not None)


def get_user_pod(repo: UserAdminRepository, user: CurrentUser, user_id: UUID) -> UserPodResponse:
    _require_admin(user)
    return UserPodResponse(user_id=user_id, assigned_pod=_pod(_get_row(repo, user_id)))


def _no_self(user: CurrentUser, user_id: UUID) -> None:
    if user.account.account_id == user_id:
        raise AdminConflict("SELF_MODIFICATION_NOT_ALLOWED")


def set_role(repo: UserAdminRepository, user: CurrentUser, user_id: UUID, body: RoleUpdateRequest,
             idempotency_key: UUID, request_id: str) -> RoleUpdateResponse:
    _require_admin(user)
    _no_self(user, user_id)
    result = repo.set_role(actor_account_id=user.account.account_id, user_id=user_id, role=body.role,
                           reason=body.reason, idempotency_key=idempotency_key, request_id=request_id)
    return RoleUpdateResponse(message="Role updated.", user_id=result["user_id"], role=result["role"],
                              previous_role=result.get("previous_role"), replayed=bool(result.get("replayed")))


def set_status(repo: UserAdminRepository, user: CurrentUser, user_id: UUID, body: StatusUpdateRequest,
               idempotency_key: UUID, request_id: str) -> StatusUpdateResponse:
    _require_admin(user)
    _no_self(user, user_id)
    if body.status in ("suspended", "inactive") and not body.reason:
        from app.services.admin_store import AdminValidationError
        raise AdminValidationError("REASON_REQUIRED")
    result = repo.set_status(actor_account_id=user.account.account_id, user_id=user_id, status=body.status,
                             reason=body.reason, idempotency_key=idempotency_key, request_id=request_id)
    return StatusUpdateResponse(message="Account status updated.", user_id=result["user_id"],
                                account_status=result["account_status"],
                                previous_status=result.get("previous_status"),
                                replayed=bool(result.get("replayed")))


def list_pods(repo: UserAdminRepository, user: CurrentUser) -> PodListResponse:
    _require_admin(user)
    return PodListResponse(items=[PodOption(pod_id=p["id"], badge=p["badge"], name=p["name"],
                                            number=p.get("number")) for p in repo.list_pods()])


def set_pod(repo: UserAdminRepository, user: CurrentUser, user_id: UUID, pod_id: Optional[UUID],
            idempotency_key: UUID, request_id: str) -> PodAssignmentResponse:
    _require_admin(user)
    result = repo.set_pod(actor_account_id=user.account.account_id, user_id=user_id, pod_id=pod_id,
                          idempotency_key=idempotency_key, request_id=request_id)
    assigned = None
    if result.get("pod_id"):
        row = repo.get_user(user_id)
        assigned = _pod(row) if row else None
    return PodAssignmentResponse(
        message="Pod assignment updated." if pod_id else "Pod assignment removed.",
        user_id=result["user_id"], pod_id=result.get("pod_id"), previous_pod_id=result.get("previous_pod_id"),
        assigned_pod=assigned, replayed=bool(result.get("replayed")))
