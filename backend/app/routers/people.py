"""
API Router for the Researchers & Faculty (People) module.
Public read access; write operations require Supabase admin or faculty role.
"""

import logging
from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status

from app.core.config import settings
from app.core.security import AuthenticatedUser, require_admin_or_faculty
from app.schemas.people import (
    DeletePersonResponse,
    DesignationsMetaResponse,
    InterestAdd,
    InterestsMetaResponse,
    InterestsUpdate,
    PeopleListResponse,
    PersonCreate,
    PersonOut,
    PersonRoleInput,
    PersonRoleUpdate,
    PersonUpdate,
    PodsMetaResponse,
    RoleType,
)
from app.services.people_service import (
    PersonConflictError,
    PersonNotFoundError,
    PersonUploadError,
    PersonValidationError,
    add_interest,
    add_role,
    create_person,
    delete_person,
    delete_person_avatar,
    delete_role,
    get_person,
    list_all_interests,
    list_designations,
    list_people,
    list_pods,
    remove_interest,
    replace_interests,
    update_person,
    update_role,
    upload_person_avatar,
)

logger = logging.getLogger("aiac.people")

router = APIRouter(
    prefix="/api/v1/people",
    tags=["People & Faculty"],
)


def _raise_http_for_error(exc: Exception, fallback_message: str) -> None:
    if isinstance(exc, PersonNotFoundError):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    if isinstance(exc, PersonConflictError):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    if isinstance(exc, PersonValidationError):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
    if isinstance(exc, PersonUploadError):
        raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
    logger.exception(fallback_message)
    raise HTTPException(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        detail=fallback_message,
    ) from exc


@router.get("/", response_model=PeopleListResponse)
def fetch_all_people(
    role_type: Optional[RoleType] = Query(default=None),
    category: Optional[str] = Query(default=None),
    pod_id: Optional[str] = Query(default=None, description="Pod UUID or slug"),
    interest: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
):
    """Fetch all researcher and faculty profiles with optional filters."""
    try:
        items = list_people(
            role_type=role_type,
            category=category,
            pod_id=pod_id,
            interest=interest,
            search=search,
        )
        return {"total": len(items), "items": items}
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to fetch researcher and faculty profiles.")


@router.get("/meta/interests", response_model=InterestsMetaResponse)
def fetch_available_interests():
    """Fetch distinct research interest tags across all profiles."""
    try:
        return {"interests": list_all_interests()}
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to fetch research interests.")


@router.get("/meta/designations", response_model=DesignationsMetaResponse)
def fetch_available_designations():
    """Fetch valid role types and existing designation titles."""
    try:
        return list_designations()
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to fetch designations.")


@router.get("/meta/pods", response_model=PodsMetaResponse)
def fetch_available_pods():
    """Fetch research pods for dropdown filtering and pod assignments."""
    try:
        return {"pods": list_pods()}
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to fetch research pods.")


@router.get("/{identifier}", response_model=PersonOut)
def fetch_person_profile(identifier: str):
    """Fetch an individual researcher or faculty profile by UUID or slug."""
    try:
        return get_person(identifier)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to fetch profile details.")


@router.post("/", response_model=PersonOut, status_code=status.HTTP_201_CREATED)
def add_person_profile(
    payload: PersonCreate,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Create a new researcher or faculty profile (admin/faculty only)."""
    try:
        return create_person(payload)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to create profile.")


@router.put("/{person_id}", response_model=PersonOut)
@router.patch("/{person_id}", response_model=PersonOut)
def modify_person_profile(
    person_id: UUID,
    payload: PersonUpdate,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Update an existing researcher or faculty profile (admin/faculty only)."""
    try:
        return update_person(str(person_id), payload)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to update profile.")


@router.delete("/{person_id}", response_model=DeletePersonResponse)
def remove_person_profile(
    person_id: UUID,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Delete a researcher or faculty profile (admin/faculty only)."""
    try:
        delete_person(str(person_id))
        return {"message": "Profile deleted successfully.", "id": str(person_id)}
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to delete profile.")


@router.post("/{person_id}/avatar", response_model=PersonOut)
async def upload_avatar_image(
    person_id: UUID,
    file: UploadFile = File(...),
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Upload or replace a profile avatar image in Supabase Storage (admin/faculty only)."""
    try:
        file_bytes = await file.read(settings.MAX_AVATAR_SIZE_BYTES + 1)
        return upload_person_avatar(
            person_id=str(person_id),
            file_bytes=file_bytes,
            content_type=file.content_type,
            filename=file.filename,
        )
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to upload profile image.")
    finally:
        await file.close()


@router.delete("/{person_id}/avatar", response_model=PersonOut)
def remove_avatar_image(
    person_id: UUID,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Delete a stored profile avatar image from Supabase Storage (admin/faculty only)."""
    try:
        return delete_person_avatar(str(person_id))
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to delete profile image.")


@router.put("/{person_id}/interests", response_model=PersonOut)
def set_person_interests(
    person_id: UUID,
    payload: InterestsUpdate,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Replace the research interests list for a profile (admin/faculty only)."""
    try:
        return replace_interests(str(person_id), payload.interests)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to update research interests.")


@router.post("/{person_id}/interests", response_model=PersonOut)
def add_person_interest(
    person_id: UUID,
    payload: InterestAdd,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Add a research interest tag to a profile (admin/faculty only)."""
    try:
        return add_interest(str(person_id), payload.interest)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to add research interest.")


@router.delete("/{person_id}/interests", response_model=PersonOut)
def delete_person_interest(
    person_id: UUID,
    interest: str = Query(..., min_length=1, max_length=80),
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Remove a research interest tag from a profile (admin/faculty only)."""
    try:
        return remove_interest(str(person_id), interest)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to remove research interest.")


@router.post(
    "/{person_id}/roles",
    response_model=PersonOut,
    status_code=status.HTTP_201_CREATED,
)
def add_person_role(
    person_id: UUID,
    payload: PersonRoleInput,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Assign a role/designation to a profile (admin/faculty only)."""
    try:
        return add_role(str(person_id), payload)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to assign role or designation.")


@router.put("/{person_id}/roles/{role_id}", response_model=PersonOut)
def update_person_role(
    person_id: UUID,
    role_id: UUID,
    payload: PersonRoleUpdate,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Update a role/designation on a profile (admin/faculty only)."""
    try:
        return update_role(str(person_id), str(role_id), payload)
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to update role or designation.")


@router.delete("/{person_id}/roles/{role_id}", response_model=PersonOut)
def remove_person_role(
    person_id: UUID,
    role_id: UUID,
    _current_user: AuthenticatedUser = Depends(require_admin_or_faculty),
):
    """Remove a role/designation from a profile (admin/faculty only)."""
    try:
        return delete_role(str(person_id), str(role_id))
    except Exception as exc:
        _raise_http_for_error(exc, "Unable to remove role or designation.")
