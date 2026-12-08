"""
API tests for Admin Application Management (Phase 7B.3; Admin-only since 7B.4).

MOCKED: synthetic ES256 tokens, in-memory account repository and in-memory
application store (mirrors the proposed SQL functions). The real SQL
functions are verified separately on a disposable PostgreSQL (PGlite).
"""

import logging
import threading
import unittest
import unittest.mock
from uuid import uuid4

from fastapi.testclient import TestClient

from app.core import dependencies as deps
from app.core.config import settings
from app.main import app
from app.routers import admin_applications as admin_router
from app.services.account_repository import PodAssignment
from tests.admin_test_utils import POD1, POD2, InMemoryApplicationRepository, make_application
from tests.auth_test_utils import (
    InMemoryAccountRepository,
    make_account,
    make_claims,
    make_es256_verifier,
    sign_es256,
)

BASE = "/api/v1/admin/applications"
REVIEW = {"recommendation": "recommend_approve", "review_notes": "Strong GitHub portfolio."}
MAPPING = {"faculty": frozenset({"oversight"}), "pod_lead": frozenset({"pod_anchor"})}


class AdminApplicationsTestBase(unittest.TestCase):

    def setUp(self):
        self.verifier, _ = make_es256_verifier()
        self.accounts = InMemoryAccountRepository()
        self.mapping = dict(MAPPING)
        self.apps_list = [
            make_application("AIAC-001", "Ananya Rao", POD1, minutes=1, usn="1BM23CS001"),
            make_application("AIAC-002", "Bharath Kumar", POD1, minutes=2, category="research_applicant"),
            make_application("AIAC-003", "Chitra Nair", POD2, minutes=3),
            make_application("AIAC-004", "Deepak Shetty", POD2, minutes=4, status="under_review"),
            make_application("AIAC-005", "Esha Iyer", None, minutes=5),
            make_application("AIAC-006", "Farhan Ali", POD1, minutes=6, status="shortlisted",
                             intake_cycle="Cycle 2025.2"),
        ]
        self.by_ref = {a["application_ref"]: a for a in self.apps_list}
        self.store = InMemoryApplicationRepository(self.apps_list, self.accounts)

        app.dependency_overrides[deps.get_jwt_verifier] = lambda: self.verifier
        app.dependency_overrides[deps.get_account_repository] = lambda: self.accounts
        app.dependency_overrides[admin_router.get_application_admin_repository] = lambda: self.store
        app.dependency_overrides[admin_router.get_pod_scope_mapping] = lambda: self.mapping
        self.client = TestClient(app)

        self.admin = self.user("admin")
        self.faculty = self.user("faculty", person_pods=[(POD1, "oversight")])
        self.pod_lead = self.user("pod_lead", person_pods=[(POD1, "pod_anchor")])

    def tearDown(self):
        app.dependency_overrides.clear()

    def user(self, role, status="active", person_pods=None, link_person=True):
        sub = uuid4()
        person_id = uuid4() if (person_pods is not None and link_person) else None
        account = make_account(sub, status=status, roles=(role,), person_id=person_id)
        self.accounts.accounts[sub] = account
        if person_id:
            self.accounts.pods[person_id] = tuple(PodAssignment(pod_id=p, assignment_role=r)
                                                  for p, r in person_pods)
        return {"Authorization": f"Bearer {sign_es256(make_claims(sub=str(sub)))}"}

    def app_id(self, ref):
        return self.by_ref[ref]["id"]

    def patch(self, ref, body, headers, key=None):
        h = dict(headers)
        if key:
            h["Idempotency-Key"] = key
        return self.client.patch(f"{BASE}/{self.app_id(ref)}/status", json=body, headers=h)

    def review(self, ref, headers, body=None, key=None):
        h = dict(headers)
        if key:
            h["Idempotency-Key"] = key
        return self.client.post(f"{BASE}/{self.app_id(ref)}/review", json=body or REVIEW, headers=h)

    def refs(self, response):
        return [i["application_ref"] for i in response.json()["items"]]


# ------------------------------------------------------------------------------
# Listing & details
# ------------------------------------------------------------------------------

