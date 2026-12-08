"""Admin User Management + basic pod assignment (Member 2 - Phase 7B.4).

Admin-only. No delete endpoints for accounts (DELETE .../pod only removes a
pod assignment).
"""

from typing import Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, Query, Response

from app.core.dependencies import CurrentUser
from app.core.permissions import require_platform_admin
from app.routers.admin_common import HANDLED, no_store, translate
from app.schemas.admin_users import (
    USER_SEARCH_PATTERN,
    AccountStatus,
    CanonicalRole,
    PodAssignmentResponse,
    PodAssignRequest,
    PodListResponse,
    RoleUpdateRequest,
    RoleUpdateResponse,
    StatusUpdateRequest,
    StatusUpdateResponse,
    UserDetail,
    UserListResponse,
    UserPodResponse,
    UserSort,
)
from app.schemas.auth import ErrorResponse
from app.services import user_admin_service as service
from app.services.user_admin_repository import SupabaseUserAdminRepository, UserAdminRepository, UserListQuery

_RESPONSES = {c: {"model": ErrorResponse} for c in (401, 403, 404, 409, 422, 503)}
router = APIRouter(prefix="/api/v1/admin/users", tags=["Admin Users"], responses=_RESPONSES)
pods_router = APIRouter(prefix="/api/v1/admin/pods", tags=["Admin Pods"], responses=_RESPONSES)


def get_user_admin_repository() -> UserAdminRepository:
    from app.database.connection import get_supabase_admin_client
    return SupabaseUserAdminRepository(get_supabase_admin_client)


def _run(response: Response, fn):
    no_store(response)
    try:
        return fn()
    except HANDLED as exc:
        raise translate(exc) from exc


@router.get("", response_model=UserListResponse)
def list_users(
    response: Response,
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(20, ge=1, le=100),
    search: Optional[str] = Query(None, pattern=USER_SEARCH_PATTERN),
    role: Optional[CanonicalRole] = Query(None),
    status_filter: Optional[AccountStatus] = Query(None, alias="status"),
    pod_id: Optional[UUID] = Query(None),
    sort: UserSort = Query("name_asc"),
    summary: bool = Query(False),
    user: CurrentUser = Depends(require_platform_admin),
    repo: UserAdminRepository = Depends(get_user_admin_repository),
) -> UserListResponse:
    query = UserListQuery(page=page, page_size=page_size, search=(search.strip() or None) if search else None,
                          role=role, status=status_filter, pod_id=pod_id, sort=sort)
    return _run(response, lambda: service.list_users(repo, user, query, summary))


@router.get("/{user_id}", response_model=UserDetail)
def get_user(user_id: UUID, response: Response, user: CurrentUser = Depends(require_platform_admin),
             repo: UserAdminRepository = Depends(get_user_admin_repository)) -> UserDetail:
    return _run(response, lambda: service.get_user(repo, user, user_id))


@router.patch("/{user_id}/role", response_model=RoleUpdateResponse)
def update_role(user_id: UUID, body: RoleUpdateRequest, response: Response,
                idempotency_key: Optional[UUID] = Header(None, alias="Idempotency-Key"),
                user: CurrentUser = Depends(require_platform_admin),
                repo: UserAdminRepository = Depends(get_user_admin_repository)) -> RoleUpdateResponse:
    return _run(response, lambda: service.set_role(repo, user, user_id, body, idempotency_key or uuid4(),
                                                   uuid4().hex))


@router.patch("/{user_id}/status", response_model=StatusUpdateResponse)
def update_status(user_id: UUID, body: StatusUpdateRequest, response: Response,
                  idempotency_key: Optional[UUID] = Header(None, alias="Idempotency-Key"),
                  user: CurrentUser = Depends(require_platform_admin),
                  repo: UserAdminRepository = Depends(get_user_admin_repository)) -> StatusUpdateResponse:
    return _run(response, lambda: service.set_status(repo, user, user_id, body, idempotency_key or uuid4(),
                                                     uuid4().hex))


@router.get("/{user_id}/pod", response_model=UserPodResponse)
def get_user_pod(user_id: UUID, response: Response, user: CurrentUser = Depends(require_platform_admin),
                 repo: UserAdminRepository = Depends(get_user_admin_repository)) -> UserPodResponse:
    return _run(response, lambda: service.get_user_pod(repo, user, user_id))


@router.put("/{user_id}/pod", response_model=PodAssignmentResponse)
def assign_pod(user_id: UUID, body: PodAssignRequest, response: Response,
               idempotency_key: Optional[UUID] = Header(None, alias="Idempotency-Key"),
               user: CurrentUser = Depends(require_platform_admin),
               repo: UserAdminRepository = Depends(get_user_admin_repository)) -> PodAssignmentResponse:
    return _run(response, lambda: service.set_pod(repo, user, user_id, body.pod_id, idempotency_key or uuid4(),
                                                  uuid4().hex))


@router.delete("/{user_id}/pod", response_model=PodAssignmentResponse)
def remove_pod(user_id: UUID, response: Response,
               idempotency_key: Optional[UUID] = Header(None, alias="Idempotency-Key"),
               user: CurrentUser = Depends(require_platform_admin),
               repo: UserAdminRepository = Depends(get_user_admin_repository)) -> PodAssignmentResponse:
    return _run(response, lambda: service.set_pod(repo, user, user_id, None, idempotency_key or uuid4(),
                                                  uuid4().hex))


@pods_router.get("", response_model=PodListResponse)
def list_pods(response: Response, user: CurrentUser = Depends(require_platform_admin),
              repo: UserAdminRepository = Depends(get_user_admin_repository)) -> PodListResponse:
    return _run(response, lambda: service.list_pods(repo, user))
