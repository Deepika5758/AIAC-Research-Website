"""
Pydantic schemas for the Researchers & Faculty (People) module.
Aligns with public.people, public.person_roles, and public.person_pods.
"""

import re
from datetime import datetime
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

RoleType = Literal["leadership", "council_lead", "pod_anchor", "researcher"]
AssignmentRole = Literal["oversight", "council_liaison", "pod_anchor", "researcher"]

_SLUG_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_HTTP_URL_PATTERN = re.compile(r"^https?://\S+$")


def normalize_slug(value: str) -> str:
    """Normalize a string into a URL-safe lowercase slug."""
    cleaned = re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-")
    if not cleaned or not _SLUG_PATTERN.match(cleaned):
        raise ValueError("Slug must contain alphanumeric characters.")
    return cleaned


def normalize_interest_list(values: List[str]) -> List[str]:
    """Strip, validate, and case-insensitively deduplicate research interests."""
    normalized: List[str] = []
    seen_lower: set[str] = set()

    for raw in values:
        if not isinstance(raw, str):
            raise ValueError("Each research interest must be a string.")
        cleaned = re.sub(r"\s+", " ", raw.strip())
        if not cleaned:
            raise ValueError("Research interests cannot contain empty values.")
        if len(cleaned) > 80:
            raise ValueError("Each research interest must be at most 80 characters.")
        key = cleaned.lower()
        if key not in seen_lower:
            seen_lower.add(key)
            normalized.append(cleaned)

    return normalized


def _validate_optional_http_url(value: Optional[str], field_label: str) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, str):
        cleaned = value.strip()
        if not cleaned:
            return None
        if len(cleaned) > 2048:
            raise ValueError(f"{field_label} must be at most 2048 characters.")
        if not _HTTP_URL_PATTERN.match(cleaned):
            raise ValueError(f"{field_label} must start with http:// or https://")
        return cleaned
    raise ValueError(f"{field_label} must be a valid URL string.")


