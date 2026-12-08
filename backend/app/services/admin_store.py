"""
Shared helpers for Phase 7B.4 admin stores (provisioning, users, pods).

Every mutation is ONE PostgREST RPC call to a PL/pgSQL function in proposed
migration 002 section 8, so state change + audit row commit atomically.
Functions raise SQLSTATE AC403/AC404/AC409/AC422 with a fixed code as the
message; anything else is reported as StoreUnavailable (503) without
surfacing raw database text.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Dict, FrozenSet, Optional

logger = logging.getLogger("aiac.admin_store")


class AdminStoreError(Exception):
    status_code = 503

    def __init__(self, code: str = "SERVICE_UNAVAILABLE"):
        super().__init__(code)
        self.code = code


class StoreUnavailable(AdminStoreError):
    status_code = 503


class AdminForbidden(AdminStoreError):
    status_code = 403


class AdminNotFound(AdminStoreError):
    status_code = 404


class AdminConflict(AdminStoreError):
    status_code = 409


class AdminValidationError(AdminStoreError):
    status_code = 422


KNOWN_CODES: Dict[str, FrozenSet[str]] = {
    "AC403": frozenset({"FORBIDDEN", "ADMIN_ASSIGNMENT_NOT_PERMITTED"}),
    "AC404": frozenset({"APPLICATION_NOT_FOUND", "PROVISIONING_NOT_FOUND", "ACCOUNT_NOT_FOUND"}),
    "AC409": frozenset({
        "APPLICATION_NOT_APPROVED", "ACCOUNT_ALREADY_EXISTS", "PROVISIONING_IN_PROGRESS",
        "PROVISIONING_ROLE_MISMATCH", "PROVISIONING_REQUIRES_REVIEW", "PROVISIONING_ATTEMPTS_EXHAUSTED",
        "PROVISIONING_LEASE_LOST", "INVALID_PROVISIONING_STATE", "AUTH_IDENTITY_IN_USE",
        "APPLICATION_NOT_PROVISIONABLE", "AUTH_IDENTITY_MISSING", "COMPENSATION_NOT_ALLOWED",
        "ROLE_UNCHANGED", "SELF_MODIFICATION_NOT_ALLOWED", "LAST_ACTIVE_ADMIN",
        "INVALID_STATUS_TRANSITION", "IDEMPOTENCY_KEY_REUSED", "POD_ALREADY_ASSIGNED",
        "NO_POD_ASSIGNMENT",
    }),
    "AC422": frozenset({
        "INVALID_PROVISIONING_ROLE", "INVALID_ERROR_CODE", "INVALID_OUTCOME", "INVALID_ROLE",
        "INVALID_REASON", "INVALID_ACCOUNT_STATUS", "REASON_REQUIRED", "INVALID_POD",
        "IDEMPOTENCY_KEY_REQUIRED",
    }),
}
_DEFAULTS = {"AC403": ("FORBIDDEN", AdminForbidden), "AC404": ("NOT_FOUND", AdminNotFound),
             "AC409": ("CONFLICT", AdminConflict), "AC422": ("VALIDATION_FAILED", AdminValidationError)}


def map_rpc_error(code: Optional[str], message: Optional[str]) -> AdminStoreError:
    if code in _DEFAULTS:
        default, cls = _DEFAULTS[code]
        return cls(message if message in KNOWN_CODES[code] else default)
    return StoreUnavailable()


def get_client(client_factory: Callable[[], Any], what: str):
    try:
        return client_factory()
    except Exception as exc:
        logger.error("%s store client unavailable: %s", what, type(exc).__name__)
        raise StoreUnavailable() from exc


def call_rpc(client_factory: Callable[[], Any], function: str, params: Dict[str, Any],
             required_key: str) -> Dict[str, Any]:
    client = get_client(client_factory, function)
    try:
        data = client.rpc(function, params).execute().data
    except Exception as exc:
        code = getattr(exc, "code", None)
        mapped = map_rpc_error(code, getattr(exc, "message", None))
        if isinstance(mapped, StoreUnavailable):
            logger.error("RPC %s failed: %s %s", function, type(exc).__name__, code)
        raise mapped from exc
    if isinstance(data, list):
        data = data[0] if data else None
    if not isinstance(data, dict) or required_key not in data:
        logger.error("RPC %s returned an unexpected payload.", function)
        raise StoreUnavailable()
    return data
