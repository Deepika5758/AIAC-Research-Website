"""Schemas for Admin Application Management APIs (Phase 7B.3).

Request models use extra="forbid": protected fields such as `role`,
`account_status`, `account_id`, `decided_by_account_id`, `target_pod_id` or
`activate_linked_account` are rejected with 422 (no mass assignment).
"""

from datetime import datetime
from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ApplicationStatus = Literal["submitted", "under_review", "shortlisted", "approved", "rejected"]
ApplicationCategory = Literal["student_applicant", "research_applicant"]
Recommendation = Literal["recommend_approve", "recommend_reject", "needs_followup"]
SortOption = Literal["date_desc", "date_asc", "name_asc", "name_desc", "ref_asc", "status_asc"]
ProvisioningStatus = Literal[
    "not_requested", "requested", "auth_identity_created", "account_created",
    "completed", "failed", "needs_reconciliation", "cancelled",
]

SEARCH_PATTERN = r"^[A-Za-z0-9 @._+\-]{1,100}$"
INTAKE_CYCLE_PATTERN = r"^[A-Za-z0-9 ._\-]{1,40}$"


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# ------------------------------------------------------------------------------
# Responses
# ------------------------------------------------------------------------------

class ApplicationListItem(_Strict):
    application_id: UUID
    application_ref: str
    intake_cycle: str
    full_name: str
    college_email: str
    usn: str
    program: str
    study_year: str
    research_interest: str
    application_category: ApplicationCategory
    status: ApplicationStatus
    target_pod_id: Optional[UUID] = None
    account_id: Optional[UUID] = None
    provisioning_status: ProvisioningStatus
    review_recommendation: Optional[Recommendation] = None
    review_notes: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    rejection_reason: Optional[str] = None
    submitted_at: datetime
    decided_at: Optional[datetime] = None


class ApplicationStatusSummary(_Strict):
    total: int
    submitted: int
    under_review: int
    shortlisted: int
    approved: int
    rejected: int


class ApplicationListResponse(_Strict):
    items: List[ApplicationListItem]
    total: int
    page: int
    page_size: int
    summary: ApplicationStatusSummary
    scope: Literal["global", "assigned"]


class ApplicationReviewEntry(_Strict):
    review_id: UUID
    reviewer_account_id: UUID
    reviewer_role: Literal["admin", "faculty", "pod_lead"]
    recommendation: Recommendation
    notes: str
    created_at: datetime


class ProvisioningInfo(_Strict):
    status: ProvisioningStatus
    invitation_status: Optional[Literal["not_sent", "sent", "failed"]] = None


class ApplicationDetail(ApplicationListItem):
    phone: str
    college: str
    github_url: str
    experience: str
    motivation: str
    weekly_hours: str
    evaluation_acknowledged: bool
    status_updated_at: Optional[datetime] = None
    reviewed_by_account_id: Optional[UUID] = None
    decided_by_account_id: Optional[UUID] = None
    decision_notes: Optional[str] = None
    updated_at: datetime
    provisioning: ProvisioningInfo
    reviews: List[ApplicationReviewEntry]


class ReviewResponse(_Strict):
    message: str
    application_id: UUID
    review_id: UUID
    status: ApplicationStatus
    previous_status: ApplicationStatus
    review_recommendation: Recommendation
    reviewed_at: datetime
    replayed: bool


class StatusUpdateResponse(_Strict):
    message: str
    application_id: UUID
    status: ApplicationStatus
    previous_status: ApplicationStatus
    decided_at: Optional[datetime] = None
    account_id: Optional[UUID] = None
    provisioning_status: ProvisioningStatus
    replayed: bool


# ------------------------------------------------------------------------------
# Requests
# ------------------------------------------------------------------------------

def _clean(value):
    if isinstance(value, str):
        value = value.strip()
        return value or None
    return value


class ApplicationReviewRequest(_Strict):
    recommendation: Recommendation
    review_notes: str = Field(min_length=5, max_length=2000)

    @field_validator("review_notes", mode="before")
    @classmethod
    def _strip(cls, value):
        return value.strip() if isinstance(value, str) else value


class ApplicationStatusUpdateRequest(_Strict):
    status: Literal["under_review", "shortlisted", "approved", "rejected"]
    expected_status: Optional[ApplicationStatus] = None
    decision_notes: Optional[str] = Field(default=None, max_length=2000)
    rejection_reason: Optional[str] = Field(default=None, min_length=5, max_length=1000)

    @field_validator("decision_notes", "rejection_reason", mode="before")
    @classmethod
    def _strip(cls, value):
        return _clean(value)

    @model_validator(mode="after")
    def _consistency(self):
        if self.status == "rejected" and not self.rejection_reason:
            raise ValueError("rejection_reason is required when rejecting an application.")
        if self.status != "rejected" and self.rejection_reason is not None:
            raise ValueError("rejection_reason is only allowed when rejecting an application.")
        if self.decision_notes is not None and self.status not in ("approved", "rejected"):
            raise ValueError("decision_notes are only allowed for final decisions.")
        return self
