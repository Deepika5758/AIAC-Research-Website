"""
API tests for Admin account provisioning (Phase 7B.4).

MOCKED: synthetic ES256 tokens, in-memory account store, in-memory
provisioning store (mirrors the proposed SQL functions) and an injected
Supabase Auth ADMIN double. No real Auth users are created and no real
invitation emails are sent.
"""

import logging
import threading
import unittest
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.core import dependencies as deps
from app.main import app
from app.routers import admin_provisioning as prov_router
from app.services.provisioning_service import validated_redirect_url
from tests.admin_test_utils import make_application
from tests.auth_test_utils import InMemoryAccountRepository, make_account, make_claims, make_es256_verifier, sign_es256
from tests.provisioning_test_utils import InMemoryAuthGateway, InMemoryProvisioningStore

BASE = "/api/v1/admin/applications"
REDIRECT = "https://aiac.example.invalid/auth/accept-invite.html"


class ProvisioningTestBase(unittest.TestCase):

    def setUp(self):
        self.verifier, _ = make_es256_verifier()
        self.accounts = InMemoryAccountRepository()
        self.apps = [
            make_application("AIAC-101", "Asha Approved", status="approved"),
            make_application("AIAC-102", "Bala Submitted", status="submitted"),
            make_application("AIAC-103", "Chandra Rejected", status="rejected", rejection_reason="No fit"),
            make_application("AIAC-104", "Divya Approved", status="approved"),
        ]
        self.by_ref = {a["application_ref"]: a for a in self.apps}
        self.store = InMemoryProvisioningStore(self.accounts, self.apps)
        self.gateway = InMemoryAuthGateway()
        self.redirect = REDIRECT
        app.dependency_overrides[deps.get_jwt_verifier] = lambda: self.verifier
        app.dependency_overrides[deps.get_account_repository] = lambda: self.accounts
        app.dependency_overrides[prov_router.get_provisioning_repository] = lambda: self.store
        app.dependency_overrides[prov_router.get_auth_admin_gateway] = lambda: self.gateway
        app.dependency_overrides[prov_router.get_invite_redirect_url] = lambda: self.redirect
        self.client = TestClient(app)
        self.admin = self.user("admin")

    def tearDown(self):
        app.dependency_overrides.clear()

    def user(self, role, status="active"):
        sub = uuid4()
        self.accounts.accounts[sub] = make_account(sub, status=status, roles=(role,))
        return {"Authorization": f"Bearer {sign_es256(make_claims(sub=str(sub)))}"}

    def provision(self, ref, headers=None, **body):
        return self.client.post(f"{BASE}/{self.by_ref[ref]['id']}/provision", json=body,
                                headers=headers or self.admin)

    def status_of(self, ref, headers=None):
        return self.client.get(f"{BASE}/{self.by_ref[ref]['id']}/provisioning", headers=headers or self.admin)

    def created_account(self, ref):
        aid = self.by_ref[ref]["account_id"]
        return next((a for a in self.accounts.accounts.values() if str(a.account_id) == aid), None)

    def actions(self):
        return [a["action"] for a in self.store.audit]


class TestProvisioningAccess(ProvisioningTestBase):

    def test_admin_only(self):
        for role in ("faculty", "pod_lead", "scholar", "student"):
            headers = self.user(role)
            self.assertEqual(self.provision("AIAC-101", headers).status_code, 403, role)
            self.assertEqual(self.status_of("AIAC-101", headers).status_code, 403, role)
        for status in ("pending", "suspended", "inactive"):
            self.assertEqual(self.provision("AIAC-101", self.user("admin", status)).status_code, 403)
        self.assertEqual(self.client.post(f"{BASE}/{self.by_ref['AIAC-101']['id']}/provision", json={}).status_code, 401)
        self.assertEqual((self.gateway.created, self.store.requests), (0, {}))

    def test_admin_role_and_mass_assignment_rejected(self):
        self.assertEqual(self.provision("AIAC-101", role="admin").status_code, 422)
        for extra in ({"email": "x@example.invalid"}, {"redirect_to": "https://evil.example"},
                      {"password": "x"}, {"auth_user_id": str(uuid4())}, {"account_status": "active"}):
            self.assertEqual(self.provision("AIAC-101", **extra).status_code, 422, extra)
        self.assertEqual(self.gateway.created, 0)


