"""
Unit tests for Researchers & Faculty (People) API endpoints and Supabase auth guards.
"""

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from uuid import uuid4

from fastapi.testclient import TestClient

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.main import app
from app.services.people_service import (
    PersonConflictError,
    PersonNotFoundError,
    PersonUploadError,
)


def _sample_person(person_id: str | None = None) -> dict:
    pid = person_id or str(uuid4())
    role_id = str(uuid4())
    return {
        "id": pid,
        "slug": "dr-ananya-rao",
        "name": "Dr. Ananya Rao",
        "category": "Faculty & Advisory",
        "affiliation": "Department of CSE, BMSIT",
        "assigned_pod_label": "All Pods",
        "designation": "Faculty Director",
        "primary_role_type": "leadership",
        "interests": ["Machine Learning", "Kannada NLP"],
        "bio": "Faculty director overseeing research integrity.",
        "github_url": "https://github.com/aiac-lab",
        "links": {},
        "avatar_url": None,
        "roles": [
            {
                "id": role_id,
                "role_type": "leadership",
                "role_title": "Faculty Director",
                "is_primary": True,
                "created_at": "2026-01-01T00:00:00Z",
            }
        ],
        "pod_assignments": [],
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }


def _mock_supabase_auth_user(role: str):
    mock_client = MagicMock()
    mock_client.auth.get_user.return_value = SimpleNamespace(
        user=SimpleNamespace(
            id=str(uuid4()),
            email="faculty@bmsit.in",
            app_metadata={"role": role},
        )
    )
    return mock_client


