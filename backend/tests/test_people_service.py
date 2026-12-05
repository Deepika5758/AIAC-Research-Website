"""
Unit tests for people_service business logic (image validation/storage,
pod assignment & filtering, and primary/secondary role lifecycle).
"""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.schemas.people import PersonPodAssignmentInput, PersonRoleInput
from app.services import people_service
from app.services.people_service import (
    PersonUploadError,
    PersonValidationError,
    _matches_filters,
    _resolve_pod_ids,
    _validate_avatar_bytes,
    add_role,
    delete_person,
    delete_person_avatar,
    delete_role,
    upload_person_avatar,
)


class _TableChain:
    """Minimal fluent query chain mock for Supabase PostgREST calls."""

    def __init__(self, responses):
        self._responses = responses
        self._op = "select"

    def select(self, *_args, **_kwargs):
        return self

    def insert(self, payload):
        self._op = "insert"
        self._payload = payload
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = payload
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, *_args, **_kwargs):
        return self

    def neq(self, *_args, **_kwargs):
        return self

    def in_(self, *_args, **_kwargs):
        return self

    def order(self, *_args, **_kwargs):
        return self

    def execute(self):
        if callable(self._responses):
            return self._responses(self._op, getattr(self, "_payload", None))
        val = self._responses.pop(0) if isinstance(self._responses, list) else self._responses
        return SimpleNamespace(data=val)


