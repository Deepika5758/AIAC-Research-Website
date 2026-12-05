"""
Business logic and database operations for the Researchers & Faculty module.
Reuses public.people, public.person_roles, public.person_pods, public.pods,
and Supabase Storage for profile images.
"""

import logging
import re
from typing import Any, Dict, List, Optional
from uuid import UUID, uuid4

try:
    from postgrest.exceptions import APIError
except ImportError:  # pragma: no cover - fallback when postgrest is unavailable
    class APIError(Exception):
        code: Optional[str] = None

from app.core.config import settings
from app.database.connection import get_supabase_admin_client, get_supabase_client
from app.schemas.people import (
    PersonCreate,
    PersonPodAssignmentInput,
    PersonRoleInput,
    PersonRoleUpdate,
    PersonUpdate,
    normalize_interest_list,
    normalize_slug,
)

logger = logging.getLogger("aiac.people")

VALID_ROLE_TYPES: List[str] = ["leadership", "council_lead", "pod_anchor", "researcher"]
_PERSON_SELECT = (
    "*, "
    "person_roles(id, role_type, role_title, is_primary, created_at), "
    "person_pods(pod_id, assignment_role, pods(id, slug, number, name))"
)

_IMAGE_SIGNATURES = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
}


class PersonNotFoundError(LookupError):
    """Raised when a requested person, role, or interest does not exist."""


class PersonConflictError(ValueError):
    """Raised on uniqueness conflicts such as duplicate slug or role."""


class PersonValidationError(ValueError):
    """Raised when relational references (e.g., pod_id) fail validation."""


