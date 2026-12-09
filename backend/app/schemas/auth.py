"""Response schemas for authentication endpoints (Phase 7A contract)."""

import re
from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, field_validator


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


# ------------------------------------------------------------------------------
# PATCH /api/v1/auth/me — self-service profile update
# ------------------------------------------------------------------------------

# The ONLY columns a member may change on their own account. Everything else
# (name, email, USN, role, status, pod, permissions, auth identity) is
# administrator-managed and is rejected by `extra="forbid"` below.
SELF_EDITABLE_PROFILE_FIELDS = ("department",)

DEPARTMENT_MAX_LENGTH = 120  # matches chk_user_accounts_department
# Letters (any script), digits, spaces and common punctuation used in
# department names, e.g. "Dept. of CSE (AI & ML)". No control characters,
# angle brackets, quotes other than apostrophe, or markup.
_DEPARTMENT_PATTERN = re.compile(r"^[^\W_](?:[\w .,&()/'\-]*[\w.)])?$")


class ProfileUpdateRequest(BaseModel):
    """Body of PATCH /api/v1/auth/me. Unknown fields are rejected (no mass assignment)."""

    model_config = ConfigDict(extra="forbid")

    department: Optional[str]

    @field_validator("department", mode="before")
    @classmethod
    def _clean_department(cls, value):
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("department must be a string or null")
        cleaned = " ".join(value.split())  # trim + collapse internal whitespace
        if not cleaned:
            return None  # empty clears the field
        if len(cleaned) > DEPARTMENT_MAX_LENGTH:
            raise ValueError(f"department must be at most {DEPARTMENT_MAX_LENGTH} characters")
        if "_" in cleaned or not _DEPARTMENT_PATTERN.match(cleaned):
            raise ValueError("department contains unsupported characters")
        return cleaned