class TestPeopleAPI(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.person_id = str(uuid4())
        self.role_id = str(uuid4())
        self.valid_create_payload = {
            "name": "Dr. Ananya Rao",
            "category": "Faculty & Advisory",
            "affiliation": "Department of CSE, BMSIT",
            "assigned_pod_label": "All Pods",
            "interests": ["Machine Learning", "Kannada NLP"],
            "bio": "Faculty director overseeing research integrity.",
            "github_url": "https://github.com/aiac-lab",
            "roles": [
                {
                    "role_type": "leadership",
                    "role_title": "Faculty Director",
                    "is_primary": True,
                }
            ],
        }

    @patch("app.routers.people.list_people")
    def test_list_people_public_success(self, mock_list):
        sample = _sample_person(self.person_id)
        mock_list.return_value = [sample]

        response = self.client.get("/api/v1/people/?role_type=leadership")
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["total"], 1)
        self.assertEqual(body["items"][0]["designation"], "Faculty Director")
        mock_list.assert_called_once_with(
            role_type="leadership",
            category=None,
            pod_id=None,
            interest=None,
            search=None,
        )

    @patch("app.routers.people.get_person")
    def test_get_person_not_found_returns_404(self, mock_get):
        mock_get.side_effect = PersonNotFoundError("Researcher or faculty profile not found.")
        response = self.client.get("/api/v1/people/non-existent")
        self.assertEqual(response.status_code, 404)

    @patch("app.routers.people.list_all_interests")
    def test_get_interests_meta(self, mock_interests):
        mock_interests.return_value = ["Edge Vision", "Kannada NLP"]
        response = self.client.get("/api/v1/people/meta/interests")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"interests": ["Edge Vision", "Kannada NLP"]})

    @patch("app.routers.people.list_designations")
    def test_get_designations_meta(self, mock_designations):
        mock_designations.return_value = {
            "role_types": ["leadership", "council_lead", "pod_anchor", "researcher"],
            "designations": ["Faculty Director", "Pod Anchor"],
        }
        response = self.client.get("/api/v1/people/meta/designations")
        self.assertEqual(response.status_code, 200)
        self.assertIn("Faculty Director", response.json()["designations"])

    def test_create_person_requires_auth(self):
        response = self.client.post("/api/v1/people/", json=self.valid_create_payload)
        self.assertEqual(response.status_code, 401)

    @patch("app.core.security.get_supabase_client")
    def test_create_person_rejects_invalid_token(self, mock_get_client):
        mock_client = MagicMock()
        mock_client.auth.get_user.side_effect = RuntimeError("Invalid JWT")
        mock_get_client.return_value = mock_client

        response = self.client.post(
            "/api/v1/people/",
            json=self.valid_create_payload,
            headers={"Authorization": "Bearer bad-token"},
        )
        self.assertEqual(response.status_code, 401)

    @patch("app.core.security.get_supabase_client")
    def test_create_person_rejects_non_admin_role(self, mock_get_client):
        mock_get_client.return_value = _mock_supabase_auth_user("student")

        response = self.client.post(
            "/api/v1/people/",
            json=self.valid_create_payload,
            headers={"Authorization": "Bearer valid-student-token"},
        )
        self.assertEqual(response.status_code, 403)

    @patch("app.routers.people.create_person")
    @patch("app.core.security.get_supabase_client")
    def test_create_person_succeeds_for_faculty(self, mock_get_client, mock_create):
        mock_get_client.return_value = _mock_supabase_auth_user("faculty")
        mock_create.return_value = _sample_person(self.person_id)

        response = self.client.post(
            "/api/v1/people/",
            json=self.valid_create_payload,
            headers={"Authorization": "Bearer valid-faculty-token"},
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["id"], self.person_id)

    @patch("app.routers.people.create_person")
    @patch("app.core.security.get_supabase_client")
    def test_create_person_duplicate_slug_returns_409(self, mock_get_client, mock_create):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        mock_create.side_effect = PersonConflictError("profile slug already exists.")

        response = self.client.post(
            "/api/v1/people/",
            json=self.valid_create_payload,
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 409)

    @patch("app.routers.people.update_person")
    @patch("app.core.security.get_supabase_client")
    def test_update_person_succeeds_for_admin(self, mock_get_client, mock_update):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        updated = _sample_person(self.person_id)
        updated["bio"] = "Updated faculty bio."
        mock_update.return_value = updated

        response = self.client.put(
            f"/api/v1/people/{self.person_id}",
            json={"bio": "Updated faculty bio."},
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["bio"], "Updated faculty bio.")

    @patch("app.routers.people.delete_person")
    @patch("app.core.security.get_supabase_client")
    def test_delete_person_succeeds_for_admin(self, mock_get_client, mock_delete):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        mock_delete.return_value = None

        response = self.client.delete(
            f"/api/v1/people/{self.person_id}",
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["id"], self.person_id)

    @patch("app.routers.people.replace_interests")
    @patch("app.core.security.get_supabase_client")
    def test_replace_interests_succeeds(self, mock_get_client, mock_replace):
        mock_get_client.return_value = _mock_supabase_auth_user("faculty")
        updated = _sample_person(self.person_id)
        updated["interests"] = ["PEFT/LoRA", "Edge Vision"]
        mock_replace.return_value = updated

        response = self.client.put(
            f"/api/v1/people/{self.person_id}/interests",
            json={"interests": ["PEFT/LoRA", "Edge Vision"]},
            headers={"Authorization": "Bearer valid-faculty-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["interests"], ["PEFT/LoRA", "Edge Vision"])

    @patch("app.routers.people.remove_interest")
    @patch("app.core.security.get_supabase_client")
    def test_delete_interest_with_slash_query_param(self, mock_get_client, mock_remove):
        mock_get_client.return_value = _mock_supabase_auth_user("faculty")
        updated = _sample_person(self.person_id)
        updated["interests"] = ["Edge Vision"]
        mock_remove.return_value = updated

        response = self.client.delete(
            f"/api/v1/people/{self.person_id}/interests?interest=PEFT/LoRA",
            headers={"Authorization": "Bearer valid-faculty-token"},
        )
        self.assertEqual(response.status_code, 200)
        mock_remove.assert_called_once_with(self.person_id, "PEFT/LoRA")

    @patch("app.routers.people.add_role")
    @patch("app.core.security.get_supabase_client")
    def test_add_role_designation_succeeds(self, mock_get_client, mock_add_role):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        mock_add_role.return_value = _sample_person(self.person_id)

        response = self.client.post(
            f"/api/v1/people/{self.person_id}/roles",
            json={
                "role_type": "leadership",
                "role_title": "Associate Professor",
                "is_primary": True,
            },
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 201)

    @patch("app.routers.people.update_role")
    @patch("app.core.security.get_supabase_client")
    def test_update_role_designation_succeeds(self, mock_get_client, mock_update_role):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        mock_update_role.return_value = _sample_person(self.person_id)

        response = self.client.put(
            f"/api/v1/people/{self.person_id}/roles/{self.role_id}",
            json={"role_title": "Professor & Academic Director", "is_primary": True},
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 200)

    @patch("app.routers.people.delete_role")
    @patch("app.core.security.get_supabase_client")
    def test_delete_role_designation_succeeds(self, mock_get_client, mock_delete_role):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        mock_delete_role.return_value = _sample_person(self.person_id)

        response = self.client.delete(
            f"/api/v1/people/{self.person_id}/roles/{self.role_id}",
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 200)

    @patch("app.routers.people.list_pods")
    def test_get_pods_meta(self, mock_pods):
        mock_pods.return_value = [
            {"id": str(uuid4()), "slug": "pod-01", "number": "01", "name": "Regional NLP & Indic LLMs"}
        ]
        response = self.client.get("/api/v1/people/meta/pods")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["pods"][0]["slug"], "pod-01")

    @patch("app.routers.people.update_person")
    @patch("app.core.security.get_supabase_client")
    def test_patch_person_succeeds_for_admin(self, mock_get_client, mock_update):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        updated = _sample_person(self.person_id)
        updated["affiliation"] = "Department of AI & ML"
        mock_update.return_value = updated

        response = self.client.patch(
            f"/api/v1/people/{self.person_id}",
            json={"affiliation": "Department of AI & ML"},
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["affiliation"], "Department of AI & ML")

    def test_upload_avatar_requires_auth(self):
        response = self.client.post(
            f"/api/v1/people/{self.person_id}/avatar",
            files={"file": ("avatar.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
        )
        self.assertEqual(response.status_code, 401)

    @patch("app.routers.people.upload_person_avatar")
    @patch("app.core.security.get_supabase_client")
    def test_upload_avatar_succeeds_for_admin(self, mock_get_client, mock_upload):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        updated = _sample_person(self.person_id)
        updated["avatar_url"] = "https://example.supabase.co/storage/v1/object/public/profile-images/test.png"
        mock_upload.return_value = updated

        response = self.client.post(
            f"/api/v1/people/{self.person_id}/avatar",
            files={"file": ("avatar.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("profile-images/test.png", response.json()["avatar_url"])

    @patch("app.routers.people.upload_person_avatar")
    @patch("app.core.security.get_supabase_client")
    def test_upload_avatar_invalid_type_returns_415(self, mock_get_client, mock_upload):
        mock_get_client.return_value = _mock_supabase_auth_user("faculty")
        mock_upload.side_effect = PersonUploadError("Unsupported image file.", status_code=415)

        response = self.client.post(
            f"/api/v1/people/{self.person_id}/avatar",
            files={"file": ("notes.txt", b"hello", "text/plain")},
            headers={"Authorization": "Bearer valid-faculty-token"},
        )
        self.assertEqual(response.status_code, 415)

    @patch("app.routers.people.upload_person_avatar")
    @patch("app.core.security.get_supabase_client")
    def test_upload_avatar_too_large_returns_413(self, mock_get_client, mock_upload):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        mock_upload.side_effect = PersonUploadError("Too large.", status_code=413)

        response = self.client.post(
            f"/api/v1/people/{self.person_id}/avatar",
            files={"file": ("big.png", b"\x89PNG\r\n\x1a\nfake", "image/png")},
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 413)

    @patch("app.routers.people.delete_person_avatar")
    @patch("app.core.security.get_supabase_client")
    def test_delete_avatar_succeeds_for_admin(self, mock_get_client, mock_delete_avatar):
        mock_get_client.return_value = _mock_supabase_auth_user("admin")
        mock_delete_avatar.return_value = _sample_person(self.person_id)

        response = self.client.delete(
            f"/api/v1/people/{self.person_id}/avatar",
            headers={"Authorization": "Bearer valid-admin-token"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["avatar_url"])


if __name__ == "__main__":
    unittest.main()
