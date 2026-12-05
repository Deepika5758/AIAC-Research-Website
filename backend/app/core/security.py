"""
Authentication and authorization helpers reusing Supabase Auth.
Enforces the same server-managed `app_metadata.role` policy defined in RLS.
"""

import logging
from dataclasses import dataclass
from typing import Optional

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.database.connection import get_supabase_client

logger = logging.getLogger("aiac.security")

ALLOWED_ADMIN_ROLES = frozenset({"admin", "faculty"})
_bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    """Verified Supabase authenticated user context."""

    id: str
    email: Optional[str]
    role: str


def _extract_user_fields(user_response) -> tuple[Optional[str], Optional[str], dict]:
    """Extract (id, email, app_metadata) from a Supabase auth get_user response."""
    user = getattr(user_response, "user", None)
    if user is None and isinstance(user_response, dict):
        user = user_response.get("user") or user_response

    if user is None:
        return None, None, {}

    if isinstance(user, dict):
        return (
            user.get("id"),
            user.get("email"),
            user.get("app_metadata") or {},
        )

    return (
        getattr(user, "id", None),
        getattr(user, "email", None),
        getattr(user, "app_metadata", None) or {},
    )


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
) -> AuthenticatedUser:
    """
    Validate a Supabase Bearer JWT using the existing Supabase client.
    """
    if credentials is None or credentials.scheme.lower() != "bearer" or not credentials.credentials.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication credentials were not provided.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token = credentials.credentials.strip()

    try:
        client = get_supabase_client()
    except RuntimeError as exc:
        logger.error("Supabase auth client unavailable: %s", str(exc))
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication service is not configured.",
        ) from exc

    try:
        user_response = client.auth.get_user(token)
    except Exception as exc:
        logger.warning("Supabase token verification failed.")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc

    user_id, email, app_metadata = _extract_user_fields(user_response)
    if not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authentication token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    role = str(app_metadata.get("role", "")).strip().lower()
    return AuthenticatedUser(id=str(user_id), email=email, role=role)


def require_admin_or_faculty(
    current_user: AuthenticatedUser = Depends(get_current_user),
) -> AuthenticatedUser:
    """
    Restrict access to users with server-managed `app_metadata.role`
    set to `admin` or `faculty`.
    """
    if current_user.role not in ALLOWED_ADMIN_ROLES:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin or faculty permissions are required for this operation.",
        )

    return current_user
