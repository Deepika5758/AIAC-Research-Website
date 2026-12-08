"""
Reusable FastAPI authentication & authorization dependencies (Phase 7B.2).

Pipeline (each step depends on the previous one):

    require_authenticated_user   verified Bearer JWT          -> 401 on failure
      get_current_account        live user_accounts lookup     -> 403 / 503
        get_current_user         status in {pending, active}   -> 403
                                 exactly one canonical role    -> 403
          require_active_account status == active              -> 403
            require_roles(...)   role in allowed set           -> 403
              require_admin      role == admin                 -> 403

Nothing here trusts role headers, client-supplied user IDs, frontend role
selectors or token metadata (app_metadata / user_metadata): the canonical role
and account status always come from the authoritative account repository.

Error responses use the structured envelope {"code": ..., "message": ...}
and never include database or configuration internals.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from functools import lru_cache
from typing import Callable, Optional

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.config import settings
from app.core.security import (
    AuthConfigurationError,
    AuthIdentity,
    KeySourceUnavailableError,
    SupabaseJWTVerifier,
    TokenVerificationError,
    build_jwt_config,
)
from app.services.account_repository import (
    ACCOUNT_STATUSES,
    CANONICAL_ROLES,
    AccountLookupError,
    AccountRecord,
    AccountRepository,
    SupabaseAccountRepository,
)

logger = logging.getLogger("aiac.auth")

_bearer_scheme = HTTPBearer(auto_error=False, description="Supabase access token")


@dataclass(frozen=True)
class CurrentUser:
    identity: AuthIdentity
    account: AccountRecord
    role: str


# ------------------------------------------------------------------------------
# Error helpers
# ------------------------------------------------------------------------------

def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail={
            "code": "INVALID_TOKEN",
            "message": "Authentication credentials are missing or invalid.",
        },
        headers={"WWW-Authenticate": "Bearer"},
    )


def _forbidden(code: str, message: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail={"code": code, "message": message},
    )


def _unavailable() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail={
            "code": "AUTH_UNAVAILABLE",
            "message": "Authentication service is temporarily unavailable.",
        },
    )


# ------------------------------------------------------------------------------
# Injectable providers (overridden only in tests via app.dependency_overrides)
# ------------------------------------------------------------------------------

@lru_cache(maxsize=1)
def _build_verifier() -> SupabaseJWTVerifier:
    # Exceptions are not cached by lru_cache, so a fixed configuration is
    # picked up on the next request after a restart.
    return SupabaseJWTVerifier(build_jwt_config(settings))


def get_jwt_verifier() -> SupabaseJWTVerifier:
    try:
        return _build_verifier()
    except AuthConfigurationError as exc:
        logger.error("JWT verification is not configured: %s", exc)
        raise _unavailable() from exc


def get_account_repository() -> AccountRepository:
    # Imported lazily so the module never initialises a client at import time.
    from app.database.connection import get_supabase_admin_client

    return SupabaseAccountRepository(get_supabase_admin_client)


# ------------------------------------------------------------------------------
# Dependencies
# ------------------------------------------------------------------------------

def require_authenticated_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(_bearer_scheme),
    verifier: SupabaseJWTVerifier = Depends(get_jwt_verifier),
) -> AuthIdentity:
    """Verify the Bearer token and return the Supabase Auth identity."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise _unauthorized()
    try:
        return verifier.verify(credentials.credentials)
    except TokenVerificationError as exc:
        raise _unauthorized() from exc
    except (KeySourceUnavailableError, AuthConfigurationError) as exc:
        raise _unavailable() from exc


def get_current_account(
    identity: AuthIdentity = Depends(require_authenticated_user),
    repository: AccountRepository = Depends(get_account_repository),
) -> AccountRecord:
    """Load the institutional account for the verified identity (no auto-create)."""
    try:
        account = repository.get_account_by_auth_user_id(identity.auth_user_id)
    except AccountLookupError as exc:
        raise _unavailable() from exc
    except Exception as exc:  # defensive: never leak unexpected internals
        logger.error("Unexpected account lookup failure: %s", type(exc).__name__)
        raise _unavailable() from exc

    if account is None:
        logger.info("Authenticated identity has no institutional account.")
        raise _forbidden(
            "ACCOUNT_PROVISIONING_REQUIRED",
            "No institutional account is provisioned for this identity.",
        )
    if account.auth_user_id != identity.auth_user_id:
        logger.error("Integrity error: account does not match verified identity.")
        raise _unavailable()
    return account


def _resolve_canonical_role(account: AccountRecord) -> str:
    roles = account.roles
    if len(roles) != 1 or roles[0] not in CANONICAL_ROLES:
        if len(roles) > 1:
            logger.error("Integrity error: account has %d role rows.", len(roles))
        raise _forbidden("ROLE_NOT_ASSIGNED", "No valid application role is assigned.")
    return roles[0]


def get_current_user(
    identity: AuthIdentity = Depends(require_authenticated_user),
    account: AccountRecord = Depends(get_current_account),
) -> CurrentUser:
    """Authenticated user whose account is pending or active with a valid role.

    Used by GET /api/v1/auth/me, which per the Phase 7A contract shows a
    minimal profile to pending accounts. Operational routes must use
    require_active_account or stricter.
    """
    if account.account_status not in ACCOUNT_STATUSES:
        logger.error("Unknown account status value encountered.")
        raise _forbidden("ACCOUNT_NOT_ELIGIBLE", "Account is not eligible for access.")
    if account.account_status in ("inactive", "suspended"):
        raise _forbidden("ACCOUNT_DISABLED", "Account is inactive or suspended.")
    role = _resolve_canonical_role(account)
    return CurrentUser(identity=identity, account=account, role=role)


def require_active_account(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    """Authenticated user with an ACTIVE account and a valid canonical role."""
    if user.account.account_status != "active":
        raise _forbidden("ACCOUNT_PENDING", "Account is pending administrator approval.")
    return user


def require_roles(*allowed_roles: str) -> Callable[..., CurrentUser]:
    """Dependency factory: active account whose canonical role is allowed."""
    if not allowed_roles:
        raise ValueError("require_roles needs at least one role.")
    unknown = [r for r in allowed_roles if r not in CANONICAL_ROLES]
    if unknown:
        raise ValueError(f"Unknown roles: {unknown}")
    allowed = frozenset(allowed_roles)

    def _dependency(user: CurrentUser = Depends(require_active_account)) -> CurrentUser:
        if user.role not in allowed:
            raise _forbidden("INSUFFICIENT_ROLE", "Insufficient role permissions.")
        return user

    _dependency.__name__ = f"require_roles_{'_'.join(sorted(allowed))}"
    return _dependency


require_admin = require_roles("admin")