class TestProvisioningFlow(ProvisioningTestBase):

    def test_success_creates_pending_account_and_invites(self):
        r = self.provision("AIAC-101", role="scholar")
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["provisioning_status"], "completed")
        self.assertEqual(body["invitation_status"], "sent")
        self.assertEqual(body["requested_role"], "scholar")
        self.assertEqual(r.headers["cache-control"], "no-store")
        account = self.created_account("AIAC-101")
        self.assertEqual((account.account_status, account.roles), ("pending", ("scholar",)))
        self.assertEqual(self.by_ref["AIAC-101"]["status"], "approved")
        self.assertEqual(self.gateway.invites, [("aiac-101@example.invalid", REDIRECT)])
        self.assertNotIn("password", r.text.lower())
        self.assertNotIn("token", r.text.lower())
        self.assertEqual(self.actions(), ["provisioning_requested", "provisioning_auth_identity_created",
                                          "account_created", "invitation_sent"])
        s = self.status_of("AIAC-101").json()
        self.assertEqual((s["provisioning_status"], s["invitation_status"]), ("completed", "sent"))
        self.assertNotIn("lease", str(s))

    def test_faculty_and_pod_lead_roles_can_be_provisioned(self):
        self.assertEqual(self.provision("AIAC-101", role="faculty").status_code, 200)
        self.assertEqual(self.created_account("AIAC-101").roles, ("faculty",))
        self.assertEqual(self.provision("AIAC-104", role="pod_lead").status_code, 200)

    def test_incomplete_account_has_no_protected_access(self):
        self.provision("AIAC-101")
        account = self.created_account("AIAC-101")
        headers = {"Authorization": f"Bearer {sign_es256(make_claims(sub=str(account.auth_user_id)))}"}
        me = self.client.get("/api/v1/auth/me", headers=headers)
        self.assertEqual(me.json()["account_status"], "pending")
        self.assertEqual(me.json()["permissions"], ["view_own_profile"])
        self.assertEqual(self.client.get(BASE, headers=headers).status_code, 403)

    def test_status_not_requested(self):
        self.assertEqual(self.status_of("AIAC-104").json()["provisioning_status"], "not_requested")

    def test_unapproved_applications_rejected(self):
        for ref in ("AIAC-102", "AIAC-103"):
            r = self.provision(ref)
            self.assertEqual(r.status_code, 409)
            self.assertEqual(r.json()["detail"]["code"], "APPLICATION_NOT_APPROVED")
        self.assertEqual(self.client.post(f"{BASE}/{uuid4()}/provision", json={}, headers=self.admin).status_code, 404)
        self.assertEqual(self.gateway.created, 0)

    def test_duplicate_institutional_account_rejected(self):
        sub = uuid4()
        self.accounts.accounts[sub] = make_account(sub, email="aiac-104@example.invalid")
        r = self.provision("AIAC-104")
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["code"], "ACCOUNT_ALREADY_EXISTS")
        self.assertEqual(self.gateway.created, 0)

    def test_repeat_provision_is_idempotent(self):
        self.assertEqual(self.provision("AIAC-101").status_code, 200)
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.gateway.created, 1)
        self.assertEqual(len(self.gateway.invites), 1, "no duplicate invitation without resend_invitation")
        self.assertEqual(sum(a.email == "aiac-101@example.invalid" for a in self.accounts.accounts.values()), 1)
        self.assertEqual(self.provision("AIAC-101", role="faculty").json()["detail"]["code"],
                         "PROVISIONING_ROLE_MISMATCH")

    def test_concurrent_provisioning_creates_one_identity(self):
        self.gateway.create_delay = 0.05
        results = []

        def go():
            results.append(self.provision("AIAC-101"))
        threads = [threading.Thread(target=go) for _ in range(4)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        codes = sorted(r.status_code for r in results)
        self.assertEqual(codes.count(200), 1, codes)
        self.assertTrue(all(r.json()["detail"]["code"] == "PROVISIONING_IN_PROGRESS"
                            for r in results if r.status_code == 409))
        self.assertEqual(self.gateway.created, 1)
        self.assertEqual(len(self.gateway.invites), 1)


class TestProvisioningRecovery(ProvisioningTestBase):

    def test_auth_unavailable_reports_incomplete_and_retry_succeeds(self):
        self.gateway.fail_create = "AUTH_UNAVAILABLE"
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["detail"]["code"], "PROVISIONING_INCOMPLETE")
        self.assertIsNone(self.by_ref["AIAC-101"]["account_id"])
        self.assertEqual(self.by_ref["AIAC-101"]["status"], "approved")
        self.assertEqual(self.status_of("AIAC-101").json()["last_error_code"], "AUTH_UNAVAILABLE")
        self.gateway.fail_create = None
        self.assertEqual(self.provision("AIAC-101").status_code, 200)

    def test_auth_ok_db_fail_then_retry_reconciles_same_identity(self):
        self.store.fail_ops = {"record_identity"}
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["detail"]["code"], "PROVISIONING_INCOMPLETE")
        self.assertEqual(self.gateway.created, 1)
        self.assertIsNone(self.by_ref["AIAC-101"]["account_id"])
        self.store.fail_ops = set()
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.gateway.created, 1, "the orphan identity is reconciled, not duplicated")
        self.assertIn("provisioning_reconciled", self.actions())
        self.assertEqual(len(self.gateway.users), 1)

    def test_account_write_failure_rolls_back_then_resumes(self):
        self.store.fail_ops = {"complete"}
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 503)
        self.assertIsNone(self.created_account("AIAC-101"))
        self.assertEqual(self.store.requests[self.by_ref["AIAC-101"]["id"]]["status"], "auth_identity_created")
        self.store.fail_ops = set()
        self.assertEqual(self.provision("AIAC-101").status_code, 200)
        self.assertEqual(self.gateway.created, 1)

    def test_unrelated_existing_identity_is_never_attached(self):
        self.gateway.add_existing("aiac-101@example.invalid", marker=None, signed_in=True)
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["code"], "AUTH_IDENTITY_CONFLICT")
        self.assertIsNone(self.by_ref["AIAC-101"]["account_id"])
        self.assertEqual(self.status_of("AIAC-101").json()["provisioning_status"], "needs_reconciliation")
        self.assertEqual(self.provision("AIAC-101").json()["detail"]["code"], "PROVISIONING_REQUIRES_REVIEW")

    def test_identity_with_other_request_marker_is_not_attached(self):
        self.gateway.add_existing("aiac-101@example.invalid", marker=str(uuid4()))
        self.assertEqual(self.provision("AIAC-101").json()["detail"]["code"], "AUTH_IDENTITY_CONFLICT")

    def test_duplicate_account_race_compensates_our_unused_identity(self):
        self.store.fail_ops = {"complete"}
        self.provision("AIAC-101")                     # identity recorded, account not created
        sub = uuid4()                                  # a racing account takes the email
        self.accounts.accounts[sub] = make_account(sub, email="aiac-101@example.invalid")
        self.store.fail_ops = set()
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["code"], "ACCOUNT_ALREADY_EXISTS")
        self.assertEqual(len(self.gateway.deleted), 1, "our never-used identity was compensated")
        self.assertIn("provisioning_compensated", self.actions())
        self.assertEqual(self.by_ref["AIAC-101"]["status"], "approved")

    def test_signed_in_identity_is_never_deleted(self):
        self.store.fail_ops = {"complete"}
        self.provision("AIAC-101")
        uid = next(iter(self.gateway.users))
        self.gateway.users[uid]["last_sign_in_at"] = "2026-12-01T00:00:00Z"
        sub = uuid4()
        self.accounts.accounts[sub] = make_account(sub, email="aiac-101@example.invalid")
        self.store.fail_ops = set()
        self.assertEqual(self.provision("AIAC-101").status_code, 409)
        self.assertEqual(self.gateway.deleted, [])
        self.assertEqual(self.status_of("AIAC-101").json()["provisioning_status"], "needs_reconciliation")