class TestListingAndDetails(AdminApplicationsTestBase):

    def test_admin_lists_all_with_summary(self):
        r = self.client.get(BASE, headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["total"], 6)
        self.assertEqual(body["scope"], "global")
        self.assertEqual(body["summary"], {"total": 6, "submitted": 4, "under_review": 1,
                                           "shortlisted": 1, "approved": 0, "rejected": 0})
        self.assertEqual(self.refs(r)[0], "AIAC-006", "default sort is newest first")
        self.assertEqual(r.headers.get("cache-control"), "no-store")
        item = body["items"][0]
        self.assertEqual(item["provisioning_status"], "not_requested")
        self.assertNotIn("phone", item, "list view must not include detail-only PII")

    def test_pagination(self):
        r = self.client.get(BASE, params={"page": 2, "page_size": 2, "sort": "ref_asc"}, headers=self.admin)
        self.assertEqual(self.refs(r), ["AIAC-003", "AIAC-004"])
        self.assertEqual(r.json()["total"], 6)
        r = self.client.get(BASE, params={"page": 9, "page_size": 2}, headers=self.admin)
        self.assertEqual(r.json()["items"], [])

    def test_search(self):
        for term, expected in [("ananya", ["AIAC-001"]), ("1BM23CS001", ["AIAC-001"]),
                               ("aiac-003@example", ["AIAC-003"]), ("AIAC-00", None)]:
            r = self.client.get(BASE, params={"search": term}, headers=self.admin)
            self.assertEqual(r.status_code, 200, term)
            if expected is not None:
                self.assertEqual(self.refs(r), expected, term)
            else:
                self.assertEqual(r.json()["total"], 6)

    def test_search_rejects_filter_injection(self):
        for term in ["a,b", "x*", "name.eq.1)", "%", "a'b", "a\"b", "a:b", "x" * 101]:
            r = self.client.get(BASE, params={"search": term}, headers=self.admin)
            self.assertEqual(r.status_code, 422, term)

    def test_filters(self):
        self.assertEqual(self.refs(self.client.get(BASE, params={"status": "under_review"}, headers=self.admin)),
                         ["AIAC-004"])
        self.assertEqual(self.refs(self.client.get(BASE, params={"category": "research_applicant"},
                                                   headers=self.admin)), ["AIAC-002"])
        self.assertEqual(sorted(self.refs(self.client.get(BASE, params={"pod_id": str(POD2)}, headers=self.admin))),
                         ["AIAC-003", "AIAC-004"])
        self.assertEqual(self.refs(self.client.get(BASE, params={"intake_cycle": "Cycle 2025.2"},
                                                   headers=self.admin)), ["AIAC-006"])

    def test_sorting(self):
        r = self.client.get(BASE, params={"sort": "name_asc"}, headers=self.admin)
        self.assertEqual(self.refs(r)[0], "AIAC-001")
        r = self.client.get(BASE, params={"sort": "name_desc"}, headers=self.admin)
        self.assertEqual(self.refs(r)[0], "AIAC-006")
        r = self.client.get(BASE, params={"sort": "date_asc"}, headers=self.admin)
        self.assertEqual(self.refs(r)[0], "AIAC-001")

    def test_parameter_validation(self):
        for params in [{"sort": "full_name; drop"}, {"sort": "random"}, {"page": 0}, {"page_size": 101},
                       {"page_size": 0}, {"status": "archived"}, {"category": "admin"},
                       {"pod_id": "not-a-uuid"}, {"intake_cycle": "x;y"}]:
            r = self.client.get(BASE, params=params, headers=self.admin)
            self.assertEqual(r.status_code, 422, params)

    def test_admin_detail(self):
        r = self.client.get(f"{BASE}/{self.app_id('AIAC-003')}", headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["application_ref"], "AIAC-003")
        self.assertEqual(body["provisioning"], {"status": "not_requested", "invitation_status": None})
        self.assertEqual(body["reviews"], [])
        self.assertIn("motivation", body)

    def test_detail_missing_and_malformed(self):
        self.assertEqual(self.client.get(f"{BASE}/{uuid4()}", headers=self.admin).status_code, 404)
        self.assertEqual(self.client.get(f"{BASE}/not-a-uuid", headers=self.admin).status_code, 422)

    def test_no_delete_endpoint(self):
        r = self.client.delete(f"{BASE}/{self.app_id('AIAC-001')}", headers=self.admin)
        self.assertEqual(r.status_code, 405)