class PersonUploadError(ValueError):
    """Raised when an uploaded profile image fails validation or storage rules."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def _is_valid_uuid(value: str) -> bool:
    try:
        UUID(str(value))
        return True
    except (ValueError, TypeError):
        return False


def _format_person(row: Dict[str, Any]) -> Dict[str, Any]:
    """Transform a raw Supabase people row with embedded relations into PersonOut shape."""
    raw_roles = row.get("person_roles") or []
    sorted_roles = sorted(
        raw_roles,
        key=lambda r: (not bool(r.get("is_primary", False)), str(r.get("created_at") or "")),
    )

    roles = [
        {
            "id": str(r["id"]),
            "role_type": r["role_type"],
            "role_title": r["role_title"],
            "is_primary": bool(r.get("is_primary", False)),
            "created_at": r.get("created_at"),
        }
        for r in sorted_roles
    ]

    primary_role = next((r for r in roles if r["is_primary"]), roles[0] if roles else None)

    raw_pods = row.get("person_pods") or []
    pod_assignments = []
    for entry in raw_pods:
        pod_meta = entry.get("pods") or {}
        pod_assignments.append(
            {
                "pod_id": str(entry["pod_id"]),
                "assignment_role": entry["assignment_role"],
                "pod_slug": pod_meta.get("slug"),
                "pod_name": pod_meta.get("name"),
                "pod_number": pod_meta.get("number"),
            }
        )

    return {
        "id": str(row["id"]),
        "slug": row["slug"],
        "name": row["name"],
        "category": row.get("category"),
        "affiliation": row.get("affiliation"),
        "assigned_pod_label": row.get("assigned_pod_label"),
        "designation": primary_role["role_title"] if primary_role else None,
        "primary_role_type": primary_role["role_type"] if primary_role else None,
        "interests": row.get("interests") or [],
        "bio": row.get("bio"),
        "github_url": row.get("github_url"),
        "links": row.get("links") or {},
        "avatar_url": row.get("avatar_url"),
        "roles": roles,
        "pod_assignments": pod_assignments,
        "created_at": row.get("created_at"),
        "updated_at": row.get("updated_at"),
    }


def _pod_label_matches_filter(label: Optional[str], target_pod: str) -> bool:
    """Fallback matcher for profiles that store a pod label (e.g. 'Pod 01: ...') without person_pods."""
    if not label:
        return False
    normalized_label = label.strip().lower()
    if target_pod in normalized_label:
        return True
    slug_match = re.match(r"^pod[-_\s]?(\d{1,2})$", target_pod)
    if slug_match:
        pod_num = slug_match.group(1).zfill(2)
        if re.search(rf"\bpod\s*0*{int(pod_num)}\b", normalized_label) or f"pod-{pod_num}" in normalized_label:
            return True
    return False


def _matches_filters(
    person: Dict[str, Any],
    role_type: Optional[str],
    category: Optional[str],
    pod_id: Optional[str],
    interest: Optional[str],
    search: Optional[str],
) -> bool:
    if role_type:
        if not any(r["role_type"] == role_type for r in person["roles"]):
            return False

    if category:
        if (person.get("category") or "").strip().lower() != category.strip().lower():
            return False

    if pod_id:
        target_pod = pod_id.strip().lower()
        has_relational_match = any(
            pa["pod_id"].lower() == target_pod
            or (pa.get("pod_slug") or "").lower() == target_pod
            for pa in person["pod_assignments"]
        )
        has_label_match = _pod_label_matches_filter(person.get("assigned_pod_label"), target_pod)
        if not (has_relational_match or has_label_match):
            return False

    if interest:
        target_interest = interest.strip().lower()
        if not any(tag.lower() == target_interest for tag in person["interests"]):
            return False

    if search:
        q = search.strip().lower()
        haystack = " ".join(
            [
                person.get("name") or "",
                person.get("slug") or "",
                person.get("category") or "",
                person.get("affiliation") or "",
                person.get("assigned_pod_label") or "",
                person.get("designation") or "",
                " ".join(r.get("role_title") or "" for r in person.get("roles") or []),
                person.get("bio") or "",
                " ".join(person.get("interests") or []),
            ]
        ).lower()
        if q not in haystack:
            return False

    return True


def _fetch_person_row(client: Any, identifier: str) -> Dict[str, Any]:
    """Fetch a single raw people row by UUID or slug."""
    field = "id" if _is_valid_uuid(identifier) else "slug"
    lookup_value = identifier.strip() if field == "id" else identifier.strip().lower()

    response = (
        client.table("people")
        .select(_PERSON_SELECT)
        .eq(field, lookup_value)
        .execute()
    )

    if not response.data:
        raise PersonNotFoundError("Researcher or faculty profile not found.")

    return response.data[0]


def _handle_postgrest_write_error(exc: APIError, context: str) -> None:
    code = getattr(exc, "code", None)
    if code == "23505":
        raise PersonConflictError(f"{context} already exists.") from exc
    if code == "23503":
        raise PersonValidationError(f"Invalid reference provided for {context}.") from exc
    logger.exception("Database rejected %s.", context)
    raise RuntimeError(f"Unable to save {context}.") from exc


def _resolve_pod_ids(client: Any, assignments: List[PersonPodAssignmentInput]) -> Dict[str, str]:
    """Resolve any pod_slug entries into public.pods UUIDs."""
    slugs = sorted({item.pod_slug for item in assignments if item.pod_id is None and item.pod_slug})
    if not slugs:
        return {}

    resp = client.table("pods").select("id, slug").in_("slug", slugs).execute()
    slug_map = {str(row["slug"]).lower(): str(row["id"]) for row in (resp.data or [])}

    missing = [slug for slug in slugs if slug.lower() not in slug_map]
    if missing:
        raise PersonValidationError(f"Unknown pod slug(s): {', '.join(missing)}")

    return slug_map


def _sync_pod_assignments(
    client: Any,
    person_id: str,
    assignments: List[PersonPodAssignmentInput],
    replace_existing: bool,
) -> None:
    slug_map = _resolve_pod_ids(client, assignments) if assignments else {}

    if replace_existing:
        client.table("person_pods").delete().eq("person_id", person_id).execute()

    if not assignments:
        return

    deduped: Dict[tuple[str, str], Dict[str, str]] = {}
    for item in assignments:
        pod_id_str = str(item.pod_id) if item.pod_id is not None else slug_map[item.pod_slug.lower()]
        deduped[(pod_id_str, item.assignment_role)] = {
            "person_id": person_id,
            "pod_id": pod_id_str,
            "assignment_role": item.assignment_role,
        }

    client.table("person_pods").insert(list(deduped.values())).execute()


def _detect_image_format(file_bytes: bytes) -> Optional[str]:
    """Identify image MIME type from binary magic bytes."""
    if file_bytes.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if file_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(file_bytes) >= 12 and file_bytes[:4] == b"RIFF" and file_bytes[8:12] == b"WEBP":
        return "image/webp"
    return None


def _validate_avatar_bytes(file_bytes: bytes, content_type: Optional[str]) -> tuple[str, str]:
    """Validate avatar size, magic bytes, and declared MIME type."""
    if not file_bytes:
        raise PersonUploadError("Uploaded image file is empty.", status_code=400)

    if len(file_bytes) > settings.MAX_AVATAR_SIZE_BYTES:
        max_mb = max(1, settings.MAX_AVATAR_SIZE_BYTES // (1024 * 1024))
        raise PersonUploadError(
            f"Profile image exceeds the maximum allowed size of {max_mb} MB.",
            status_code=413,
        )

    detected_mime = _detect_image_format(file_bytes)
    if not detected_mime:
        raise PersonUploadError(
            "Unsupported image file. Allowed formats: JPEG, PNG, WebP.",
            status_code=415,
        )

    if content_type:
        normalized_ct = content_type.split(";")[0].strip().lower()
        if normalized_ct == "image/jpg":
            normalized_ct = "image/jpeg"
        if normalized_ct and normalized_ct != "application/octet-stream" and normalized_ct != detected_mime:
            raise PersonUploadError(
                "Uploaded file bytes do not match the declared image content type.",
                status_code=415,
            )

    return detected_mime, _IMAGE_SIGNATURES[detected_mime]


def _extract_public_url(url_result: Any) -> str:
    if isinstance(url_result, str) and url_result.strip():
        return url_result.strip()
    if isinstance(url_result, dict):
        candidate = (
            url_result.get("publicUrl")
            or url_result.get("public_url")
            or (url_result.get("data") or {}).get("publicUrl")
            or (url_result.get("data") or {}).get("public_url")
        )
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    raise RuntimeError("Supabase Storage did not return a public avatar URL.")


def _remove_storage_object(client: Any, storage_path: Optional[str]) -> None:
    if not storage_path:
        return
    try:
        client.storage.from_(settings.PROFILE_IMAGE_BUCKET).remove([storage_path])
    except Exception:
        logger.warning("Failed to remove old profile image from storage: %s", storage_path)


def list_people(
    role_type: Optional[str] = None,
    category: Optional[str] = None,
    pod_id: Optional[str] = None,
    interest: Optional[str] = None,
    search: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Fetch all researcher and faculty profiles with optional filters."""
    client = get_supabase_client()
    response = (
        client.table("people")
        .select(_PERSON_SELECT)
        .order("created_at", desc=False)
        .execute()
    )

    rows = response.data or []
    formatted = [_format_person(row) for row in rows]
    return [
        person
        for person in formatted
        if _matches_filters(person, role_type, category, pod_id, interest, search)
    ]


