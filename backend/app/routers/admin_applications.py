"""Admin Application Management router (Member 2 - Phase 7B.3 / 7B.4).

INITIAL RELEASE: every endpoint is Admin-only (app/core/permissions.py).

No delete endpoints exist: applications are never hard-deleted.
"""

import logging
from typing import Dict, FrozenSet, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Response, status

from app.core.config import settings
from app.core.dependencies import CurrentUser, get_account_repository
from app.core.permissions import require_application_reviewer, require_application_status_changer
from app.schemas.admin_applications import (
    INTAKE_CYCLE_PATTERN,
    SEARCH_PATTERN,
    ApplicationCategory,
    ApplicationDetail,
    ApplicationListResponse,
    ApplicationReviewRequest,
    ApplicationStatus,
    ApplicationStatusUpdateRequest,
    ReviewResponse,
    SortOption,
    StatusUpdateResponse,
)
from app.schemas.auth import ErrorResponse
from app.services import application_admin_service as service
from app.services.account_repository import AccountLookupError, AccountRepository
from app.services.application_admin_repository import (
    ApplicationAdminRepository,
    ApplicationConflict,
    ApplicationForbidden,
    ApplicationListQuery,
    ApplicationNotFound,
    ApplicationStoreError,
    ApplicationValidationError,
    SupabaseApplicationAdminRepository,
)
from app.services.pod_scope import PodScope, parse_scope_mapping, resolve_pod_scope

logger = logging.getLogger("aiac.admin_applications")

router = APIRouter(
    prefix="/api/v1/admin/applications",
    tags=["Admin Applications"],
    responses={
        401: {"model": ErrorResponse}, 403: {"model": ErrorResponse},
        404: {"model": ErrorResponse}, 409: {"model": ErrorResponse},
        503: {"model": ErrorResponse},
    },
)

# Admin-only while INITIAL_RELEASE_ADMIN_ONLY is True (server code constant).
require_reviewer = require_application_reviewer
require_status_changer = require_application_status_changer


# ------------------------------------------------------------------------------
# Injectable providers (tests override these via app.dependency_overrides)
# ------------------------------------------------------------------------------

def get_application_admin_repository() -> ApplicationAdminRepository:
    from app.database.connection import get_supabase_admin_client

    return SupabaseApplicationAdminRepository(get_supabase_admin_client)


def get_pod_scope_mapping() -> Dict[str, FrozenSet[str]]:
    return parse_scope_mapping(settings.POD_SCOPE_ASSIGNMENT_ROLES)


# ------------------------------------------------------------------------------
# Helpers
# ------------------------------------------------------------------------------

def _error(code: int, error_code: str, message: str) -> HTTPException:
    return HTTPException(status_code=code, detail={"code": error_code, "message": message})


_CONFLICT_MESSAGES = {
    "APPLICATION_FINALIZED": "The application already has a final decision.",
    "STALE_STATUS": "The application status changed; reload and try again.",
    "INVALID_TRANSITION": "This status change is not allowed from the current status.",
    "IDEMPOTENCY_KEY_REUSED": "The Idempotency-Key was already used for a different request.",
}


def _translate(exc: Exception) -> HTTPException:
    if isinstance(exc, ApplicationNotFound):
        return _error(status.HTTP_404_NOT_FOUND, "APPLICATION_NOT_FOUND", "Application not found.")
    if isinstance(exc, ApplicationForbidden):
        return _error(status.HTTP_403_FORBIDDEN, "APPLICATION_ACCESS_DENIED",
                      "You are not authorized to perform this action on this application.")
    if isinstance(exc, ApplicationConflict):
        return _error(status.HTTP_409_CONFLICT, exc.code,
                      _CONFLICT_MESSAGES.get(exc.code, "The request conflicts with the current state."))
    if isinstance(exc, ApplicationValidationError):
        return _error(status.HTTP_422_UNPROCESSABLE_ENTITY, exc.code, "The request is invalid.")
    return _error(status.HTTP_503_SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE",
                  "Application management is temporarily unavailable.")


_HANDLED = (ApplicationNotFound, ApplicationForbidden, ApplicationConflict,
            ApplicationValidationError, ApplicationStoreError, AccountLookupError)


