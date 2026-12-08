"""
Admin Application Management business logic (Phase 7B.3).

Authorization layers, outermost first:
  1. FastAPI dependencies: verified JWT, live account status `active`, live
     canonical role (require_roles).
  2. This service: initial-release Admin-only check, then pod scope for faculty / pod_lead (fail closed), Admin-only
     final decisions, Pod Lead recommendation-only.
  3. PostgreSQL functions (proposed migration 002 section 7): re-check the
     actor's live status/role, scope, transition and terminal state under a
     row lock, and write state + review + audit atomically.
"""

from __future__ import annotations

from typing import Any, Dict
from uuid import UUID

from app.core.application_status import APPLICATION_STATUSES, DECISION_STATUSES, STATUS_CHANGE_ROLES
from app.core.dependencies import CurrentUser
from app.core.permissions import is_application_admin_role
from app.schemas.admin_applications import (
    ApplicationDetail,
    ApplicationListItem,
    ApplicationListResponse,
    ApplicationReviewEntry,
    ApplicationReviewRequest,
    ApplicationStatusSummary,
    ApplicationStatusUpdateRequest,
    ProvisioningInfo,
    ReviewResponse,
    StatusUpdateResponse,
)
from app.services.application_admin_repository import (
    ApplicationAdminRepository,
    ApplicationForbidden,
    ApplicationListQuery,
    ApplicationNotFound,
    provisioning_of,
)
from app.services.pod_scope import PodScope

_LIST_FIELDS = tuple(f for f in ApplicationListItem.model_fields if f not in ("application_id", "provisioning_status"))
_DETAIL_EXTRA_FIELDS = (
    "phone", "college", "github_url", "experience", "motivation", "weekly_hours",
    "evaluation_acknowledged", "status_updated_at", "reviewed_by_account_id",
    "decided_by_account_id", "decision_notes", "updated_at",
)


def _list_item(row: Dict[str, Any]) -> ApplicationListItem:
    data = {f: row.get(f) for f in _LIST_FIELDS}
    data["application_id"] = row["id"]
    data["provisioning_status"] = provisioning_of(row)["status"]
    return ApplicationListItem(**data)


def list_applications(repo: ApplicationAdminRepository, query: ApplicationListQuery,
                      scope: PodScope) -> ApplicationListResponse:
    rows, total = repo.list_applications(query, scope)
    counts = repo.status_counts(scope)
    summary = ApplicationStatusSummary(
        total=sum(counts.get(s, 0) for s in APPLICATION_STATUSES),
        **{s: counts.get(s, 0) for s in APPLICATION_STATUSES},
    )
    return ApplicationListResponse(
        items=[_list_item(r) for r in rows],
        total=total,
        page=query.page,
        page_size=query.page_size,
        summary=summary,
        scope="global" if scope.is_global else "assigned",
    )


def _authorized_application(repo: ApplicationAdminRepository, application_id: UUID,
                            scope: PodScope) -> Dict[str, Any]:
    row = repo.get_application(application_id)
    if row is None:
        raise ApplicationNotFound()
    target = row.get("target_pod_id")
    if not scope.allows(UUID(str(target)) if target else None):
        raise ApplicationForbidden()
    return row


def get_application_detail(repo: ApplicationAdminRepository, application_id: UUID,
                           scope: PodScope) -> ApplicationDetail:
    row = _authorized_application(repo, application_id, scope)
    item = _list_item(row).model_dump()
    extra = {f: row.get(f) for f in _DETAIL_EXTRA_FIELDS}
    reviews = [
        ApplicationReviewEntry(
            review_id=r["id"],
            reviewer_account_id=r["reviewer_account_id"],
            reviewer_role=r["reviewer_role"],
            recommendation=r["recommendation"],
            notes=r["notes"],
            created_at=r["created_at"],
        )
        for r in repo.list_reviews(application_id)
    ]
    return ApplicationDetail(**item, **extra, provisioning=ProvisioningInfo(**provisioning_of(row)),
                             reviews=reviews)


def record_review(repo: ApplicationAdminRepository, user: CurrentUser, application_id: UUID,
                  body: ApplicationReviewRequest, scope: PodScope, idempotency_key: UUID,
                  request_id: str) -> ReviewResponse:
    if not is_application_admin_role(user.role):
        raise ApplicationForbidden()
    if scope.is_empty:
        raise ApplicationForbidden()
    result = repo.record_review(
        actor_account_id=user.account.account_id,
        application_id=application_id,
        recommendation=body.recommendation,
        notes=body.review_notes,
        scope=scope,
        idempotency_key=idempotency_key,
        request_id=request_id,
    )
    return ReviewResponse(message="Review recorded.", **{k: result[k] for k in (
        "application_id", "review_id", "status", "previous_status",
        "review_recommendation", "reviewed_at", "replayed")})


def set_status(repo: ApplicationAdminRepository, user: CurrentUser, application_id: UUID,
               body: ApplicationStatusUpdateRequest, scope: PodScope, idempotency_key: UUID,
               request_id: str) -> StatusUpdateResponse:
    if user.role not in STATUS_CHANGE_ROLES or not is_application_admin_role(user.role, STATUS_CHANGE_ROLES):
        raise ApplicationForbidden()
    if body.status in DECISION_STATUSES and user.role != "admin":
        raise ApplicationForbidden()
    if scope.is_empty:
        raise ApplicationForbidden()
    result = repo.set_status(
        actor_account_id=user.account.account_id,
        application_id=application_id,
        new_status=body.status,
        expected_status=body.expected_status,
        decision_notes=body.decision_notes,
        rejection_reason=body.rejection_reason,
        scope=scope,
        idempotency_key=idempotency_key,
        request_id=request_id,
    )
    is_decision = result["status"] in DECISION_STATUSES
    return StatusUpdateResponse(
        # Approval never implies an account was provisioned: provisioning_status
        # is reported separately and stays `not_requested` until provisioning runs.
        message="Application decision saved." if is_decision else "Application status updated.",
        **{k: result.get(k) for k in (
            "application_id", "status", "previous_status", "decided_at",
            "account_id", "provisioning_status", "replayed")},
    )