# ------------------------------------------------------------------------------
# Authentication, account status and role gates
# ------------------------------------------------------------------------------

class TestAccessControl(AdminApplicationsTestBase):

    def endpoints(self):
        aid = self.app_id("AIAC-001")
        return [
            ("get", BASE, None),
            ("get", f"{BASE}/{aid}", None),
            ("post", f"{BASE}/{aid}/review", {"recommendation": "needs_followup", "review_notes": "Check GitHub work"}),
            ("patch", f"{BASE}/{aid}/status", {"status": "under_review"}),
        ]

    def call(self, method, url, body, headers):
        kwargs = {"headers": headers}
        if body is not None:
            kwargs["json"] = body
        return getattr(self.client, method)(url, **kwargs)

    def test_missing_and_invalid_authentication(self):
        for method, url, body in self.endpoints():
            self.assertEqual(self.call(method, url, body, {}).status_code, 401, url)
            self.assertEqual(self.call(method, url, body, {"Authorization": "Bearer a.b.c"}).status_code, 401, url)
            self.assertEqual(self.call(method, url, body, {"Authorization": "Basic abc"}).status_code, 401, url)

    def test_disabled_and_pending_accounts_denied(self):
        for status in ("suspended", "inactive", "pending"):
            headers = self.user("admin", status=status)
            for method, url, body in self.endpoints():
                self.assertEqual(self.call(method, url, body, headers).status_code, 403, (status, url))
        self.assertEqual(self.store.audit, [])

    def test_scholar_and_student_denied(self):
        for role in ("scholar", "student"):
            headers = self.user(role)
            for method, url, body in self.endpoints():
                r = self.call(method, url, body, headers)
                self.assertEqual(r.status_code, 403, (role, url))
                self.assertNotIn("Ananya", r.text)

    def test_jwt_admin_claim_and_role_header_do_not_grant_access(self):
        sub = uuid4()
        self.accounts.accounts[sub] = make_account(sub, roles=("student",))
        token = sign_es256(make_claims(sub=str(sub), app_metadata={"role": "admin"}))
        r = self.client.get(BASE, headers={"Authorization": f"Bearer {token}", "X-Role": "admin"})
        self.assertEqual(r.status_code, 403)


# ------------------------------------------------------------------------------
# Initial release: application administration is Admin-only (7B.4)
# ------------------------------------------------------------------------------

class TestInitialReleaseAdminOnly(AdminApplicationsTestBase):
    """Faculty / Pod Lead are denied on EVERY endpoint, even with a valid pod
    scope, a configured mapping and an in-scope application."""

    def endpoints(self):
        return TestAccessControl.endpoints(self)

    def call(self, method, url, body, headers):
        return TestAccessControl.call(self, method, url, body, headers)

    def test_constant_is_code_not_environment(self):
        from app.core import permissions
        self.assertIs(permissions.INITIAL_RELEASE_ADMIN_ONLY, True)
        self.assertNotIn("INITIAL_RELEASE", " ".join(vars(settings.__class__)))

    def test_faculty_and_pod_lead_denied_everywhere(self):
        for headers in (self.faculty, self.pod_lead):
            for method, url, body in self.endpoints():
                r = self.call(method, url, body, headers)
                self.assertEqual(r.status_code, 403, url)
                self.assertEqual(r.json()["detail"]["code"], "INSUFFICIENT_ROLE")
                self.assertNotIn("Ananya", r.text)
        self.assertEqual(self.by_ref["AIAC-001"]["status"], "submitted")
        self.assertEqual((self.store.audit, self.store.reviews), ([], []))

    def test_scope_mapping_cannot_reenable_scoped_roles(self):
        self.mapping = {"faculty": frozenset({"oversight", "researcher"}), "pod_lead": frozenset({"pod_anchor"})}
        for headers in (self.faculty, self.pod_lead):
            self.assertEqual(self.client.get(BASE, headers=headers).status_code, 403)
            self.assertEqual(self.patch("AIAC-006", {"status": "approved"}, headers).status_code, 403)

    def test_admin_still_has_full_access(self):
        self.assertEqual(self.client.get(BASE, headers=self.admin).json()["scope"], "global")
        self.assertEqual(self.review("AIAC-001", self.admin).status_code, 200)

    def test_service_layer_denies_non_admin_without_router(self):
        from app.core.dependencies import CurrentUser
        from app.core.security import AuthIdentity
        from app.services import application_admin_service as svc
        from app.services.application_admin_repository import ApplicationForbidden
        from app.services.pod_scope import PodScope, resolve_pod_scope
        account = make_account(uuid4(), roles=("faculty",))
        self.accounts.accounts[account.auth_user_id] = account
        user = CurrentUser(AuthIdentity(account.auth_user_id, None, None), account, "faculty")
        scope = PodScope(is_global=False, pod_ids=frozenset({POD1}))
        self.assertTrue(resolve_pod_scope(user, self.accounts, MAPPING).is_empty)
        from app.schemas.admin_applications import ApplicationReviewRequest, ApplicationStatusUpdateRequest
        with self.assertRaises(ApplicationForbidden):
            svc.record_review(self.store, user, self.app_id("AIAC-001"), ApplicationReviewRequest(**REVIEW),
                              scope, uuid4(), "r")
        with self.assertRaises(ApplicationForbidden):
            svc.set_status(self.store, user, self.app_id("AIAC-001"),
                           ApplicationStatusUpdateRequest(status="under_review"), scope, uuid4(), "r")
        # The store (mirroring the SQL functions) also refuses a non-admin actor directly.
        with self.assertRaises(ApplicationForbidden):
            self.store.record_review(actor_account_id=account.account_id, application_id=self.app_id("AIAC-001"),
                                     recommendation="needs_followup", notes="Direct call", scope=scope,
                                     idempotency_key=uuid4(), request_id="r")
        self.assertEqual(self.store.audit, [])