def get_person(identifier: str) -> Dict[str, Any]:
    """Fetch an individual profile by UUID or slug."""
    client = get_supabase_client()
    row = _fetch_person_row(client, identifier)
    return _format_person(row)


def create_person(payload: PersonCreate) -> Dict[str, Any]:
    """Create a new researcher or faculty profile with optional roles and pods."""
    client = get_supabase_admin_client()
    slug = payload.slug or normalize_slug(payload.name)

    person_data = {
        "slug": slug,
        "name": payload.name,
        "category": payload.category,
        "affiliation": payload.affiliation,
        "assigned_pod_label": payload.assigned_pod_label,
        "interests": payload.interests,
        "bio": payload.bio,
        "github_url": payload.github_url,
        "links": payload.links,
        "avatar_url": payload.avatar_url,
    }

    try:
        response = client.table("people").insert(person_data).execute()
    except APIError as exc:
        _handle_postgrest_write_error(exc, "profile slug")

    if not response.data:
        raise RuntimeError("Profile creation returned no data.")

    person_id = str(response.data[0]["id"])

    try:
        if payload.roles:
            has_primary = any(role.is_primary for role in payload.roles)
            role_rows = []
            for idx, role in enumerate(payload.roles):
                role_rows.append(
                    {
                        "person_id": person_id,
                        "role_type": role.role_type,
                        "role_title": role.role_title,
                        "is_primary": role.is_primary if has_primary else (idx == 0),
                    }
                )
            client.table("person_roles").insert(role_rows).execute()

        if payload.pod_assignments:
            _sync_pod_assignments(
                client,
                person_id=person_id,
                assignments=payload.pod_assignments,
                replace_existing=False,
            )
    except APIError as exc:
        client.table("people").delete().eq("id", person_id).execute()
        _handle_postgrest_write_error(exc, "profile role or pod assignment")
    except Exception:
        client.table("people").delete().eq("id", person_id).execute()
        raise

    return _format_person(_fetch_person_row(client, person_id))


