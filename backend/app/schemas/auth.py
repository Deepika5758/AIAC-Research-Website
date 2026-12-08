"""Response schemas for authentication endpoints (Phase 7A contract)."""

from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict


class PodAssignmentResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pod_id: UUID
    pod_badge: Optional[str] = None
    pod_name: Optional[str] = None
    assignment_role: str


class AssignedPodResponse(BaseModel):
    """The caller's institutional pod (Phase 7B.4, private association)."""
    model_config = ConfigDict(extra="forbid")

    pod_id: UUID
    pod_badge: Optional[str] = None
    pod_name: Optional[str] = None


class AuthMeResponse(BaseModel):
    """GET /api/v1/auth/me — the caller's own account only.

    Never contains tokens, secrets, auth provider metadata, or any other
    user's data. `user_id` is the institutional user_accounts.id.
    """

    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    person_id: Optional[UUID] = None
    full_name: str
    email: str
    usn_or_employee_id: Optional[str] = None
    department: Optional[str] = None
    account_category: Optional[str] = None
    account_status: Literal["pending", "active"]
    role: Literal["admin", "faculty", "pod_lead", "scholar", "student"]
    pod_scope: Literal["global", "assigned", "none"]
    pods: List[PodAssignmentResponse]
    assigned_pod: Optional[AssignedPodResponse] = None
    permissions: List[str]


class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    detail: ErrorDetail