class TestDormantScopedLogic(AdminApplicationsTestBase):
    """The Phase 7B.3 scoped logic is preserved for a future approved release.
    These SERVICE-level tests flip the code constant locally to prove it still
    fails closed; the API routers stay Admin-only regardless."""

    def setUp(self):
        super().setUp()
        from app.core import permissions
        self._patch = unittest.mock.patch.object(permissions, "INITIAL_RELEASE_ADMIN_ONLY", False)
        self._patch.start()

    def tearDown(self):
        self._patch.stop()
        super().tearDown()

    def current(self, role, person_pods=None, link_person=True):
        from app.core.dependencies import CurrentUser
        from app.core.security import AuthIdentity
        person_id = uuid4() if (person_pods is not None and link_person) else None
        account = make_account(uuid4(), roles=(role,), person_id=person_id)
        self.accounts.accounts[account.auth_user_id] = account
        if person_id:
            self.accounts.pods[person_id] = tuple(PodAssignment(pod_id=p, assignment_role=r) for p, r in person_pods)
        return CurrentUser(AuthIdentity(account.auth_user_id, None, None), account, role)

    def scope(self, user, mapping=MAPPING):
        from app.services.pod_scope import resolve_pod_scope
        return resolve_pod_scope(user, self.accounts, mapping)

    def list_refs(self, user, **q):
        from app.services import application_admin_service as svc
        from app.services.application_admin_repository import ApplicationListQuery
        result = svc.list_applications(self.store, ApplicationListQuery(**q), self.scope(user))
        return sorted(i.application_ref for i in result.items)

    def test_router_stays_admin_only_even_if_constant_flipped_at_runtime(self):
        self.assertEqual(self.client.get(BASE, headers=self.faculty).status_code, 403)

    def test_faculty_scope_limited_to_assigned_pod(self):
        fac = self.current("faculty", [(POD1, "oversight")])
        self.assertEqual(self.list_refs(fac), ["AIAC-001", "AIAC-002", "AIAC-006"])
        self.assertEqual(self.list_refs(fac, pod_id=POD2), [])

    def test_cross_pod_and_unassigned_detail_denied(self):
        from app.services import application_admin_service as svc
        from app.services.application_admin_repository import ApplicationForbidden
        fac = self.current("faculty", [(POD1, "oversight")])
        svc.get_application_detail(self.store, self.app_id("AIAC-001"), self.scope(fac))
        for ref in ("AIAC-003", "AIAC-005"):
            with self.assertRaises(ApplicationForbidden):
                svc.get_application_detail(self.store, self.app_id(ref), self.scope(fac))

    def test_scope_fails_closed(self):
        self.assertTrue(self.scope(self.current("faculty", [(POD1, "oversight")]), mapping={}).is_empty)
        self.assertTrue(self.scope(self.current("faculty", [(POD1, "oversight")], link_person=False)).is_empty)
        self.assertTrue(self.scope(self.current("faculty", [(POD1, "researcher")])).is_empty)
        self.assertTrue(self.scope(self.current("scholar", [(POD1, "researcher")])).is_empty)

    def test_scoped_review_rules(self):
        from app.schemas.admin_applications import ApplicationReviewRequest, ApplicationStatusUpdateRequest
        from app.services import application_admin_service as svc
        from app.services.application_admin_repository import ApplicationForbidden
        pl = self.current("pod_lead", [(POD1, "pod_anchor")])
        r = svc.record_review(self.store, pl, self.app_id("AIAC-001"), ApplicationReviewRequest(**REVIEW),
                              self.scope(pl), uuid4(), "r")
        self.assertEqual(r.status, "submitted", "pod lead review is recommendation-only")
        with self.assertRaises(ApplicationForbidden):
            svc.set_status(self.store, pl, self.app_id("AIAC-001"),
                           ApplicationStatusUpdateRequest(status="under_review"), self.scope(pl), uuid4(), "r")
        fac = self.current("faculty", [(POD1, "oversight")])
        r = svc.set_status(self.store, fac, self.app_id("AIAC-001"),
                           ApplicationStatusUpdateRequest(status="under_review"), self.scope(fac), uuid4(), "r")
        self.assertEqual(r.status, "under_review")
        with self.assertRaises(ApplicationForbidden):
            svc.set_status(self.store, fac, self.app_id("AIAC-006"),
                           ApplicationStatusUpdateRequest(status="approved"), self.scope(fac), uuid4(), "r")