class TestInvitations(ProvisioningTestBase):

    def test_invitation_failure_keeps_account_and_records_separately(self):
        self.gateway.fail_invite = "AUTH_RATE_LIMITED"
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual((body["provisioning_status"], body["invitation_status"]), ("completed", "failed"))
        self.assertIn("FAILED", body["message"])
        self.assertNotIn("invitation sent", body["message"].lower())
        self.assertEqual(body["last_error_code"], "AUTH_RATE_LIMITED")
        self.assertIsNotNone(self.created_account("AIAC-101"))
        self.assertIn("invitation_failed", self.actions())

    def test_safe_invitation_retry(self):
        self.gateway.fail_invite = "AUTH_UNAVAILABLE"
        self.provision("AIAC-101")
        self.gateway.fail_invite = None
        r = self.provision("AIAC-101")                # failed invitation is retried automatically
        self.assertEqual(r.json()["invitation_status"], "sent")
        self.assertEqual(self.gateway.created, 1)
        r = self.provision("AIAC-101", resend_invitation=True)
        self.assertEqual(r.json()["message"], "Invitation re-sent.")
        self.assertEqual(len(self.gateway.invites), 2)
        self.assertEqual(r.json()["invitation_attempt_count"], 3)

    def test_missing_redirect_configuration_fails_closed_before_any_change(self):
        self.redirect = None
        r = self.provision("AIAC-101")
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["detail"]["code"], "PROVISIONING_NOT_CONFIGURED")
        self.assertEqual((self.gateway.created, self.store.requests, self.store.audit), (0, {}, []))

    def test_redirect_url_validation(self):
        ok = validated_redirect_url
        self.assertEqual(ok(REDIRECT, "production"), REDIRECT)
        self.assertEqual(ok("http://localhost:5500/accept.html", "development"), "http://localhost:5500/accept.html")
        for bad in ("", "http://localhost:5500/x", "http://aiac.example/x", "javascript:alert(1)",
                    "https://user:pw@aiac.example/x", "https://aiac.example/x#frag", "ftp://aiac.example"):
            self.assertIsNone(ok(bad, "production"), bad)

    def test_tokens_and_emails_not_logged(self):
        with self.assertLogs(level=logging.DEBUG) as logs:
            logging.getLogger("aiac.test").info("start")
            self.gateway.fail_invite = "AUTH_UNAVAILABLE"
            self.store.fail_ops = set()
            self.provision("AIAC-101")
        text = "\n".join(logs.output)
        self.assertNotIn("aiac-101@example.invalid", text)
        self.assertNotIn("token", text.lower())