class TestPeopleService(unittest.TestCase):
    def setUp(self):
        self.person_id = str(uuid4())
        self.role_primary_id = str(uuid4())
        self.role_secondary_id = str(uuid4())
        self.sample_row = {
            "id": self.person_id,
            "slug": "darshan-k",
            "name": "Darshan K.",
            "category": "Student Cadre",
            "affiliation": "Department of CSE",
            "assigned_pod_label": "Pod 01: Regional NLP & Indic LLMs",
            "interests": ["Kannada NLP"],
            "bio": "Pod anchor for NLP.",
            "github_url": "https://github.com/aiac-lab",
            "links": {},
            "avatar_url": "https://example.supabase.co/storage/v1/object/public/profile-images/old.png",
            "avatar_path": f"people/{self.person_id}/old.png",
            "person_roles": [
                {
                    "id": self.role_primary_id,
                    "role_type": "pod_anchor",
                    "role_title": "Pod Anchor",
                    "is_primary": True,
                    "created_at": "2026-01-01T00:00:00Z",
                },
                {
                    "id": self.role_secondary_id,
                    "role_type": "council_lead",
                    "role_title": "Documentation Council Lead",
                    "is_primary": False,
                    "created_at": "2026-01-02T00:00:00Z",
                },
            ],
            "person_pods": [],
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z",
        }

    def test_validate_avatar_bytes_magic_signatures(self):
        self.assertEqual(_validate_avatar_bytes(b"\xff\xd8\xff\xe0abc", "image/jpeg"), ("image/jpeg", "jpg"))
        self.assertEqual(_validate_avatar_bytes(b"\x89PNG\r\n\x1a\nabc", "image/png"), ("image/png", "png"))
        self.assertEqual(_validate_avatar_bytes(b"RIFF1234WEBPabc", "image/webp"), ("image/webp", "webp"))

        with self.assertRaises(PersonUploadError) as empty_ctx:
            _validate_avatar_bytes(b"", "image/png")
        self.assertEqual(empty_ctx.exception.status_code, 400)

        with self.assertRaises(PersonUploadError) as bad_magic:
            _validate_avatar_bytes(b"not-an-image", "image/jpeg")
        self.assertEqual(bad_magic.exception.status_code, 415)

        with self.assertRaises(PersonUploadError) as mismatch:
            _validate_avatar_bytes(b"\x89PNG\r\n\x1a\nabc", "image/jpeg")
        self.assertEqual(mismatch.exception.status_code, 415)

        with patch.object(people_service.settings, "MAX_AVATAR_SIZE_BYTES", 4):
            with self.assertRaises(PersonUploadError) as too_big:
                _validate_avatar_bytes(b"\xff\xd8\xff\xe0\x00", "image/jpeg")
            self.assertEqual(too_big.exception.status_code, 413)

    @patch("app.services.people_service.get_supabase_admin_client")
    def test_upload_avatar_replaces_old_storage_object(self, mock_admin_factory):
        updated_row = {
            **self.sample_row,
            "avatar_url": "https://example.supabase.co/storage/v1/object/public/profile-images/new.png",
            "avatar_path": f"people/{self.person_id}/new.png",
        }
        people_responses = [[self.sample_row], [updated_row], [updated_row]]

        mock_bucket = MagicMock()
        mock_bucket.get_public_url.return_value = updated_row["avatar_url"]

        mock_client = MagicMock()
        mock_client.table.return_value = _TableChain(people_responses)
        mock_client.storage.from_.return_value = mock_bucket
        mock_admin_factory.return_value = mock_client

        result = upload_person_avatar(
            self.person_id,
            b"\x89PNG\r\n\x1a\nvalidpngdata",
            "image/png",
            "avatar.png",
        )

        self.assertEqual(result["avatar_url"], updated_row["avatar_url"])
        mock_bucket.upload.assert_called_once()
        mock_bucket.remove.assert_called_once_with([f"people/{self.person_id}/old.png"])

    @patch("app.services.people_service.get_supabase_admin_client")
    def test_delete_avatar_clears_db_and_removes_storage_object(self, mock_admin_factory):
        cleared_row = {**self.sample_row, "avatar_url": None, "avatar_path": None}
        people_responses = [[self.sample_row], [cleared_row], [cleared_row]]

        mock_bucket = MagicMock()
        mock_client = MagicMock()
        mock_client.table.return_value = _TableChain(people_responses)
        mock_client.storage.from_.return_value = mock_bucket
        mock_admin_factory.return_value = mock_client

        result = delete_person_avatar(self.person_id)
        self.assertIsNone(result["avatar_url"])
        mock_bucket.remove.assert_called_once_with([f"people/{self.person_id}/old.png"])

    @patch("app.services.people_service.get_supabase_admin_client")
    def test_delete_person_cleans_up_avatar_storage(self, mock_admin_factory):
        people_responses = [[self.sample_row], []]
        mock_bucket = MagicMock()
        mock_client = MagicMock()
        mock_client.table.return_value = _TableChain(people_responses)
        mock_client.storage.from_.return_value = mock_bucket
        mock_admin_factory.return_value = mock_client

        delete_person(self.person_id)
        mock_bucket.remove.assert_called_once_with([f"people/{self.person_id}/old.png"])

    def test_pod_filter_matches_both_relational_and_label(self):
        formatted = people_service._format_person(self.sample_row)
        self.assertTrue(_matches_filters(formatted, None, None, "pod-01", None, None))
        self.assertFalse(_matches_filters(formatted, None, None, "pod-02", None, None))

        rel_row = {
            **self.sample_row,
            "assigned_pod_label": None,
            "person_pods": [
                {
                    "pod_id": "11111111-1111-1111-1111-111111111111",
                    "assignment_role": "pod_anchor",
                    "pods": {"id": "11111111-1111-1111-1111-111111111111", "slug": "pod-02", "number": "02", "name": "Edge AI"},
                }
            ],
        }
        rel_formatted = people_service._format_person(rel_row)
        self.assertTrue(_matches_filters(rel_formatted, None, None, "pod-02", None, None))
        self.assertTrue(_matches_filters(rel_formatted, None, None, "11111111-1111-1111-1111-111111111111", None, None))

    def test_resolve_pod_ids_by_slug(self):
        pod_uuid = str(uuid4())
        mock_client = MagicMock()
        mock_client.table.return_value = _TableChain([[{"id": pod_uuid, "slug": "pod-01"}]])

        slug_map = _resolve_pod_ids(
            mock_client,
            [PersonPodAssignmentInput(pod_slug="pod-01", assignment_role="researcher")],
        )
        self.assertEqual(slug_map["pod-01"], pod_uuid)

        mock_client.table.return_value = _TableChain([[]])
        with self.assertRaises(PersonValidationError):
            _resolve_pod_ids(
                mock_client,
                [PersonPodAssignmentInput(pod_slug="pod-99", assignment_role="researcher")],
            )

    @patch("app.services.people_service.get_supabase_admin_client")
    def test_add_first_role_promotes_to_primary_automatically(self, mock_admin_factory):
        row_without_roles = {**self.sample_row, "person_roles": []}
        inserted_payloads = []

        def table_handler(table_name):
            if table_name == "people":
                return _TableChain([[row_without_roles], [self.sample_row]])
            def on_roles(op, payload):
                if op == "insert":
                    inserted_payloads.append(payload)
                return SimpleNamespace(data=[])
            return _TableChain(on_roles)

        mock_client = MagicMock()
        mock_client.table.side_effect = table_handler
        mock_admin_factory.return_value = mock_client

        add_role(
            self.person_id,
            PersonRoleInput(role_type="researcher", role_title="Student Researcher", is_primary=False),
        )
        self.assertTrue(inserted_payloads[0]["is_primary"])

    @patch("app.services.people_service.get_supabase_admin_client")
    def test_delete_primary_role_promotes_remaining_secondary_role(self, mock_admin_factory):
        role_updates = []

        def table_handler(table_name):
            if table_name == "people":
                return _TableChain([[self.sample_row], [self.sample_row]])
            calls = {"count": 0}
            def on_roles(op, payload):
                calls["count"] += 1
                if op == "select" and calls["count"] == 1:
                    return SimpleNamespace(data=[{"id": self.role_primary_id, "is_primary": True}])
                if op == "select":
                    return SimpleNamespace(data=[{"id": self.role_secondary_id}])
                if op == "update":
                    role_updates.append(payload)
                return SimpleNamespace(data=[])
            return _TableChain(on_roles)

        mock_client = MagicMock()
        mock_client.table.side_effect = table_handler
        mock_admin_factory.return_value = mock_client

        delete_role(self.person_id, self.role_primary_id)
        self.assertEqual(role_updates, [{"is_primary": True}])


if __name__ == "__main__":
    unittest.main()