# ------------------------------------------------------------------------------
# Reviews, transitions and decisions
# ------------------------------------------------------------------------------

class TestReviewsAndDecisions(AdminApplicationsTestBase):

    def test_admin_review_advances_to_under_review(self):
        r = self.review("AIAC-001", self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["status"], "under_review")
        self.assertEqual(r.json()["previous_status"], "submitted")
        detail = self.client.get(f"{BASE}/{self.app_id('AIAC-001')}", headers=self.admin).json()
        self.assertEqual(detail["reviews"][0]["recommendation"], "recommend_approve")
        self.assertEqual(detail["reviews"][0]["reviewer_role"], "admin")

    def test_admin_shortlist(self):
        self.assertEqual(self.patch("AIAC-001", {"status": "under_review"}, self.admin).status_code, 200)
        r = self.patch("AIAC-001", {"status": "shortlisted", "expected_status": "under_review"}, self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(self.store.audit[-1]["action"], "application_status_changed")

    def test_non_admin_final_decisions_denied(self):
        for headers in (self.faculty, self.pod_lead, self.user("scholar"), self.user("student")):
            self.assertEqual(self.patch("AIAC-006", {"status": "approved"}, headers).status_code, 403)
            self.assertEqual(self.patch("AIAC-006", {"status": "rejected", "rejection_reason": "Not suitable"},
                                        headers).status_code, 403)
        self.assertEqual(self.by_ref["AIAC-006"]["status"], "shortlisted")

    def test_admin_approval_does_not_imply_provisioning(self):
        roles_before = {k: v.roles for k, v in self.accounts.accounts.items()}
        r = self.patch("AIAC-006", {"status": "approved", "decision_notes": "Approved for Pod 01"}, self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["status"], "approved")
        self.assertEqual(body["provisioning_status"], "not_requested")
        self.assertIsNone(body["account_id"])
        self.assertIsNotNone(body["decided_at"])
        self.assertNotIn("provision", body["message"].lower())
        self.assertEqual(self.store.audit[-1]["action"], "application_decided")
        self.assertEqual(self.by_ref["AIAC-006"]["decided_by_account_id"] is not None, True)
        self.assertEqual({k: v.roles for k, v in self.accounts.accounts.items()}, roles_before)

    def test_admin_reject_requires_valid_reason(self):
        self.assertEqual(self.patch("AIAC-004", {"status": "rejected"}, self.admin).status_code, 422)
        self.assertEqual(self.patch("AIAC-004", {"status": "rejected", "rejection_reason": "   "}, self.admin).status_code, 422)
        self.assertEqual(self.patch("AIAC-004", {"status": "rejected", "rejection_reason": "no"}, self.admin).status_code, 422)
        self.assertEqual(self.patch("AIAC-004", {"status": "approved", "rejection_reason": "Not needed here"},
                                    self.admin).status_code, 422)
        self.assertEqual(self.patch("AIAC-004", {"status": "shortlisted", "decision_notes": "x"},
                                    self.admin).status_code, 422)
        r = self.patch("AIAC-004", {"status": "rejected", "rejection_reason": "Insufficient project evidence"}, self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.by_ref["AIAC-004"]["rejection_reason"], "Insufficient project evidence")

    def test_invalid_transitions(self):
        r = self.patch("AIAC-001", {"status": "approved"}, self.admin)   # submitted -> approved
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["code"], "INVALID_TRANSITION")
        r = self.patch("AIAC-001", {"status": "shortlisted"}, self.admin)  # submitted -> shortlisted
        self.assertEqual(r.status_code, 409)
        r = self.patch("AIAC-006", {"status": "under_review"}, self.admin)  # backwards
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.patch("AIAC-001", {"status": "submitted"}, self.admin).status_code, 422)
        self.assertEqual(self.patch("AIAC-001", {"status": "archived"}, self.admin).status_code, 422)
        self.assertEqual(self.store.audit, [])

    def test_terminal_states_protected(self):
        self.assertEqual(self.patch("AIAC-006", {"status": "approved"}, self.admin).status_code, 200)
        r = self.patch("AIAC-006", {"status": "rejected", "rejection_reason": "Changed our mind"}, self.admin)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["code"], "APPLICATION_FINALIZED")
        r = self.review("AIAC-006", self.admin)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(self.by_ref["AIAC-006"]["status"], "approved")

    def test_stale_expected_status(self):
        r = self.patch("AIAC-004", {"status": "shortlisted", "expected_status": "submitted"}, self.admin)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["code"], "STALE_STATUS")

    def test_mass_assignment_rejected(self):
        for extra in [{"role": "admin"}, {"account_id": str(uuid4())}, {"target_pod_id": str(POD2)},
                      {"activate_linked_account": True}, {"decided_by_account_id": str(uuid4())},
                      {"account_status": "active"}]:
            self.assertEqual(self.patch("AIAC-006", {"status": "approved", **extra}, self.admin).status_code, 422, extra)
            self.assertEqual(self.review("AIAC-001", self.admin, {**REVIEW, **extra}).status_code, 422, extra)
        self.assertEqual(self.review("AIAC-001", self.admin, {"recommendation": "approve", "review_notes": "Valid notes"}).status_code, 422)
        self.assertEqual(self.review("AIAC-001", self.admin, {"recommendation": "needs_followup", "review_notes": "ok"}).status_code, 422)
        self.assertEqual(self.store.audit, [])

    def test_missing_application_mutations(self):
        url = f"{BASE}/{uuid4()}"
        self.assertEqual(self.client.post(f"{url}/review", json=REVIEW, headers=self.admin).status_code, 404)
        self.assertEqual(self.client.patch(f"{url}/status", json={"status": "under_review"}, headers=self.admin).status_code, 404)


