"""Authentication router (Member 2 - Phase 7B.2)."""

import logging
from typing import Any

from fastapi import APIRouter, Body, Depends, HTTPException, Response, status
from pydantic import ValidationError

from app.core.dependencies import (
    CurrentUser,
    _resolve_canonical_role,
    get_account_repository,
    get_current_user,
    require_active_account,
)
from app.schemas.auth import (
    SELF_EDITABLE_PROFILE_FIELDS,
    AuthMeResponse,
    ErrorResponse,
    ProfileUpdateRequest,
)
from app.services.account_repository import AccountLookupError, AccountRepository
from app.services.auth_service import build_me_response

logger = logging.getLogger("aiac.auth")

router = APIRouter(
    prefix="/api/v1/auth",
    tags=["Auth"],
)


@router.get(
    "/me",
    response_model=AuthMeResponse,
    responses={
        401: {"model": ErrorResponse, "description": "Missing or invalid token."},
        403: {"model": ErrorResponse, "description": "No eligible account or role."},
        503: {"model": ErrorResponse, "description": "Authorization service unavailable."},
    },
)
def get_me(
    response: Response,
    user: CurrentUser = Depends(get_current_user),
    repository: AccountRepository = Depends(get_account_repository),
) -> AuthMeResponse:
    """Return the caller's own institutional account, role and status."""
    response.headers["Cache-Control"] = "no-store"
    try:
        return build_me_response(user, repository)
    except AccountLookupError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "code": "AUTH_UNAVAILABLE",
                "message": "Authentication service is temporarily unavailable.",
            },
        ) from exc


def _error(code: int, error_code: str, message: str) -> HTTPException:
    return HTTPException(status_code=code, detail={"code": error_code, "message": message})


@router.patch(
    "/me",
    response_model=AuthMeResponse,
    responses={
        401: {"model": ErrorResponse, "description": "Missing or invalid token."},
        403: {"model": ErrorResponse, "description": "Account not active or not eligible."},
        422: {"model": ErrorResponse, "description": "Field not editable or value invalid."},
        503: {"model": ErrorResponse, "description": "Account service unavailable."},
    },
)
def update_me(
    response: Response,
    payload: Any = Body(...),
    user: CurrentUser = Depends(require_active_account),
    repository: AccountRepository = Depends(get_account_repository),
) -> AuthMeResponse:
    """Update the caller's OWN editable profile fields (department only).

    The target account comes solely from the verified access token (via
    require_active_account); any identity, role, status or other field in
    the body is rejected, never ignored silently.
    """
    response.headers["Cache-Control"] = "no-store"

    if not isinstance(payload, dict) or not payload:
        raise _error(422, "INVALID_PROFILE_UPDATE", "Request body must be a JSON object with editable fields.")
    if set(payload) - set(SELF_EDITABLE_PROFILE_FIELDS):
        raise _error(422, "PROFILE_FIELD_NOT_EDITABLE",
                     "Only these profile fields can be edited: " + ", ".join(SELF_EDITABLE_PROFILE_FIELDS) + ".")
    try:
        update = ProfileUpdateRequest.model_validate(payload)
    except ValidationError as exc:
        raise _error(422, "INVALID_PROFILE_VALUE",
                     "Department must be at most 120 characters of letters, digits, spaces "
                     "and . , & ( ) / ' -") from exc

    account = user.account
    try:
        updated = repository.update_own_department(account.account_id, account.auth_user_id, update.department)
        if not updated:
            raise _error(403, "ACCOUNT_NOT_ELIGIBLE", "Account is not eligible for profile updates.")
        refreshed = repository.get_account_by_auth_user_id(user.identity.auth_user_id)
        if refreshed is None or refreshed.account_status != "active":
            raise _error(403, "ACCOUNT_NOT_ELIGIBLE", "Account is not eligible for profile updates.")
        role = _resolve_canonical_role(refreshed)
        logger.info("Account updated own profile fields: %s", ",".join(sorted(payload)))
        return build_me_response(CurrentUser(identity=user.identity, account=refreshed, role=role), repository)
    except AccountLookupError as exc:
        raise _error(503, "AUTH_UNAVAILABLE", "Profile service is temporarily unavailable.") from exc
