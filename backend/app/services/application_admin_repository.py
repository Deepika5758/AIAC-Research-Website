"""
Data access for Admin Application Management (Phase 7B.3).

Reads use read-only PostgREST queries with the backend-only service-role
client (never any Supabase Auth session calls, so the shared singleton's
session state is never mutated).

Mutations are NEVER composed from several independent HTTP requests. Each one
is a single RPC call to a PostgreSQL function (proposed migration 002,
section 7) that locks the application row and writes the state change, the
review row and the audit row in ONE transaction, with idempotent replay.

NOTE: The required tables/columns/functions exist only in the PROPOSED
migration. Until it is approved and applied, every call fails with
ApplicationStoreError and the API fails closed (503).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Protocol, Tuple
from uuid import UUID

from app.core.application_status import APPLICATION_STATUSES
from app.services.pod_scope import PodScope

logger = logging.getLogger("aiac.admin_applications")


# ------------------------------------------------------------------------------
# Errors (messages are fixed codes; never raw DB text or applicant data)
# ------------------------------------------------------------------------------

class ApplicationStoreError(Exception):
    """Store unavailable / unexpected failure (fail closed, 503)."""


class ApplicationNotFound(Exception):
    pass


class ApplicationForbidden(Exception):
    pass


class ApplicationConflict(Exception):
    def __init__(self, code: str = "CONFLICT"):
        super().__init__(code)
        self.code = code


class ApplicationValidationError(Exception):
    def __init__(self, code: str = "VALIDATION_FAILED"):
        super().__init__(code)
        self.code = code


KNOWN_CONFLICT_CODES = frozenset({
    "APPLICATION_FINALIZED", "STALE_STATUS", "INVALID_TRANSITION", "IDEMPOTENCY_KEY_REUSED",
})
KNOWN_VALIDATION_CODES = frozenset({
    "IDEMPOTENCY_KEY_REQUIRED", "INVALID_STATUS", "INVALID_RECOMMENDATION",
    "INVALID_REVIEW_NOTES", "REJECTION_REASON_REQUIRED", "REJECTION_REASON_NOT_ALLOWED",
    "INVALID_DECISION_NOTES",
})


# ------------------------------------------------------------------------------
# Query model & protocol
# ------------------------------------------------------------------------------

@dataclass(frozen=True)
class ApplicationListQuery:
    page: int = 1
    page_size: int = 20
    status: Optional[str] = None
    category: Optional[str] = None
    intake_cycle: Optional[str] = None
    pod_id: Optional[UUID] = None
    search: Optional[str] = None
    sort: str = "date_desc"


# sort key -> ordered (column, descending) pairs; `id` is a stable tie-breaker.
SORT_COLUMNS: Dict[str, Tuple[Tuple[str, bool], ...]] = {
    "date_desc": (("submitted_at", True), ("id", False)),
    "date_asc": (("submitted_at", False), ("id", False)),
    "name_asc": (("full_name", False), ("id", False)),
    "name_desc": (("full_name", True), ("id", False)),
    "ref_asc": (("application_ref", False), ("id", False)),
    "status_asc": (("status", False), ("submitted_at", True), ("id", False)),
}

SEARCH_COLUMNS = ("full_name", "college_email", "usn", "application_ref")

LIST_COLUMNS = (
    "id, application_ref, intake_cycle, full_name, college_email, usn, program, "
    "study_year, research_interest, application_category, status, target_pod_id, "
    "account_id, review_recommendation, review_notes, reviewed_at, rejection_reason, "
    "submitted_at, decided_at, account_provisioning_requests(status, invitation_status)"
)

DETAIL_COLUMNS = (
    LIST_COLUMNS.replace(", account_provisioning_requests(status, invitation_status)", "")
    + ", phone, college, github_url, experience, motivation, weekly_hours, "
    "evaluation_acknowledged, status_updated_at, reviewed_by_account_id, "
    "decided_by_account_id, decision_notes, updated_at, "
    "account_provisioning_requests(status, invitation_status)"
)

REVIEW_COLUMNS = "id, reviewer_account_id, reviewer_role, recommendation, notes, created_at"


class ApplicationAdminRepository(Protocol):
    def list_applications(self, query: ApplicationListQuery, scope: PodScope) -> Tuple[List[Dict[str, Any]], int]: ...
    def status_counts(self, scope: PodScope) -> Dict[str, int]: ...
    def get_application(self, application_id: UUID) -> Optional[Dict[str, Any]]: ...
    def list_reviews(self, application_id: UUID) -> List[Dict[str, Any]]: ...
    def record_review(self, *, actor_account_id: UUID, application_id: UUID, recommendation: str,
                      notes: str, scope: PodScope, idempotency_key: UUID, request_id: str) -> Dict[str, Any]: ...
    def set_status(self, *, actor_account_id: UUID, application_id: UUID, new_status: str,
                   expected_status: Optional[str], decision_notes: Optional[str],
                   rejection_reason: Optional[str], scope: PodScope, idempotency_key: UUID,
                   request_id: str) -> Dict[str, Any]: ...


def map_function_error(code: Optional[str], message: Optional[str]) -> Exception:
    """Translate a PostgreSQL function error into a typed, PII-free exception."""
    if code == "AC403":
        return ApplicationForbidden()
    if code == "AC404":
        return ApplicationNotFound()
    if code == "AC409":
        return ApplicationConflict(message if message in KNOWN_CONFLICT_CODES else "CONFLICT")
    if code == "AC422":
        return ApplicationValidationError(message if message in KNOWN_VALIDATION_CODES else "VALIDATION_FAILED")
    return ApplicationStoreError("Application store operation failed.")


def provisioning_of(row: Dict[str, Any]) -> Dict[str, Optional[str]]:
    """Normalise the embedded one-to-one provisioning relation."""
    embedded = row.get("account_provisioning_requests")
    if isinstance(embedded, list):
        embedded = embedded[0] if embedded else None
    if not embedded:
        return {"status": "not_requested", "invitation_status": None}
    return {"status": embedded.get("status") or "not_requested",
            "invitation_status": embedded.get("invitation_status")}


# ------------------------------------------------------------------------------
# Supabase / PostgREST implementation
# ------------------------------------------------------------------------------

class SupabaseApplicationAdminRepository:

    def __init__(self, client_factory: Callable[[], Any]) -> None:
        self._client_factory = client_factory

    def _client(self):
        try:
            return self._client_factory()
        except Exception as exc:
            logger.error("Application store client unavailable: %s", type(exc).__name__)
            raise ApplicationStoreError("Application store unavailable.") from exc

    @staticmethod
    def _apply_scope(builder, scope: PodScope):
        if not scope.is_global:
            builder = builder.in_("target_pod_id", [str(p) for p in sorted(scope.pod_ids, key=str)])
        return builder

    def list_applications(self, query: ApplicationListQuery, scope: PodScope):
        if scope.is_empty:
            return [], 0
        client = self._client()
        try:
            builder = client.table("student_applications").select(LIST_COLUMNS, count="exact")
            builder = self._apply_scope(builder, scope)
            if query.status:
                builder = builder.eq("status", query.status)
            if query.category:
                builder = builder.eq("application_category", query.category)
            if query.intake_cycle:
                builder = builder.eq("intake_cycle", query.intake_cycle)
            if query.pod_id:
                builder = builder.eq("target_pod_id", str(query.pod_id))
            if query.search:
                # `search` is restricted to [A-Za-z0-9 @._+-] by the API schema,
                # so it cannot break out of the PostgREST or() filter syntax.
                term = query.search
                builder = builder.or_(",".join(f"{c}.ilike.*{term}*" for c in SEARCH_COLUMNS))
            for column, desc in SORT_COLUMNS[query.sort]:
                builder = builder.order(column, desc=desc)
            start = (query.page - 1) * query.page_size
            builder = builder.range(start, start + query.page_size - 1)
            response = builder.execute()
            return list(response.data or []), int(response.count or 0)
        except Exception as exc:
            logger.error("Application listing failed: %s", type(exc).__name__)
            raise ApplicationStoreError("Application listing failed.") from exc

    def status_counts(self, scope: PodScope) -> Dict[str, int]:
        counts = {s: 0 for s in APPLICATION_STATUSES}
        if scope.is_empty:
            return counts
        client = self._client()
        try:
            for status in APPLICATION_STATUSES:
                builder = client.table("student_applications").select("id", count="exact", head=True)
                builder = self._apply_scope(builder, scope).eq("status", status)
                counts[status] = int(builder.execute().count or 0)
            return counts
        except Exception as exc:
            logger.error("Application status counts failed: %s", type(exc).__name__)
            raise ApplicationStoreError("Application counts failed.") from exc

    def get_application(self, application_id: UUID) -> Optional[Dict[str, Any]]:
        client = self._client()
        try:
            rows = (client.table("student_applications").select(DETAIL_COLUMNS)
                    .eq("id", str(application_id)).limit(1).execute()).data or []
            return rows[0] if rows else None
        except Exception as exc:
            logger.error("Application lookup failed: %s", type(exc).__name__)
            raise ApplicationStoreError("Application lookup failed.") from exc

    def list_reviews(self, application_id: UUID) -> List[Dict[str, Any]]:
        client = self._client()
        try:
            return list((client.table("application_reviews").select(REVIEW_COLUMNS)
                         .eq("application_id", str(application_id))
                         .order("created_at", desc=True).limit(100).execute()).data or [])
        except Exception as exc:
            logger.error("Application review lookup failed: %s", type(exc).__name__)
            raise ApplicationStoreError("Application review lookup failed.") from exc

    def _rpc(self, function: str, params: Dict[str, Any]) -> Dict[str, Any]:
        client = self._client()
        try:
            data = client.rpc(function, params).execute().data
        except Exception as exc:
            code = getattr(exc, "code", None)
            mapped = map_function_error(code, getattr(exc, "message", None))
            if isinstance(mapped, ApplicationStoreError):
                logger.error("Application mutation %s failed: %s %s", function, type(exc).__name__, code)
            raise mapped from exc
        if isinstance(data, list):
            data = data[0] if data else None
        if not isinstance(data, dict) or "application_id" not in data:
            logger.error("Application mutation %s returned an unexpected payload.", function)
            raise ApplicationStoreError("Unexpected mutation result.")
        return data

    def record_review(self, *, actor_account_id, application_id, recommendation, notes,
                      scope, idempotency_key, request_id):
        return self._rpc("admin_record_application_review", {
            "p_actor_account_id": str(actor_account_id),
            "p_application_id": str(application_id),
            "p_recommendation": recommendation,
            "p_notes": notes,
            "p_scope_pod_ids": scope.rpc_param(),
            "p_idempotency_key": str(idempotency_key),
            "p_request_id": request_id,
        })

    def set_status(self, *, actor_account_id, application_id, new_status, expected_status,
                   decision_notes, rejection_reason, scope, idempotency_key, request_id):
        return self._rpc("admin_set_application_status", {
            "p_actor_account_id": str(actor_account_id),
            "p_application_id": str(application_id),
            "p_new_status": new_status,
            "p_expected_status": expected_status,
            "p_decision_notes": decision_notes,
            "p_rejection_reason": rejection_reason,
            "p_scope_pod_ids": scope.rpc_param(),
            "p_idempotency_key": str(idempotency_key),
            "p_request_id": request_id,
        })
