"""
Data access for Admin User Management and basic pod assignment (Phase 7B.4).

Reads: read-only PostgREST queries (service-role client, backend only).
Mutations: ONE RPC each (migration 002 section 8) -> state + audit atomic.

Pod assignment uses ONLY the private `account_pod_assignments` table, which
references Member 1's existing `pods`. It never reads or writes `people` or
`person_pods`, so applicant data is never published to the public directory.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Protocol, Tuple
from uuid import UUID

from app.services.account_repository import ACCOUNT_STATUSES
from app.services.admin_store import StoreUnavailable, call_rpc, get_client, logger

# Explicit FK hints: account_roles / account_pod_assignments each reference
# user_accounts twice (owner + assigned_by), so a bare embed is ambiguous.
ROLE_EMBED = "account_roles!account_roles_account_id_fkey"
POD_EMBED = "account_pod_assignments!account_pod_assignments_account_id_fkey"
_BASE_COLUMNS = ("id, full_name, email, usn_or_employee_id, department, account_category, "
                 "account_status, created_at")
DETAIL_EXTRA = ", activated_at, updated_at, person_id"
POD_COLUMNS = f"{POD_EMBED}(pod_id, assigned_at, pods(badge, name))"
USER_SEARCH_COLUMNS = ("full_name", "email", "usn_or_employee_id")
USER_SORTS: Dict[str, Tuple[Tuple[str, bool], ...]] = {
    "name_asc": (("full_name", False), ("id", False)),
    "name_desc": (("full_name", True), ("id", False)),
    "created_desc": (("created_at", True), ("id", False)),
    "created_asc": (("created_at", False), ("id", False)),
    "email_asc": (("email", False), ("id", False)),
}


@dataclass(frozen=True)
class UserListQuery:
    page: int = 1
    page_size: int = 20
    search: Optional[str] = None
    role: Optional[str] = None
    status: Optional[str] = None
    pod_id: Optional[UUID] = None
    sort: str = "name_asc"


class UserAdminRepository(Protocol):
    def list_users(self, query: UserListQuery) -> Tuple[List[Dict[str, Any]], int]: ...
    def status_counts(self) -> Dict[str, int]: ...
    def get_user(self, user_id: UUID) -> Optional[Dict[str, Any]]: ...
    def list_pods(self) -> List[Dict[str, Any]]: ...
    def set_role(self, *, actor_account_id: UUID, user_id: UUID, role: str, reason: Optional[str],
                 idempotency_key: UUID, request_id: str) -> Dict[str, Any]: ...
    def set_status(self, *, actor_account_id: UUID, user_id: UUID, status: str, reason: Optional[str],
                   idempotency_key: UUID, request_id: str) -> Dict[str, Any]: ...
    def set_pod(self, *, actor_account_id: UUID, user_id: UUID, pod_id: Optional[UUID],
                idempotency_key: UUID, request_id: str) -> Dict[str, Any]: ...


class SupabaseUserAdminRepository:

    def __init__(self, client_factory: Callable[[], Any]) -> None:
        self._client_factory = client_factory

    def _read(self, what: str, fn):
        client = get_client(self._client_factory, "user admin")
        try:
            return fn(client)
        except Exception as exc:
            logger.error("User admin %s failed: %s", what, type(exc).__name__)
            raise StoreUnavailable() from exc

    def list_users(self, query: UserListQuery):
        def run(client):
            role_embed = f"{ROLE_EMBED}!inner(role)" if query.role else f"{ROLE_EMBED}(role)"
            pod_embed = POD_COLUMNS.replace(POD_EMBED, POD_EMBED + "!inner") if query.pod_id else POD_COLUMNS
            builder = client.table("user_accounts").select(
                f"{_BASE_COLUMNS}, {role_embed}, {pod_embed}", count="exact")
            if query.role:
                builder = builder.eq("account_roles.role", query.role)
            if query.pod_id:
                builder = builder.eq("account_pod_assignments.pod_id", str(query.pod_id))
            if query.status:
                builder = builder.eq("account_status", query.status)
            if query.search:
                # Restricted to [A-Za-z0-9 @._+-] by the API schema: no filter injection.
                builder = builder.or_(",".join(f"{c}.ilike.*{query.search}*" for c in USER_SEARCH_COLUMNS))
            for column, desc in USER_SORTS[query.sort]:
                builder = builder.order(column, desc=desc)
            start = (query.page - 1) * query.page_size
            response = builder.range(start, start + query.page_size - 1).execute()
            return list(response.data or []), int(response.count or 0)
        return self._read("listing", run)

    def status_counts(self):
        def run(client):
            return {s: int(client.table("user_accounts").select("id", count="exact", head=True)
                           .eq("account_status", s).execute().count or 0) for s in ACCOUNT_STATUSES}
        return self._read("counts", run)

    def get_user(self, user_id: UUID):
        def run(client):
            rows = (client.table("user_accounts")
                    .select(f"{_BASE_COLUMNS}{DETAIL_EXTRA}, {ROLE_EMBED}(role), {POD_COLUMNS}")
                    .eq("id", str(user_id)).limit(1).execute()).data or []
            return rows[0] if rows else None
        return self._read("lookup", run)

    def list_pods(self):
        return self._read("pod listing", lambda client: list(
            (client.table("pods").select("id, badge, name, number").order("number").execute()).data or []))

    def set_role(self, *, actor_account_id, user_id, role, reason, idempotency_key, request_id):
        return call_rpc(self._client_factory, "admin_set_account_role", {
            "p_actor_account_id": str(actor_account_id), "p_account_id": str(user_id), "p_role": role,
            "p_reason": reason, "p_idempotency_key": str(idempotency_key), "p_request_id": request_id,
        }, "user_id")

    def set_status(self, *, actor_account_id, user_id, status, reason, idempotency_key, request_id):
        return call_rpc(self._client_factory, "admin_set_account_status", {
            "p_actor_account_id": str(actor_account_id), "p_account_id": str(user_id), "p_status": status,
            "p_reason": reason, "p_idempotency_key": str(idempotency_key), "p_request_id": request_id,
        }, "user_id")

    def set_pod(self, *, actor_account_id, user_id, pod_id, idempotency_key, request_id):
        return call_rpc(self._client_factory, "admin_set_account_pod", {
            "p_actor_account_id": str(actor_account_id), "p_account_id": str(user_id),
            "p_pod_id": str(pod_id) if pod_id else None,
            "p_idempotency_key": str(idempotency_key), "p_request_id": request_id,
        }, "user_id")


def _one(embedded: Any) -> Optional[Dict[str, Any]]:
    if isinstance(embedded, list):
        return embedded[0] if len(embedded) == 1 else None
    return embedded or None


def role_of(row: Dict[str, Any]) -> Optional[str]:
    """Exactly one role row, else None (never guess)."""
    embedded = row.get("account_roles")
    if isinstance(embedded, list) and len(embedded) != 1:
        return None
    item = _one(embedded)
    return item.get("role") if item else None


def assigned_pod_of(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    item = _one(row.get("account_pod_assignments"))
    if not item or not item.get("pod_id"):
        return None
    pod = item.get("pods") or {}
    return {"pod_id": item["pod_id"], "pod_badge": pod.get("badge"), "pod_name": pod.get("name"),
            "assigned_at": item.get("assigned_at")}