def update_person(person_id: str, payload: PersonUpdate) -> Dict[str, Any]:
    """Update an existing researcher or faculty profile."""
    client = get_supabase_admin_client()
    existing_row = _fetch_person_row(client, person_id)

    scalar_fields = payload.model_fields_set - {"pod_assignments"}
    update_data = {
        field: getattr(payload, field)
        for field in scalar_fields
    }

    old_avatar_to_cleanup: Optional[str] = None
    if (
        "avatar_url" in payload.model_fields_set
        and existing_row.get("avatar_path")
        and payload.avatar_url != existing_row.get("avatar_url")
    ):
        update_data["avatar_path"] = None
        old_avatar_to_cleanup = existing_row.get("avatar_path")

    try:
        if update_data:
            client.table("people").update(update_data).eq("id", person_id).execute()

        if "pod_assignments" in payload.model_fields_set:
            _sync_pod_assignments(
                client,
                person_id=person_id,
                assignments=payload.pod_assignments or [],
                replace_existing=True,
            )
    except APIError as exc:
        _handle_postgrest_write_error(exc, "profile update")

    if old_avatar_to_cleanup:
        _remove_storage_object(client, old_avatar_to_cleanup)

    return _format_person(_fetch_person_row(client, person_id))


def delete_person(person_id: str) -> None:
    """Delete a researcher or faculty profile and clean up any stored avatar."""
    client = get_supabase_admin_client()
    existing_row = _fetch_person_row(client, person_id)
    client.table("people").delete().eq("id", person_id).execute()
    _remove_storage_object(client, existing_row.get("avatar_path"))


def upload_person_avatar(
    person_id: str,
    file_bytes: bytes,
    content_type: Optional[str],
    filename: Optional[str] = None,
) -> Dict[str, Any]:
    """Validate and upload a profile image to Supabase Storage, replacing any prior stored file."""
    client = get_supabase_admin_client()
    existing_row = _fetch_person_row(client, person_id)

    verified_mime, ext = _validate_avatar_bytes(file_bytes, content_type)
    storage_path = f"people/{person_id}/{uuid4().hex}.{ext}"

    bucket = client.storage.from_(settings.PROFILE_IMAGE_BUCKET)
    bucket.upload(
        path=storage_path,
        file=file_bytes,
        file_options={"content-type": verified_mime, "upsert": "true"},
    )
    public_url = _extract_public_url(bucket.get_public_url(storage_path))

    try:
        (
            client.table("people")
            .update({"avatar_url": public_url, "avatar_path": storage_path})
            .eq("id", person_id)
            .execute()
        )
    except Exception:
        _remove_storage_object(client, storage_path)
        raise

    old_path = existing_row.get("avatar_path")
    if old_path and old_path != storage_path:
        _remove_storage_object(client, old_path)

    return _format_person(_fetch_person_row(client, person_id))


def delete_person_avatar(person_id: str) -> Dict[str, Any]:
    """Remove a stored profile image from Supabase Storage and clear avatar fields."""
    client = get_supabase_admin_client()
    existing_row = _fetch_person_row(client, person_id)

    old_path = existing_row.get("avatar_path")
    (
        client.table("people")
        .update({"avatar_url": None, "avatar_path": None})
        .eq("id", person_id)
        .execute()
    )
    _remove_storage_object(client, old_path)

    return _format_person(_fetch_person_row(client, person_id))


def replace_interests(person_id: str, interests: List[str]) -> Dict[str, Any]:
    """Replace all research interests on a profile."""
    client = get_supabase_admin_client()
    _fetch_person_row(client, person_id)
    client.table("people").update({"interests": interests}).eq("id", person_id).execute()
    return _format_person(_fetch_person_row(client, person_id))


def add_interest(person_id: str, interest: str) -> Dict[str, Any]:
    """Add a single research interest tag if not already present."""
    client = get_supabase_admin_client()
    row = _fetch_person_row(client, person_id)
    existing = list(row.get("interests") or [])
    updated = normalize_interest_list([*existing, interest])

    if updated != existing:
        client.table("people").update({"interests": updated}).eq("id", person_id).execute()

    return _format_person(_fetch_person_row(client, person_id))


def remove_interest(person_id: str, interest: str) -> Dict[str, Any]:
    """Remove a research interest tag (case-insensitive match) from a profile."""
    client = get_supabase_admin_client()
    row = _fetch_person_row(client, person_id)
    existing = list(row.get("interests") or [])
    target = interest.strip().lower()
    remaining = [tag for tag in existing if tag.lower() != target]

    if len(remaining) == len(existing):
        raise PersonNotFoundError("Research interest not found on this profile.")

    client.table("people").update({"interests": remaining}).eq("id", person_id).execute()
    return _format_person(_fetch_person_row(client, person_id))


