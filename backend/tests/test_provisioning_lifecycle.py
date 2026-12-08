"""
Phase 7B.7C: provisioning -> invitation -> activation -> pod assignment lifecycle.

MOCKED: synthetic ES256 tokens, in-memory account/provisioning/user-admin stores
and an in-memory Supabase Auth ADMIN double. No real users or emails.
"""

from uuid import UUID

from app.routers import admin_users as users_router
from tests.auth_test_utils import make_claims, sign_es256
from tests.provisioning_test_utils import InMemoryUserAdminStore
from tests.test_admin_provisioning_api import REDIRECT, ProvisioningTestBase

POD = UUID("aaaaaaaa-0000-4000-8000-000000000001")
POD_ROWS = [{"id": str(POD), "badge": "POD 01", "name": "Regional NLP", "number": "01"}]


class TestProvisioningLifecycle(ProvisioningTestBase):

    def setUp(self):
        super().setUp()
        self.users = InMemoryUserAdminStore(self.accounts, POD_ROWS)
        from app.main import app
        app.dependency_overrides[users_router.get_user_admin_repository] = lambda: self.users

    def invited_headers(self, ref):
        account = self.created_account(ref)
        return {"Authorization": f"Bearer {sign_es256(make_claims(sub=str(account.auth_user_id)))}"}, account

    def test_role_activation_and_pod_work_together(self):
        r = self.provision("AIAC-101", role="scholar")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["provisioning_status"], r.json()["invitation_status"]), ("completed", "sent"))
        self.assertEqual(self.gateway.invites, [(self.by_ref["AIAC-101"]["college_email"], REDIRECT)])

        headers, account = self.invited_headers("AIAC-101")
        me = self.client.get("/api/v1/auth/me", headers=headers)
        self.assertEqual(me.status_code, 200)
        self.assertEqual((me.json()["account_status"], me.json()["role"]), ("pending", "scholar"))
        # Pending: no protected access yet.
        self.assertEqual(self.client.get("/api/v1/admin/pods", headers=headers).status_code, 403)

        uid = account.account_id
        act = self.client.patch(f"/api/v1/admin/users/{uid}/status", json={"status": "active"}, headers=self.admin)
        self.assertEqual(act.status_code, 200, act.text)
        pod = self.client.put(f"/api/v1/admin/users/{uid}/pod", json={"pod_id": str(POD)}, headers=self.admin)
        self.assertEqual(pod.status_code, 200, pod.text)

        me = self.client.get("/api/v1/auth/me", headers=headers)
        self.assertEqual((me.json()["account_status"], me.json()["role"]), ("active", "scholar"))
        detail = self.client.get(f"/api/v1/admin/users/{uid}", headers=self.admin).json()
        self.assertEqual((detail["account_status"], detail["role"], detail["assigned_pod"]["pod_id"]),
                         ("active", "scholar", str(POD)))
        # Still not an admin: admin APIs stay closed to the new member.
        self.assertEqual(self.client.get("/api/v1/admin/pods", headers=headers).status_code, 403)

    def test_resend_after_acceptance_is_not_a_failure(self):
        self.provision("AIAC-101")
        self.gateway.fail_invite = "AUTH_EMAIL_EXISTS"   # Supabase: identity already confirmed
        r = self.provision("AIAC-101", resend_invitation=True)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["invitation_status"], "sent")
        self.assertIn("already accepted", r.json()["message"])
        self.assertNotIn("invitation_failed", self.actions())

    def test_expired_invitation_resend_and_duplicate_protection(self):
        self.provision("AIAC-101")
        r = self.provision("AIAC-101", resend_invitation=True)  # e.g. first link expired
        self.assertEqual(r.json()["message"], "Invitation re-sent.")
        self.assertEqual(len(self.gateway.invites), 2)
        self.assertEqual(self.gateway.created, 1, "a resend never creates a second Auth identity")
        accounts = [a for a in self.accounts.accounts.values()
                    if a.email == self.by_ref["AIAC-101"]["college_email"]]
        self.assertEqual(len(accounts), 1, "a resend never creates a second institutional account")
        # Provisioning an application that is not approved is refused.
        self.assertEqual(self.provision("AIAC-102").status_code, 409)
