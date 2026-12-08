"""
Backend-only boundary to the Supabase Auth ADMIN API (Phase 7B.4).

* Only the backend service-role client is used; nothing here is reachable
  from the frontend and no credential is ever logged or returned.
* Only real SDK admin methods are used (supabase_auth SyncGoTrueAdminAPI):
  create_user, list_users, get_user_by_id, invite_user_by_email, delete_user.
* No password is ever generated, set or returned. Users are created with an
  UNCONFIRMED email and can only finish sign-up through the invitation link.
* Each identity created for provisioning carries a server-only
  app_metadata marker `aiac_provisioning_request_id`. app_metadata is writable
  only with the service role, so the marker proves the identity's relationship
  to a provisioning request. An existing identity is NEVER adopted on email
  match alone.
* Invitation links/tokens are never requested (generate_link is not used),
  logged or stored. Only short error codes leave this module.

Tests inject an in-memory double; no real users or emails are created.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Callable, Optional, Protocol
from uuid import UUID

logger = logging.getLogger("aiac.auth_admin")

PROVISIONING_MARKER = "aiac_provisioning_request_id"
_MAX_LOOKUP_PAGES = 50
_PAGE_SIZE = 200


class AuthGatewayError(Exception):
    """Retryable / unknown Auth admin failure (network, 5xx, misconfiguration)."""

    def __init__(self, code: str = "AUTH_UNAVAILABLE"):
        super().__init__(code)
        self.code = code


class AuthEmailExists(AuthGatewayError):
    def __init__(self) -> None:
        super().__init__("AUTH_EMAIL_EXISTS")


@dataclass(frozen=True)
class AuthUser:
    id: UUID
    email: Optional[str]
    provisioning_marker: Optional[str]
    last_sign_in_at: Optional[datetime]


class AuthAdminGateway(Protocol):
    def create_user(self, email: str, provisioning_request_id: UUID) -> AuthUser: ...
    def find_user_by_email(self, email: str) -> Optional[AuthUser]: ...
    def get_user(self, user_id: UUID) -> Optional[AuthUser]: ...
    def invite_user(self, email: str, redirect_to: str) -> None: ...
    def delete_user(self, user_id: UUID) -> None: ...


def _to_auth_user(user: Any) -> AuthUser:
    meta = getattr(user, "app_metadata", None) or {}
    marker = meta.get(PROVISIONING_MARKER) if isinstance(meta, dict) else None
    return AuthUser(id=UUID(str(user.id)), email=(user.email or "").strip().lower() or None,
                    provisioning_marker=str(marker) if marker else None,
                    last_sign_in_at=getattr(user, "last_sign_in_at", None))


def _classify(exc: Exception) -> AuthGatewayError:
    code = str(getattr(exc, "code", "") or "").lower()
    status = getattr(exc, "status", None)
    if code in {"email_exists", "user_already_exists"} or status == 422 and "already" in str(exc).lower():
        return AuthEmailExists()
    if status == 429 or code in {"over_email_send_rate_limit", "over_request_rate_limit"}:
        return AuthGatewayError("AUTH_RATE_LIMITED")
    if code == "user_not_found" or status == 404:
        return AuthGatewayError("AUTH_USER_NOT_FOUND")
    return AuthGatewayError("AUTH_UNAVAILABLE")


class SupabaseAuthAdminGateway:
    """Uses the backend service-role client's `auth.admin` API only."""

    def __init__(self, client_factory: Callable[[], Any]) -> None:
        self._client_factory = client_factory

    def _admin(self):
        try:
            return self._client_factory().auth.admin
        except Exception as exc:
            logger.error("Auth admin client unavailable: %s", type(exc).__name__)
            raise AuthGatewayError("AUTH_NOT_CONFIGURED") from exc

    def _call(self, op: str, fn: Callable[[], Any]) -> Any:
        try:
            return fn()
        except Exception as exc:
            mapped = _classify(exc)
            # Type + short code only: never the email, the response body or any token.
            logger.warning("Auth admin %s failed: %s %s", op, type(exc).__name__, mapped.code)
            raise mapped from exc

    def create_user(self, email: str, provisioning_request_id: UUID) -> AuthUser:
        admin = self._admin()
        response = self._call("create_user", lambda: admin.create_user({
            "email": email,
            "email_confirm": False,
            "app_metadata": {PROVISIONING_MARKER: str(provisioning_request_id)},
        }))
        return _to_auth_user(response.user)

    def find_user_by_email(self, email: str) -> Optional[AuthUser]:
        admin = self._admin()
        target = email.strip().lower()
        for page in range(1, _MAX_LOOKUP_PAGES + 1):
            users = self._call("list_users", lambda: admin.list_users(page=page, per_page=_PAGE_SIZE)) or []
            for user in users:
                if (user.email or "").strip().lower() == target:
                    return _to_auth_user(user)
            if len(users) < _PAGE_SIZE:
                return None
        # Too many users to scan safely: never guess.
        raise AuthGatewayError("AUTH_LOOKUP_LIMIT")

    def get_user(self, user_id: UUID) -> Optional[AuthUser]:
        admin = self._admin()
        try:
            response = self._call("get_user", lambda: admin.get_user_by_id(str(user_id)))
        except AuthGatewayError as exc:
            if exc.code == "AUTH_USER_NOT_FOUND":
                return None
            raise
        return _to_auth_user(response.user) if response and response.user else None

    def invite_user(self, email: str, redirect_to: str) -> None:
        admin = self._admin()
        # The response (user object) is discarded; the invitation link is only
        # ever delivered by Supabase to the mailbox.
        self._call("invite_user_by_email",
                   lambda: admin.invite_user_by_email(email, {"redirect_to": redirect_to}))

    def delete_user(self, user_id: UUID) -> None:
        admin = self._admin()
        self._call("delete_user", lambda: admin.delete_user(str(user_id)))
