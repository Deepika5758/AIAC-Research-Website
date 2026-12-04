"""
Business logic and database operations for the Researchers & Faculty module.
Reuses public.people, public.person_roles, and public.person_pods.
"""

import logging
from typing import Any, Dict, List, Optional
from uuid import UUID

try:
    from postgrest.exceptions import APIError
except ImportError:  # pragma: no cover - fallback when postgrest is unavailable
    class APIError(Exception):
        code: Optional[str] = None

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


class PersonNotFoundError(LookupError):
    """Raised when a requested person, role, or interest does not exist."""


class PersonConflictError(ValueError):
    """Raised on uniqueness conflicts such as duplicate slug or role."""


class PersonValidationError(ValueError):
    """Raised when relational references (e.g., pod_id) fail validation."""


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
        if not any(
            pa["pod_id"].lower() == target_pod
            or (pa.get("pod_slug") or "").lower() == target_pod
            for pa in person["pod_assignments"]
        ):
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
                person.get("designation") or "",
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


def _sync_pod_assignments(
    client: Any,
    person_id: str,
    assignments: List[PersonPodAssignmentInput],
    replace_existing: bool,
) -> None:
    if replace_existing:
        client.table("person_pods").delete().eq("person_id", person_id).execute()

    if not assignments:
        return

    deduped: Dict[tuple[str, str], Dict[str, str]] = {}
    for item in assignments:
        pod_id_str = str(item.pod_id)
        deduped[(pod_id_str, item.assignment_role)] = {
            "person_id": person_id,
            "pod_id": pod_id_str,
            "assignment_role": item.assignment_role,
        }

    client.table("person_pods").insert(list(deduped.values())).execute()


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
        # Roll back the parent row so partial profiles are not left behind
        client.table("people").delete().eq("id", person_id).execute()
        _handle_postgrest_write_error(exc, "profile role or pod assignment")
    except Exception:
        client.table("people").delete().eq("id", person_id).execute()
        raise

    return _format_person(_fetch_person_row(client, person_id))


def update_person(person_id: str, payload: PersonUpdate) -> Dict[str, Any]:
    """Update an existing researcher or faculty profile."""
    client = get_supabase_admin_client()
    _fetch_person_row(client, person_id)

    scalar_fields = payload.model_fields_set - {"pod_assignments"}
    update_data = {
        field: getattr(payload, field)
        for field in scalar_fields
    }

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

    return _format_person(_fetch_person_row(client, person_id))


def delete_person(person_id: str) -> None:
    """Delete a researcher or faculty profile (cascades roles and pod links)."""
    client = get_supabase_admin_client()
    _fetch_person_row(client, person_id)
    client.table("people").delete().eq("id", person_id).execute()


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


def add_role(person_id: str, role_data: PersonRoleInput) -> Dict[str, Any]:
    """Assign a new role/designation to a profile in public.person_roles."""
    client = get_supabase_admin_client()
    _fetch_person_row(client, person_id)

    try:
        if role_data.is_primary:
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
                "is_primary": role_data.is_primary,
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
    """Remove a role/designation from a profile."""
    client = get_supabase_admin_client()
    _fetch_person_row(client, person_id)

    existing_resp = (
        client.table("person_roles")
        .select("id")
        .eq("id", role_id)
        .eq("person_id", person_id)
        .execute()
    )
    if not existing_resp.data:
        raise PersonNotFoundError("Role or designation not found for this profile.")

    client.table("person_roles").delete().eq("id", role_id).eq(
        "person_id", person_id
    ).execute()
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
