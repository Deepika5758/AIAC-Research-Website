"""
Authoritative institutional account lookup (Member 2 - Phase 7B.2).

Protected requests read account status and the canonical application role
from PostgreSQL (public.user_accounts and public.account_roles) on every
request. JWT claims such as app_metadata.role are never consulted.

The production implementation uses the backend-only service-role client for
read-only PostgREST queries. It never calls Supabase Auth session methods, so
the shared client singleton's auth state is never mutated.

NOTE: public.user_accounts, public.account_roles (and the proposed columns
they rely on) do not exist in the shared Dev database yet. Until the reviewed
migration in docs/phase7b/proposed-migrations/ is approved and applied, every
lookup fails with AccountLookupError and protected endpoints fail closed.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Callable, Optional, Protocol, Tuple
from uuid import UUID

logger = logging.getLogger("aiac.accounts")

CANONICAL_ROLES = ("admin", "faculty", "pod_lead", "scholar", "student")
ACCOUNT_STATUSES = ("pending", "active", "inactive", "suspended")

_ACCOUNT_COLUMNS = (
    "id, auth_user_id, person_id, full_name, email, usn_or_employee_id, "
    "department, account_category, account_status"
)


class AccountLookupError(Exception):
    """The authoritative account store could not be queried (fail closed)."""


@dataclass(frozen=True)
class PodAssignment:
    pod_id: UUID
    assignment_role: str
    pod_badge: Optional[str] = None
    pod_name: Optional[str] = None


@dataclass(frozen=True)
class AccountPod:
    """Private institutional pod assignment (account_pod_assignments, 7B.4)."""
    pod_id: UUID
    pod_badge: Optional[str] = None
    pod_name: Optional[str] = None


@dataclass(frozen=True)
class AccountRecord:
    account_id: UUID
    auth_user_id: UUID
    account_status: str
    roles: Tuple[str, ...]
    full_name: str
    email: str
    person_id: Optional[UUID] = None
    usn_or_employee_id: Optional[str] = None
    department: Optional[str] = None
    account_category: Optional[str] = None


class AccountRepository(Protocol):
    def get_account_by_auth_user_id(self, auth_user_id: UUID) -> Optional[AccountRecord]:
        """Return the account (with ALL role rows) or None if none exists.

        Raises AccountLookupError if the store cannot be queried.
        """

    def get_pod_assignments(self, person_id: UUID) -> Tuple[PodAssignment, ...]:
        """Return the directory pod assignments for a linked person."""

    def get_account_pod(self, account_id: UUID) -> Optional[AccountPod]:
        """Return the account's assigned pod (private association), if any."""

    def update_own_department(self, account_id: UUID, auth_user_id: UUID,
                              department: Optional[str]) -> bool:
        """Set department on the caller's own ACTIVE account only.

        Returns False if no row matched (account changed / not active).
        Raises AccountLookupError if the store cannot be written.
        """


def _as_uuid(value: object) -> Optional[UUID]:
    if value is None:
        return None
    return UUID(str(value))


class SupabaseAccountRepository:
    """Read-only PostgREST implementation backed by the service-role client."""

    def __init__(self, client_factory: Callable[[], object]) -> None:
        self._client_factory = client_factory

    def _client(self):
        try:
            return self._client_factory()
        except Exception as exc:
            logger.error("Account store client unavailable: %s", type(exc).__name__)
            raise AccountLookupError("Account store unavailable.") from exc

    def get_account_by_auth_user_id(self, auth_user_id: UUID) -> Optional[AccountRecord]:
        client = self._client()
        try:
            account_rows = (
                client.table("user_accounts")
                .select(_ACCOUNT_COLUMNS)
                .eq("auth_user_id", str(auth_user_id))
                .limit(2)
                .execute()
            ).data or []

            if not account_rows:
                return None
            if len(account_rows) > 1:
                # auth_user_id is UNIQUE in the proposed schema; never guess.
                logger.error("Integrity error: multiple accounts for one auth identity.")
                raise AccountLookupError("Account integrity violation.")

            row = account_rows[0]
            role_rows = (
                client.table("account_roles")
                .select("role")
                .eq("account_id", str(row["id"]))
                .limit(2)
                .execute()
            ).data or []

            return AccountRecord(
                account_id=_as_uuid(row["id"]),
                auth_user_id=_as_uuid(row["auth_user_id"]),
                account_status=str(row["account_status"]),
                roles=tuple(str(r.get("role")) for r in role_rows),
                full_name=str(row["full_name"]),
                email=str(row["email"]),
                person_id=_as_uuid(row.get("person_id")),
                usn_or_employee_id=row.get("usn_or_employee_id"),
                department=row.get("department"),
                account_category=row.get("account_category"),
            )
        except AccountLookupError:
            raise
        except Exception as exc:
            # Missing tables, network failures, malformed rows: fail closed and
            # never surface database internals to the caller.
            logger.error("Account lookup failed: %s", type(exc).__name__)
            raise AccountLookupError("Account lookup failed.") from exc

    def get_pod_assignments(self, person_id: UUID) -> Tuple[PodAssignment, ...]:
        client = self._client()
        try:
            rows = (
                client.table("person_pods")
                .select("pod_id, assignment_role, pods(badge, name)")
                .eq("person_id", str(person_id))
                .execute()
            ).data or []
            assignments = []
            for row in rows:
                pod = row.get("pods") or {}
                assignments.append(
                    PodAssignment(
                        pod_id=_as_uuid(row["pod_id"]),
                        assignment_role=str(row["assignment_role"]),
                        pod_badge=pod.get("badge"),
                        pod_name=pod.get("name"),
                    )
                )
            return tuple(assignments)
        except Exception as exc:
            logger.error("Pod assignment lookup failed: %s", type(exc).__name__)
            raise AccountLookupError("Pod assignment lookup failed.") from exc

    def get_account_pod(self, account_id: UUID) -> Optional[AccountPod]:
        client = self._client()
        try:
            rows = (
                client.table("account_pod_assignments")
                .select("pod_id, pods(badge, name)")
                .eq("account_id", str(account_id))
                .limit(2)
                .execute()
            ).data or []
        except Exception as exc:
            logger.error("Account pod lookup failed: %s", type(exc).__name__)
            raise AccountLookupError("Account pod lookup failed.") from exc
        if len(rows) != 1:
            if rows:
                logger.error("Integrity error: multiple pod assignments for one account.")
                raise AccountLookupError("Account pod integrity violation.")
            return None
        pod = rows[0].get("pods") or {}
        return AccountPod(pod_id=_as_uuid(rows[0]["pod_id"]), pod_badge=pod.get("badge"), pod_name=pod.get("name"))

    def update_own_department(self, account_id: UUID, auth_user_id: UUID,
                              department: Optional[str]) -> bool:
        # Self-service write. The row is matched on the account id AND the
        # verified auth identity AND active status, so it can never touch
        # another member's row or a pending/suspended/inactive account. Only
        # the `department` column is ever sent.
        client = self._client()
        try:
            rows = (
                client.table("user_accounts")
                .update({"department": department})
                .eq("id", str(account_id))
                .eq("auth_user_id", str(auth_user_id))
                .eq("account_status", "active")
                .execute()
            ).data or []
        except Exception as exc:
            logger.error("Own profile update failed: %s", type(exc).__name__)
            raise AccountLookupError("Own profile update failed.") from exc
        if len(rows) > 1:
            logger.error("Integrity error: profile update matched multiple accounts.")
            raise AccountLookupError("Account integrity violation.")
        return len(rows) == 1