def _strip_optional_text(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    if isinstance(value, str):
        cleaned = value.strip()
        return cleaned or None
    return value


class PersonRoleInput(BaseModel):
    """Input schema for assigning a designation/role in public.person_roles."""

    model_config = ConfigDict(extra="forbid")

    role_type: RoleType
    role_title: str = Field(min_length=1, max_length=120)
    is_primary: bool = False

    @field_validator("role_title", mode="before")
    @classmethod
    def strip_role_title(cls, value: str) -> str:
        if isinstance(value, str):
            value = re.sub(r"\s+", " ", value.strip())
            if not value:
                raise ValueError("Role title / designation cannot be empty.")
        return value


class PersonRoleUpdate(BaseModel):
    """Input schema for updating an existing person_roles entry."""

    model_config = ConfigDict(extra="forbid")

    role_type: Optional[RoleType] = None
    role_title: Optional[str] = Field(default=None, min_length=1, max_length=120)
    is_primary: Optional[bool] = None

    @field_validator("role_title", mode="before")
    @classmethod
    def strip_role_title(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if isinstance(value, str):
            value = re.sub(r"\s+", " ", value.strip())
            if not value:
                raise ValueError("Role title / designation cannot be empty.")
        return value

    @model_validator(mode="after")
    def ensure_at_least_one_field(self):
        if self.role_type is None and self.role_title is None and self.is_primary is None:
            raise ValueError("At least one role field must be provided for update.")
        return self


class PersonPodAssignmentInput(BaseModel):
    """Input schema for linking a person to a research pod in public.person_pods."""

    model_config = ConfigDict(extra="forbid")

    pod_id: Optional[UUID] = None
    pod_slug: Optional[str] = Field(default=None, min_length=1, max_length=120)
    assignment_role: AssignmentRole

    @field_validator("pod_slug", mode="before")
    @classmethod
    def validate_pod_slug(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if isinstance(value, str):
            cleaned = value.strip().lower()
            return cleaned or None
        raise ValueError("Pod slug must be a string.")

    @model_validator(mode="after")
    def ensure_pod_reference(self):
        if self.pod_id is None and self.pod_slug is None:
            raise ValueError("Either pod_id or pod_slug must be provided.")
        return self


class PersonCreate(BaseModel):
    """Request schema for creating a researcher or faculty profile."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    slug: Optional[str] = Field(default=None, min_length=1, max_length=120)
    category: Optional[str] = Field(default=None, max_length=120)
    affiliation: Optional[str] = Field(default=None, max_length=200)
    assigned_pod_label: Optional[str] = Field(default=None, max_length=120)
    interests: List[str] = Field(default_factory=list, max_length=30)
    bio: Optional[str] = Field(default=None, max_length=2000)
    github_url: Optional[str] = Field(default=None, max_length=2048)
    links: Dict[str, str] = Field(default_factory=dict)
    avatar_url: Optional[str] = Field(default=None, max_length=2048)
    roles: List[PersonRoleInput] = Field(default_factory=list, max_length=10)
    pod_assignments: List[PersonPodAssignmentInput] = Field(default_factory=list, max_length=12)

    @field_validator("name", mode="before")
    @classmethod
    def validate_name(cls, value: str) -> str:
        if isinstance(value, str):
            value = re.sub(r"\s+", " ", value.strip())
            if not value:
                raise ValueError("Name cannot be empty.")
        return value

    @field_validator("slug", mode="before")
    @classmethod
    def validate_slug(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if isinstance(value, str):
            cleaned = value.strip()
            if not cleaned:
                return None
            return normalize_slug(cleaned)
        raise ValueError("Slug must be a string.")

    @field_validator("category", "affiliation", "assigned_pod_label", "bio", mode="before")
    @classmethod
    def clean_optional_strings(cls, value: Optional[str]) -> Optional[str]:
        return _strip_optional_text(value)

    @field_validator("github_url", mode="before")
    @classmethod
    def validate_github_url(cls, value: Optional[str]) -> Optional[str]:
        return _validate_optional_http_url(value, "GitHub URL")

    @field_validator("avatar_url", mode="before")
    @classmethod
    def validate_avatar_url(cls, value: Optional[str]) -> Optional[str]:
        return _validate_optional_http_url(value, "Avatar URL")

    @field_validator("interests", mode="before")
    @classmethod
    def validate_interests(cls, value: Optional[List[str]]) -> List[str]:
        if value is None:
            return []
        if not isinstance(value, list):
            raise ValueError("Interests must be a list of strings.")
        return normalize_interest_list(value)

    @field_validator("links", mode="before")
    @classmethod
    def validate_links(cls, value: Optional[Dict[str, Any]]) -> Dict[str, str]:
        if value is None:
            return {}
        if not isinstance(value, dict):
            raise ValueError("Links must be a JSON object.")
        cleaned_links: Dict[str, str] = {}
        for k, v in value.items():
            key = str(k).strip()
            if not key:
                raise ValueError("Link keys cannot be empty.")
            validated_url = _validate_optional_http_url(str(v) if v is not None else None, f"Link '{key}'")
            if validated_url is None:
                raise ValueError(f"Link '{key}' must be a valid URL.")
            cleaned_links[key] = validated_url
        return cleaned_links

    @model_validator(mode="after")
    def validate_roles_primary(self):
        primary_count = sum(1 for r in self.roles if r.is_primary)
        if primary_count > 1:
            raise ValueError("A person can have at most one primary role/designation.")
        return self


class PersonUpdate(BaseModel):
    """Request schema for updating an existing researcher or faculty profile."""

    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    slug: Optional[str] = Field(default=None, min_length=1, max_length=120)
    category: Optional[str] = Field(default=None, max_length=120)
    affiliation: Optional[str] = Field(default=None, max_length=200)
    assigned_pod_label: Optional[str] = Field(default=None, max_length=120)
    interests: Optional[List[str]] = Field(default=None, max_length=30)
    bio: Optional[str] = Field(default=None, max_length=2000)
    github_url: Optional[str] = Field(default=None, max_length=2048)
    links: Optional[Dict[str, str]] = None
    avatar_url: Optional[str] = Field(default=None, max_length=2048)
    pod_assignments: Optional[List[PersonPodAssignmentInput]] = Field(default=None, max_length=12)

    @field_validator("name", mode="before")
    @classmethod
    def validate_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if isinstance(value, str):
            value = re.sub(r"\s+", " ", value.strip())
            if not value:
                raise ValueError("Name cannot be empty.")
        return value

    @field_validator("slug", mode="before")
    @classmethod
    def validate_slug(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        if isinstance(value, str):
            cleaned = value.strip()
            if not cleaned:
                raise ValueError("Slug cannot be empty.")
            return normalize_slug(cleaned)
        raise ValueError("Slug must be a string.")

    @field_validator("category", "affiliation", "assigned_pod_label", "bio", mode="before")
    @classmethod
    def clean_optional_strings(cls, value: Optional[str]) -> Optional[str]:
        return _strip_optional_text(value)

    @field_validator("github_url", mode="before")
    @classmethod
    def validate_github_url(cls, value: Optional[str]) -> Optional[str]:
        return _validate_optional_http_url(value, "GitHub URL")

    @field_validator("avatar_url", mode="before")
    @classmethod
    def validate_avatar_url(cls, value: Optional[str]) -> Optional[str]:
        return _validate_optional_http_url(value, "Avatar URL")

    @field_validator("interests", mode="before")
    @classmethod
    def validate_interests(cls, value: Optional[List[str]]) -> Optional[List[str]]:
        if value is None:
            return None
        if not isinstance(value, list):
            raise ValueError("Interests must be a list of strings.")
        return normalize_interest_list(value)

    @field_validator("links", mode="before")
    @classmethod
    def validate_links(cls, value: Optional[Dict[str, Any]]) -> Optional[Dict[str, str]]:
        if value is None:
            return None
        if not isinstance(value, dict):
            raise ValueError("Links must be a JSON object.")
        cleaned_links: Dict[str, str] = {}
        for k, v in value.items():
            key = str(k).strip()
            if not key:
                raise ValueError("Link keys cannot be empty.")
            validated_url = _validate_optional_http_url(str(v) if v is not None else None, f"Link '{key}'")
            if validated_url is None:
                raise ValueError(f"Link '{key}' must be a valid URL.")
            cleaned_links[key] = validated_url
        return cleaned_links

    @model_validator(mode="after")
    def ensure_at_least_one_field(self):
        if not self.model_fields_set:
            raise ValueError("At least one field must be provided for update.")
        return self


class InterestsUpdate(BaseModel):
    """Request schema to replace a person's research interests."""

    model_config = ConfigDict(extra="forbid")

    interests: List[str] = Field(max_length=30)

    @field_validator("interests", mode="before")
    @classmethod
    def validate_interests(cls, value: List[str]) -> List[str]:
        if not isinstance(value, list):
            raise ValueError("Interests must be a list of strings.")
        return normalize_interest_list(value)


class InterestAdd(BaseModel):
    """Request schema to add a single research interest tag."""

    model_config = ConfigDict(extra="forbid")

    interest: str = Field(min_length=1, max_length=80)

    @field_validator("interest", mode="before")
    @classmethod
    def validate_interest(cls, value: str) -> str:
        if not isinstance(value, str):
            raise ValueError("Interest must be a string.")
        cleaned = re.sub(r"\s+", " ", value.strip())
        if not cleaned:
            raise ValueError("Interest cannot be empty.")
        return cleaned


class PersonRoleOut(BaseModel):
    id: str
    role_type: RoleType
    role_title: str
    is_primary: bool
    created_at: Optional[datetime] = None


class PersonPodOut(BaseModel):
    pod_id: str
    assignment_role: AssignmentRole
    pod_slug: Optional[str] = None
    pod_name: Optional[str] = None
    pod_number: Optional[str] = None


class PersonOut(BaseModel):
    id: str
    slug: str
    name: str
    category: Optional[str] = None
    affiliation: Optional[str] = None
    assigned_pod_label: Optional[str] = None
    designation: Optional[str] = None
    primary_role_type: Optional[RoleType] = None
    interests: List[str] = Field(default_factory=list)
    bio: Optional[str] = None
    github_url: Optional[str] = None
    links: Dict[str, Any] = Field(default_factory=dict)
    avatar_url: Optional[str] = None
    roles: List[PersonRoleOut] = Field(default_factory=list)
    pod_assignments: List[PersonPodOut] = Field(default_factory=list)
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None


class PeopleListResponse(BaseModel):
    total: int
    items: List[PersonOut]


class DeletePersonResponse(BaseModel):
    message: str
    id: str


class InterestsMetaResponse(BaseModel):
    interests: List[str]


class DesignationsMetaResponse(BaseModel):
    role_types: List[str]
    designations: List[str]


class PodMetaOut(BaseModel):
    id: str
    slug: str
    number: str
    name: str


class PodsMetaResponse(BaseModel):
    pods: List[PodMetaOut]