# ------------------------------------------------------------------------------
# Idempotency, concurrency, atomicity, failures and leakage
# ------------------------------------------------------------------------------

class TestReliability(AdminApplicationsTestBase):

    def test_decision_retry_is_idempotent(self):
        key = str(uuid4())
        first = self.patch("AIAC-006", {"status": "approved"}, self.admin, key=key)
        second = self.patch("AIAC-006", {"status": "approved"}, self.admin, key=key)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertFalse(first.json()["replayed"])
        self.assertTrue(second.json()["replayed"])
        self.assertEqual(first.json()["decided_at"], second.json()["decided_at"])
        self.assertEqual(len(self.store.audit), 1)

    def test_review_retry_is_idempotent(self):
        key = str(uuid4())
        self.assertEqual(self.review("AIAC-001", self.admin, key=key).status_code, 200)
        r = self.review("AIAC-001", self.admin, key=key)
        self.assertTrue(r.json()["replayed"])
        self.assertEqual((len(self.store.reviews), len(self.store.audit)), (1, 1))

    def test_idempotency_key_reuse_for_different_request(self):
        key = str(uuid4())
        self.assertEqual(self.patch("AIAC-004", {"status": "shortlisted"}, self.admin, key=key).status_code, 200)
        r = self.patch("AIAC-004", {"status": "approved"}, self.admin, key=key)
        self.assertEqual(r.status_code, 409)
        self.assertEqual(r.json()["detail"]["code"], "IDEMPOTENCY_KEY_REUSED")

    def test_invalid_idempotency_key_header(self):
        self.assertEqual(self.patch("AIAC-004", {"status": "shortlisted"}, self.admin, key="not-a-uuid").status_code, 422)

    def test_concurrent_conflicting_decisions(self):
        self.store.mutation_delay = 0.05
        results = []

        def decide(body):
            results.append(self.patch("AIAC-006", body, self.admin).status_code)

        threads = [threading.Thread(target=decide, args=({"status": "approved"},)),
                   threading.Thread(target=decide, args=({"status": "rejected", "rejection_reason": "Concurrent reject"},))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(results), [200, 409])
        self.assertEqual([a["action"] for a in self.store.audit], ["application_decided"])

    def test_failed_transaction_leaves_no_partial_state(self):
        self.store.fail_mutations = True
        r = self.patch("AIAC-006", {"status": "approved"}, self.admin)
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["detail"]["code"], "SERVICE_UNAVAILABLE")
        self.assertEqual(self.review("AIAC-001", self.admin).status_code, 503)
        self.assertEqual(self.by_ref["AIAC-006"]["status"], "shortlisted")
        self.assertEqual((self.store.audit, self.store.reviews), ([], []))

    def test_database_read_failures(self):
        self.store.fail_reads = True
        for url in (BASE, f"{BASE}/{self.app_id('AIAC-001')}"):
            r = self.client.get(url, headers=self.admin)
            self.assertEqual(r.status_code, 503)
            self.assertNotIn("synthetic", r.text)

    def test_account_lookup_failure(self):
        self.accounts.fail = True
        self.assertEqual(self.client.get(BASE, headers=self.admin).status_code, 503)

    def test_unconfigured_production_store_fails_closed(self):
        del app.dependency_overrides[admin_router.get_application_admin_repository]
        from unittest.mock import patch
        with patch("app.database.connection.get_supabase_admin_client",
                   side_effect=RuntimeError("Supabase service-role credentials are not configured.")):
            r = self.client.get(BASE, headers=self.admin)
            self.assertEqual(r.status_code, 503)
            r = self.patch("AIAC-006", {"status": "approved"}, self.admin)
            self.assertEqual(r.status_code, 503)
        self.assertNotIn("service-role", r.text)

    def test_no_pii_in_errors_or_logs(self):
        self.store.fail_mutations = True
        with self.assertLogs("aiac", level="DEBUG") as logs:
            logging.getLogger("aiac").debug("capture-start")
            r = self.patch("AIAC-006", {"status": "rejected", "rejection_reason": "Private reason text"}, self.admin)
        output = "\n".join(logs.output) + r.text
        for secret in ("Farhan", "aiac-006@example.invalid", "Private reason text", "9876543210"):
            self.assertNotIn(secret, output)


# ------------------------------------------------------------------------------
# Regressions
# ------------------------------------------------------------------------------

class TestRegressions(AdminApplicationsTestBase):

    def test_cors_patch_preflight_on_status_endpoint(self):
        origin = settings.ALLOWED_ORIGINS[0]
        r = self.client.options(f"{BASE}/{uuid4()}/status", headers={
            "Origin": origin, "Access-Control-Request-Method": "PATCH",
            "Access-Control-Request-Headers": "authorization,content-type,idempotency-key"})
        self.assertEqual(r.status_code, 200)
        self.assertIn("PATCH", r.headers.get("access-control-allow-methods", ""))

    def test_auth_me_still_works(self):
        r = self.client.get("/api/v1/auth/me", headers=self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["role"], "admin")

    def test_public_submission_route_unchanged(self):
        paths = self.client.get("/openapi.json").json()["paths"]
        self.assertIn("post", paths["/api/v1/applications/"])
        self.assertNotIn("security", paths["/api/v1/applications/"]["post"])
        self.assertEqual(self.client.get("/health").status_code, 200)


if __name__ == "__main__":
    unittest.main()
