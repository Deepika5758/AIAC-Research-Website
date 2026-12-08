"""
Persistence for account provisioning (Phase 7B.4): one RPC per step, each a
single transaction in proposed migration 002 section 8 with a lease token
(fencing) so concurrent or stale attempts cannot interleave.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, Optional, Protocol
from uuid import UUID

from app.services.admin_store import StoreUnavailable, call_rpc, get_client, logger

# Safe read columns: never lease_token.
_STATUS_COLUMNS = ("id, application_id, status, requested_role, account_id, invitation_status, "
                   "invitation_attempt_count, invitation_sent_at, attempt_count, max_attempts, "
                   "last_error_code, created_at, updated_at")


class ProvisioningRepository(Protocol):
    def begin(self, *, actor_account_id: UUID, application_id: UUID, role: str) -> Dict[str, Any]: ...
    def record_identity(self, *, actor_account_id: UUID, request_id: UUID, lease_token: UUID,
                        auth_user_id: UUID, reconciled: bool) -> Dict[str, Any]: ...
    def complete(self, *, actor_account_id: UUID, request_id: UUID, lease_token: UUID) -> Dict[str, Any]: ...
    def record_outcome(self, *, actor_account_id: UUID, request_id: UUID, lease_token: UUID,
                       outcome: str, error_code: Optional[str], release: bool) -> Dict[str, Any]: ...
    def get_status(self, application_id: UUID) -> Optional[Dict[str, Any]]: ...


class SupabaseProvisioningRepository:

    def __init__(self, client_factory: Callable[[], Any]) -> None:
        self._client_factory = client_factory

    def _rpc(self, fn: str, params: Dict[str, Any]) -> Dict[str, Any]:
        return call_rpc(self._client_factory, fn, params, "request_id")

    def begin(self, *, actor_account_id, application_id, role):
        return self._rpc("admin_begin_provisioning", {
            "p_actor_account_id": str(actor_account_id), "p_application_id": str(application_id),
            "p_role": role, "p_lease_seconds": 120})

    def record_identity(self, *, actor_account_id, request_id, lease_token, auth_user_id, reconciled):
        return self._rpc("admin_record_provisioning_identity", {
            "p_actor_account_id": str(actor_account_id), "p_request_id": str(request_id),
            "p_lease_token": str(lease_token), "p_auth_user_id": str(auth_user_id),
            "p_reconciled": bool(reconciled)})

    def complete(self, *, actor_account_id, request_id, lease_token):
        return self._rpc("admin_complete_provisioning", {
            "p_actor_account_id": str(actor_account_id), "p_request_id": str(request_id),
            "p_lease_token": str(lease_token)})

    def record_outcome(self, *, actor_account_id, request_id, lease_token, outcome, error_code, release):
        return self._rpc("admin_record_provisioning_outcome", {
            "p_actor_account_id": str(actor_account_id), "p_request_id": str(request_id),
            "p_lease_token": str(lease_token), "p_outcome": outcome,
            "p_error_code": error_code, "p_release": bool(release)})

    def get_status(self, application_id):
        client = get_client(self._client_factory, "provisioning")
        try:
            rows = (client.table("account_provisioning_requests").select(_STATUS_COLUMNS)
                    .eq("application_id", str(application_id)).limit(1).execute()).data or []
        except Exception as exc:
            logger.error("Provisioning status lookup failed: %s", type(exc).__name__)
            raise StoreUnavailable() from exc
        return rows[0] if rows else None
