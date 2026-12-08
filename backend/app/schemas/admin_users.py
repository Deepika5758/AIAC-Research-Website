"""Schemas for Admin User Management and basic pod assignment (Phase 7B.4)."""

from datetime import datetime
from typing import List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

CanonicalRole = Literal["admin", "faculty", "pod_lead", "scholar", "student"]
# Role API can assign any NON-admin role. Admin is bootstrapped out-of-band.
AssignableRole = Literal["faculty", "pod_lead", "scholar", "student"]
AccountStatus = Literal["pending", "active", "inactive", "suspended"]
SettableStatus = Literal["active", "suspended", "inactive"]
UserSort = Literal["name_asc", "name_desc", "created_desc", "created_asc", "email_asc"]
USER_SEARCH_PATTERN = r"^[A-Za-z0-9 @._+\-]{1,100}$"


class AssignedPod(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pod_id: UUID
    pod_badge: Optional[str] = None
    pod_name: Optional[str] = None
    assigned_at: Optional[datetime] = None


class UserListItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    user_id: UUID
    full_name: str
    email: str
    usn_or_employee_id: Optional[str] = None
    department: Optional[str] = None
    account_category: Optional[str] = None
    account_status: AccountStatus
    role: Optional[CanonicalRole] = None
    assigned_pod: Optional[AssignedPod] = None
    created_at: Optional[datetime] = None


class UserDetail(UserListItem):
    activated_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    linked_directory_profile: bool = False


class UserStatusSummary(BaseModel):
    total: int
    pending: int
    active: int
    inactive: int
    suspended: int


class UserListResponse(BaseModel):
    items: List[UserListItem]
    total: int
    page: int
    page_size: int
    summary: Optional[UserStatusSummary] = None


def _clean_reason(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    value = value.strip()
    return value or None


class RoleUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: AssignableRole
    reason: Optional[str] = Field(None, max_length=300)

    _clean = field_validator("reason")(_clean_reason)


class StatusUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: SettableStatus
    reason: Optional[str] = Field(None, max_length=300)

    _clean = field_validator("reason")(_clean_reason)

    @field_validator("reason")
    @classmethod
    def _length(cls, value: Optional[str]) -> Optional[str]:
        if value is not None and len(value) < 5:
            raise ValueError("reason must be at least 5 characters")
        return value


class RoleUpdateResponse(BaseModel):
    message: str
    user_id: UUID
    role: AssignableRole
    previous_role: Optional[CanonicalRole] = None
    replayed: bool


class StatusUpdateResponse(BaseModel):
    message: str
    user_id: UUID
    account_status: SettableStatus
    previous_status: Optional[AccountStatus] = None
    replayed: bool


class PodOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pod_id: UUID
    badge: str
    name: str
    number: Optional[str] = None


class PodListResponse(BaseModel):
    items: List[PodOption]


class PodAssignRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pod_id: UUID


class PodAssignmentResponse(BaseModel):
    message: str
    user_id: UUID
    pod_id: Optional[UUID] = None
    previous_pod_id: Optional[UUID] = None
    assigned_pod: Optional[AssignedPod] = None
    replayed: bool


class UserPodResponse(BaseModel):
    user_id: UUID
    assigned_pod: Optional[AssignedPod] = None
