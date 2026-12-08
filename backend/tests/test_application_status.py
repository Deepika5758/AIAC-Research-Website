"""Tests for the proposed application status transition matrix (pure policy)."""

import unittest

from app.core.application_status import (
    ALLOWED_TRANSITIONS,
    APPLICATION_STATUSES,
    TERMINAL_STATUSES,
    is_transition_allowed,
)

ROLES = ("admin", "faculty", "pod_lead", "scholar", "student")


class TestApplicationStatusMatrix(unittest.TestCase):

    def test_statuses_exclude_unapproved_values(self):
        self.assertEqual(set(APPLICATION_STATUSES),
                         {"submitted", "under_review", "shortlisted", "approved", "rejected"})

    def test_workflow_transitions(self):
        for role in ("admin", "faculty"):
            self.assertTrue(is_transition_allowed("submitted", "under_review", role))
            self.assertTrue(is_transition_allowed("under_review", "shortlisted", role))

    def test_pod_lead_is_recommendation_only(self):
        # Phase 7B.3: Pod Leads may not change status (incl. shortlist) until confirmed.
        for (src, dst) in ALLOWED_TRANSITIONS:
            self.assertFalse(is_transition_allowed(src, dst, "pod_lead"), (src, dst))

    def test_final_decisions_admin_only(self):
        for src in ("under_review", "shortlisted"):
            for dst in ("approved", "rejected"):
                self.assertTrue(is_transition_allowed(src, dst, "admin"))
                for role in ("faculty", "pod_lead", "scholar", "student"):
                    self.assertFalse(is_transition_allowed(src, dst, role), (src, dst, role))

    def test_terminal_states_have_no_exits(self):
        for (src, _dst) in ALLOWED_TRANSITIONS:
            self.assertNotIn(src, TERMINAL_STATUSES)
        for src in TERMINAL_STATUSES:
            for dst in APPLICATION_STATUSES:
                for role in ROLES:
                    self.assertFalse(is_transition_allowed(src, dst, role))

    def test_unlisted_transitions_denied(self):
        denied = [("submitted", "approved"), ("submitted", "rejected"), ("submitted", "shortlisted"),
                  ("shortlisted", "under_review"), ("under_review", "submitted"),
                  ("submitted", "submitted"), ("submitted", "archived")]
        for src, dst in denied:
            for role in ROLES:
                self.assertFalse(is_transition_allowed(src, dst, role), (src, dst, role))

    def test_students_and_scholars_cannot_transition(self):
        for (src, dst) in ALLOWED_TRANSITIONS:
            self.assertFalse(is_transition_allowed(src, dst, "scholar"))
            self.assertFalse(is_transition_allowed(src, dst, "student"))


if __name__ == "__main__":
    unittest.main()
