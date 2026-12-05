"""
Unit tests for Researchers & Faculty (People) Pydantic validation and normalization.
"""

import sys
import unittest
from pathlib import Path

from pydantic import ValidationError

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.schemas.people import (
    InterestAdd,
    InterestsUpdate,
    PersonCreate,
    PersonPodAssignmentInput,
    PersonRoleInput,
    PersonRoleUpdate,
    PersonUpdate,
    normalize_interest_list,
    normalize_slug,
)


class TestPeopleValidation(unittest.TestCase):
    def setUp(self):
        self.valid_person = {
            "name": "  Dr. Ananya Rao  ",
            "category": "Faculty & Advisory",
            "affiliation": "Department of CSE, BMSIT",
            "assigned_pod_label": "All Pods",
            "interests": ["  Machine Learning ", "machine learning", "Kannada NLP"],
            "bio": "Faculty director overseeing lab research.",
            "github_url": "https://github.com/aiac-lab",
            "links": {"scholar": "https://scholar.google.com/citations?user=test"},
            "roles": [
                {
                    "role_type": "leadership",
                    "role_title": "  Faculty Director  ",
                    "is_primary": True,
                }
            ],
        }

    def test_valid_person_create_normalizes_fields(self):
        person = PersonCreate(**self.valid_person)
        self.assertEqual(person.name, "Dr. Ananya Rao")
        self.assertEqual(person.interests, ["Machine Learning", "Kannada NLP"])
        self.assertEqual(person.roles[0].role_title, "Faculty Director")

    def test_slug_normalization(self):
        self.assertEqual(normalize_slug("  Dr. Ananya Rao! "), "dr-ananya-rao")
        person = PersonCreate(**{**self.valid_person, "slug": " Dr Ananya Rao "})
        self.assertEqual(person.slug, "dr-ananya-rao")

    def test_invalid_slug_rejected(self):
        with self.assertRaises(ValidationError):
            PersonCreate(**{**self.valid_person, "slug": "!!!"})

    def test_invalid_github_url_rejected(self):
        with self.assertRaises(ValidationError):
            PersonCreate(**{**self.valid_person, "github_url": "ftp://github.com/test"})

    def test_invalid_avatar_url_rejected(self):
        with self.assertRaises(ValidationError):
            PersonCreate(**{**self.valid_person, "avatar_url": "/relative/path.png"})

    def test_multiple_primary_roles_rejected(self):
        data = {
            **self.valid_person,
            "roles": [
                {"role_type": "leadership", "role_title": "Faculty Director", "is_primary": True},
                {"role_type": "pod_anchor", "role_title": "Pod Anchor", "is_primary": True},
            ],
        }
        with self.assertRaises(ValidationError):
            PersonCreate(**data)

    def test_invalid_role_type_rejected(self):
        with self.assertRaises(ValidationError):
            PersonRoleInput(role_type="guest", role_title="Visitor")

    def test_extra_field_rejected(self):
        with self.assertRaises(ValidationError):
            PersonCreate(**{**self.valid_person, "is_admin": True})

    def test_empty_person_update_rejected(self):
        with self.assertRaises(ValidationError):
            PersonUpdate()

    def test_empty_role_update_rejected(self):
        with self.assertRaises(ValidationError):
            PersonRoleUpdate()

    def test_interests_normalization(self):
        result = normalize_interest_list(["  PEFT/LoRA ", "peft/lora", "Edge   Vision"])
        self.assertEqual(result, ["PEFT/LoRA", "Edge Vision"])

        payload = InterestsUpdate(interests=["NLP", "nlp", "CV"])
        self.assertEqual(payload.interests, ["NLP", "CV"])

        tag = InterestAdd(interest="  Agentic   AI ")
        self.assertEqual(tag.interest, "Agentic AI")

    def test_pod_assignment_accepts_slug_or_uuid_and_rejects_neither(self):
        by_slug = PersonPodAssignmentInput(pod_slug=" POD-01 ", assignment_role="researcher")
        self.assertEqual(by_slug.pod_slug, "pod-01")
        with self.assertRaises(ValidationError):
            PersonPodAssignmentInput(assignment_role="researcher")

    def test_multiple_roles_with_single_primary_allowed(self):
        data = {
            **self.valid_person,
            "roles": [
                {"role_type": "leadership", "role_title": "Faculty Director", "is_primary": True},
                {"role_type": "council_lead", "role_title": "Ethics Council Lead", "is_primary": False},
            ],
        }
        person = PersonCreate(**data)
        self.assertEqual(len(person.roles), 2)


if __name__ == "__main__":
    unittest.main()