class TestSupabaseGatewayContract(unittest.TestCase):
    """The production gateway calls the real SDK admin methods with safe arguments."""

    def test_calls_and_error_mapping(self):
        from types import SimpleNamespace

        from app.services.auth_admin_gateway import AuthEmailExists, AuthGatewayError, SupabaseAuthAdminGateway

        calls = []
        user = SimpleNamespace(id=str(uuid4()), email="New@Example.Invalid",
                               app_metadata={"aiac_provisioning_request_id": "r1"}, last_sign_in_at=None)

        class Admin:
            def create_user(self, attrs):
                calls.append(("create_user", attrs))
                return SimpleNamespace(user=user)

            def invite_user_by_email(self, email, options):
                calls.append(("invite", email, options))

            def list_users(self, page, per_page):
                return [user] if page == 1 else []

        gw = SupabaseAuthAdminGateway(lambda: SimpleNamespace(auth=SimpleNamespace(admin=Admin())))
        rid = uuid4()
        created = gw.create_user("new@example.invalid", rid)
        self.assertEqual(calls[0][1], {"email": "new@example.invalid", "email_confirm": False,
                                       "app_metadata": {"aiac_provisioning_request_id": str(rid)}})
        self.assertNotIn("password", calls[0][1])
        self.assertEqual(created.email, "new@example.invalid")
        gw.invite_user("new@example.invalid", REDIRECT)
        self.assertEqual(calls[1], ("invite", "new@example.invalid", {"redirect_to": REDIRECT}))
        self.assertEqual(gw.find_user_by_email("NEW@example.invalid").provisioning_marker, "r1")

        class Err(Exception):
            def __init__(self, code, status):
                super().__init__("boom secret-token-value")
                self.code, self.status = code, status

        def failing(exc):
            class A:
                def create_user(self, attrs):
                    raise exc
            return SupabaseAuthAdminGateway(lambda: SimpleNamespace(auth=SimpleNamespace(admin=A())))
        with self.assertRaises(AuthEmailExists):
            failing(Err("email_exists", 422)).create_user("a@example.invalid", rid)
        with self.assertRaises(AuthGatewayError) as ctx:
            failing(Err(None, 500)).create_user("a@example.invalid", rid)
        self.assertEqual(ctx.exception.code, "AUTH_UNAVAILABLE")
        broken = SupabaseAuthAdminGateway(lambda: (_ for _ in ()).throw(RuntimeError("no key")))
        with self.assertRaises(AuthGatewayError) as ctx:
            broken.create_user("a@example.invalid", rid)
        self.assertEqual(ctx.exception.code, "AUTH_NOT_CONFIGURED")


if __name__ == "__main__":
    unittest.main()


class TestProvisioningConfigEndpoint(ProvisioningTestBase):
    """GET /api/v1/admin/provisioning/config (Phase 7B.6): boolean only, Admin-only."""

    URL = "/api/v1/admin/provisioning/config"

    def test_enabled_when_redirect_configured(self):
        r = self.client.get(self.URL, headers=self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"provisioning_enabled": True})
        self.assertEqual(r.headers.get("cache-control"), "no-store")
        self.assertNotIn("example.invalid", r.text)

    def test_disabled_when_redirect_missing(self):
        self.redirect = None
        r = self.client.get(self.URL, headers=self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"provisioning_enabled": False})

    def test_admin_only(self):
        self.assertEqual(self.client.get(self.URL).status_code, 401)
        for role in ("faculty", "pod_lead", "scholar", "student"):
            self.assertEqual(self.client.get(self.URL, headers=self.user(role)).status_code, 403, role)
