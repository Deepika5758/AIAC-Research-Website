"""
PATCH /api/v1/auth/me — self-service profile update (department only).

Synthetic tokens + in-memory repository; no live Supabase access.
"""

import unittest
from unittest.mock import MagicMock
from uuid import uuid4

from app.schemas.auth import ProfileUpdateRequest
from app.services.account_repository import SupabaseAccountRepository
from tests.auth_test_utils import make_claims, sign_es256
from tests.test_auth_api import ME_URL, AuthTestBase, _bearer

READ_ONLY_FIELDS = [
    "full_name", "email", "usn_or_employee_id", "role", "account_status",
    "assigned_pod", "pods", "permissions", "auth_user_id", "user_id",
    "person_id", "account_category", "pod_scope",
]


class ProfileUpdateApiTests(AuthTestBase):

    def patch(self, token, body):
        return self.client.patch(ME_URL, json=body, headers=_bearer(token))

    # --- success ---------------------------------------------------------
    def test_active_member_updates_own_department_and_gets_refreshed_profile(self):
        sub, token = self.add_user(roles=("student",), department=None)
        res = self.patch(token, {"department": "  Dept. of  CSE (AI & ML) "})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json()["department"], "Dept. of CSE (AI & ML)")
        self.assertEqual(res.headers["cache-control"], "no-store")
        self.assertEqual(self.repo.accounts[sub].department, "Dept. of CSE (AI & ML)")
        # GET reflects the persisted value
        self.assertEqual(self.client.get(ME_URL, headers=_bearer(token)).json()["department"],
                         "Dept. of CSE (AI & ML)")

    def test_all_active_roles_can_edit_own_department(self):
        for role in ("admin", "faculty", "pod_lead", "scholar", "student"):
            _, token = self.add_user(roles=(role,))
            res = self.patch(token, {"department": "Mechanical Engineering"})
            self.assertEqual(res.status_code, 200, (role, res.text))
            self.assertEqual(res.json()["role"], role)

    def test_empty_department_clears_value(self):
        sub, token = self.add_user()
        res = self.patch(token, {"department": "   "})
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(res.json()["department"])
        self.assertIsNone(self.repo.accounts[sub].department)

    # --- forbidden fields / mass assignment ------------------------------
    def test_read_only_fields_rejected_and_nothing_written(self):
        sub, token = self.add_user(roles=("student",))
        before = self.repo.accounts[sub]
        for field in READ_ONLY_FIELDS:
            for body in ({field: "admin"}, {"department": "ECE", field: "admin"}):
                res = self.patch(token, body)
                self.assertEqual(res.status_code, 422, (field, res.text))
                self.assertEqual(res.json()["detail"]["code"], "PROFILE_FIELD_NOT_EDITABLE")
        self.assertEqual(self.repo.accounts[sub], before)
        self.assertFalse(getattr(self.repo, "writes", []))

    def test_role_escalation_attempt_rejected(self):
        sub, token = self.add_user(roles=("student",))
        res = self.patch(token, {"department": "CSE", "role": "admin", "account_status": "active"})
        self.assertEqual(res.status_code, 422)
        self.assertEqual(self.repo.accounts[sub].roles, ("student",))

    def test_cannot_target_another_member(self):
        victim_sub, _ = self.add_user(department="Original Dept")
        attacker_sub, token = self.add_user()
        victim_id = str(self.repo.accounts[victim_sub].account_id)
        for key in ("user_id", "auth_user_id", "account_id", "id"):
            res = self.patch(token, {"department": "Hacked", key: victim_id})
            self.assertEqual(res.status_code, 422)
        # A valid request only ever changes the caller's own row.
        res = self.patch(token, {"department": "Own Dept"})
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.repo.accounts[victim_sub].department, "Original Dept")
        self.assertEqual(self.repo.accounts[attacker_sub].department, "Own Dept")
        self.assertEqual(self.repo.writes[-1][1], attacker_sub)

    # --- invalid values ---------------------------------------------------
    def test_invalid_values_rejected(self):
        _, token = self.add_user()
        for value in ["<script>alert(1)</script>", "x" * 121, "a_b", "-CSE", 123, ["CSE"], {"a": 1},
                      "CSE\x00", "CSE\nECE;DROP", 'He said "hi"']:
            res = self.patch(token, {"department": value})
            self.assertEqual(res.status_code, 422, (value, res.text))
            self.assertEqual(res.json()["detail"]["code"], "INVALID_PROFILE_VALUE")

    def test_malformed_bodies_rejected(self):
        _, token = self.add_user()
        for body in ({}, [], ["department"], "CSE", None):
            res = self.patch(token, body)
            self.assertEqual(res.status_code, 422, (body, res.text))

    # --- authentication / account state ----------------------------------
    def test_unauthenticated_rejected(self):
        res = self.client.patch(ME_URL, json={"department": "CSE"})
        self.assertEqual(res.status_code, 401)
        res = self.client.patch(ME_URL, json={"department": "CSE"}, headers=_bearer("not-a-jwt"))
        self.assertEqual(res.status_code, 401)
        self.assertFalse(getattr(self.repo, "writes", []))

    def test_unprovisioned_identity_rejected(self):
        token = sign_es256(make_claims(sub=str(uuid4())))
        res = self.patch(token, {"department": "CSE"})
        self.assertEqual(res.status_code, 403)

    def test_non_active_accounts_rejected(self):
        for status, code in (("pending", "ACCOUNT_PENDING"), ("suspended", "ACCOUNT_DISABLED"),
                             ("inactive", "ACCOUNT_DISABLED")):
            sub, token = self.add_user(status=status, department="Keep")
            res = self.patch(token, {"department": "Changed"})
            self.assertEqual(res.status_code, 403, status)
            self.assertEqual(res.json()["detail"]["code"], code)
            self.assertEqual(self.repo.accounts[sub].department, "Keep")
        self.assertFalse(getattr(self.repo, "writes", []))

    def test_jwt_claims_cannot_grant_access(self):
        sub, _ = self.add_user(status="suspended")
        token = sign_es256(make_claims(sub=str(sub), app_metadata={"role": "admin"},
                                       user_metadata={"account_status": "active"}))
        self.assertEqual(self.patch(token, {"department": "X"}).status_code, 403)

    def test_store_failure_fails_closed(self):
        sub, token = self.add_user(department="Keep")
        self.repo.fail_writes = True
        res = self.patch(token, {"department": "New"})
        self.assertEqual(res.status_code, 503)
        self.assertNotIn("synthetic", res.text)

    def test_status_change_between_check_and_write_rejected(self):
        sub, token = self.add_user()
        original = self.repo.update_own_department

        def suspend_then_write(account_id, auth_user_id, department):
            import dataclasses
            self.repo.accounts[sub] = dataclasses.replace(self.repo.accounts[sub], account_status="suspended")
            return original(account_id, auth_user_id, department)

        self.repo.update_own_department = suspend_then_write
        self.assertEqual(self.patch(token, {"department": "New"}).status_code, 403)


