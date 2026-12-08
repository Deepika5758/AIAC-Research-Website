"""Authentication router (Member 2 - Phase 7B.2)."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Response, status

from app.core.dependencies import CurrentUser, get_account_repository, get_current_user
from app.schemas.auth import AuthMeResponse, ErrorResponse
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