def _scope(user: CurrentUser, account_repo: AccountRepository,
           mapping: Dict[str, FrozenSet[str]]) -> PodScope:
    return resolve_pod_scope(user, account_repo, mapping)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


# ------------------------------------------------------------------------------
# Endpoints
# ------------------------------------------------------------------------------

@router.get("", response_model=ApplicationListResponse)
def list_applications(
    response: Response,
    page: int = Query(1, ge=1, le=10000),
    page_size: int = Query(20, ge=1, le=100),
    status_filter: Optional[ApplicationStatus] = Query(None, alias="status"),
    category: Optional[ApplicationCategory] = Query(None),
    intake_cycle: Optional[str] = Query(None, pattern=INTAKE_CYCLE_PATTERN),
    pod_id: Optional[UUID] = Query(None),
    search: Optional[str] = Query(None, pattern=SEARCH_PATTERN),
    sort: SortOption = Query("date_desc"),
    user: CurrentUser = Depends(require_reviewer),
    repo: ApplicationAdminRepository = Depends(get_application_admin_repository),
    account_repo: AccountRepository = Depends(get_account_repository),
    mapping: Dict[str, FrozenSet[str]] = Depends(get_pod_scope_mapping),
) -> ApplicationListResponse:
    _no_store(response)
    query = ApplicationListQuery(
        page=page, page_size=page_size, status=status_filter, category=category,
        intake_cycle=intake_cycle.strip() if intake_cycle else None, pod_id=pod_id,
        search=(search.strip() or None) if search else None, sort=sort,
    )
    try:
        return service.list_applications(repo, query, _scope(user, account_repo, mapping))
    except _HANDLED as exc:
        raise _translate(exc) from exc


@router.get("/{application_id}", response_model=ApplicationDetail)
def get_application(
    application_id: UUID,
    response: Response,
    user: CurrentUser = Depends(require_reviewer),
    repo: ApplicationAdminRepository = Depends(get_application_admin_repository),
    account_repo: AccountRepository = Depends(get_account_repository),
    mapping: Dict[str, FrozenSet[str]] = Depends(get_pod_scope_mapping),
) -> ApplicationDetail:
    _no_store(response)
    try:
        return service.get_application_detail(repo, application_id, _scope(user, account_repo, mapping))
    except _HANDLED as exc:
        raise _translate(exc) from exc


@router.post("/{application_id}/review", response_model=ReviewResponse)
def review_application(
    application_id: UUID,
    body: ApplicationReviewRequest,
    response: Response,
    idempotency_key: Optional[UUID] = Header(None, alias="Idempotency-Key"),
    user: CurrentUser = Depends(require_reviewer),
    repo: ApplicationAdminRepository = Depends(get_application_admin_repository),
    account_repo: AccountRepository = Depends(get_account_repository),
    mapping: Dict[str, FrozenSet[str]] = Depends(get_pod_scope_mapping),
) -> ReviewResponse:
    _no_store(response)
    try:
        return service.record_review(
            repo, user, application_id, body, _scope(user, account_repo, mapping),
            idempotency_key or uuid4(), uuid4().hex,
        )
    except _HANDLED as exc:
        raise _translate(exc) from exc


@router.patch("/{application_id}/status", response_model=StatusUpdateResponse)
def update_application_status(
    application_id: UUID,
    body: ApplicationStatusUpdateRequest,
    response: Response,
    idempotency_key: Optional[UUID] = Header(None, alias="Idempotency-Key"),
    user: CurrentUser = Depends(require_status_changer),
    repo: ApplicationAdminRepository = Depends(get_application_admin_repository),
    account_repo: AccountRepository = Depends(get_account_repository),
    mapping: Dict[str, FrozenSet[str]] = Depends(get_pod_scope_mapping),
) -> StatusUpdateResponse:
    _no_store(response)
    try:
        return service.set_status(
            repo, user, application_id, body, _scope(user, account_repo, mapping),
            idempotency_key or uuid4(), uuid4().hex,
        )
    except _HANDLED as exc:
        raise _translate(exc) from exc