class SupabaseProfileWriteTests(unittest.TestCase):
    """The PostgREST write sends ONLY department and is scoped to the caller."""

    def test_update_payload_and_filters(self):
        client = MagicMock()
        builder = client.table.return_value.update.return_value
        builder.eq.return_value = builder
        builder.execute.return_value.data = [{"id": "x"}]
        repo = SupabaseAccountRepository(lambda: client)
        acct, auth = uuid4(), uuid4()
        self.assertTrue(repo.update_own_department(acct, auth, "CSE"))
        client.table.assert_called_once_with("user_accounts")
        client.table.return_value.update.assert_called_once_with({"department": "CSE"})
        filters = [c.args for c in builder.eq.call_args_list]
        self.assertEqual(filters, [("id", str(acct)), ("auth_user_id", str(auth)), ("account_status", "active")])

    def test_no_row_matched_returns_false(self):
        client = MagicMock()
        builder = client.table.return_value.update.return_value
        builder.eq.return_value = builder
        builder.execute.return_value.data = []
        self.assertFalse(SupabaseAccountRepository(lambda: client).update_own_department(uuid4(), uuid4(), None))

    def test_schema_forbids_extra_fields(self):
        with self.assertRaises(Exception):
            ProfileUpdateRequest.model_validate({"department": "CSE", "role": "admin"})


if __name__ == "__main__":
    unittest.main()