def list_all_interests() -> List[str]:
    """Return all unique research interest tags across all profiles."""
    client = get_supabase_client()
    response = client.table("people").select("interests").execute()
    collected: List[str] = []
    for row in response.data or []:
        collected.extend(row.get("interests") or [])
    return sorted(normalize_interest_list(collected), key=str.lower)


def list_pods() -> List[Dict[str, Any]]:
    """Return available research pods for filtering and person_pods assignment."""
    client = get_supabase_client()
    response = (
        client.table("pods")
        .select("id, slug, number, name")
        .order("number", desc=False)
        .execute()
    )
    return [
        {
            "id": str(row["id"]),
            "slug": row["slug"],
            "number": row["number"],
            "name": row["name"],
        }
        for row in (response.data or [])
    ]


def add_role(person_id: str, role_data: PersonRoleInput) -> Dict[str, Any]:
    """Assign a new role/designation to a profile in public.person_roles."""
    client = get_supabase_admin_client()
    existing_row = _fetch_person_row(client, person_id)
    existing_roles = existing_row.get("person_roles") or []

    make_primary = role_data.is_primary or len(existing_roles) == 0

    try:
        if make_primary and existing_roles:
            (
                client.table("person_roles")
                .update({"is_primary": False})
                .eq("person_id", person_id)
                .eq("is_primary", True)
                .execute()
            )

        client.table("person_roles").insert(
            {
                "person_id": person_id,
                "role_type": role_data.role_type,
                "role_title": role_data.role_title,
                "is_primary": make_primary,
            }
        ).execute()
    except APIError as exc:
        _handle_postgrest_write_error(exc, "person role / designation")

    return _format_person(_fetch_person_row(client, person_id))


def update_role(person_id: str, role_id: str, role_data: PersonRoleUpdate) -> Dict[str, Any]:
    """Update an existing role/designation on a profile."""
    client = get_supabase_admin_client()
    _fetch_person_row(client, person_id)

    existing_resp = (
        client.table("person_roles")
        .select("*")
        .eq("id", role_id)
        .eq("person_id", person_id)
        .execute()
    )
    if not existing_resp.data:
        raise PersonNotFoundError("Role or designation not found for this profile.")

    update_fields = {
        field: getattr(role_data, field)
        for field in role_data.model_fields_set
    }

    try:
        if update_fields.get("is_primary") is True:
            (
                client.table("person_roles")
                .update({"is_primary": False})
                .eq("person_id", person_id)
                .eq("is_primary", True)
                .neq("id", role_id)
                .execute()
            )

        client.table("person_roles").update(update_fields).eq("id", role_id).eq(
            "person_id", person_id
        ).execute()
    except APIError as exc:
        _handle_postgrest_write_error(exc, "person role / designation")

    return _format_person(_fetch_person_row(client, person_id))


def delete_role(person_id: str, role_id: str) -> Dict[str, Any]:
    """Remove a role/designation from a profile, promoting a fallback primary role if needed."""
    client = get_supabase_admin_client()
    _fetch_person_row(client, person_id)

    existing_resp = (
        client.table("person_roles")
        .select("id, is_primary")
        .eq("id", role_id)
        .eq("person_id", person_id)
        .execute()
    )
    if not existing_resp.data:
        raise PersonNotFoundError("Role or designation not found for this profile.")

    deleted_was_primary = bool(existing_resp.data[0].get("is_primary", False))

    client.table("person_roles").delete().eq("id", role_id).eq(
        "person_id", person_id
    ).execute()

    if deleted_was_primary:
        remaining_resp = (
            client.table("person_roles")
            .select("id")
            .eq("person_id", person_id)
            .order("created_at", desc=False)
            .execute()
        )
        if remaining_resp.data:
            next_primary_id = remaining_resp.data[0]["id"]
            client.table("person_roles").update({"is_primary": True}).eq(
                "id", next_primary_id
            ).eq("person_id", person_id).execute()

    return _format_person(_fetch_person_row(client, person_id))


def list_designations() -> Dict[str, List[str]]:
    """Return valid role types and existing designation titles from public.person_roles."""
    client = get_supabase_client()
    response = client.table("person_roles").select("role_title").execute()
    seen: Dict[str, str] = {}
    for row in response.data or []:
        title = (row.get("role_title") or "").strip()
        if title and title.lower() not in seen:
            seen[title.lower()] = title

    return {
        "role_types": list(VALID_ROLE_TYPES),
        "designations": sorted(seen.values(), key=str.lower),
    }
