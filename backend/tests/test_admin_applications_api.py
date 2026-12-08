"""
API tests for Admin Application Management (Phase 7B.3).

MOCKED: synthetic ES256 tokens, in-memory account repository and in-memory
application store (mirrors the proposed SQL functions). The real SQL
functions are verified separately on a disposable PostgreSQL (PGlite).
"""

import logging
import threading
import unittest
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
# Pod scope (faculty / pod_lead)
# ------------------------------------------------------------------------------

class TestPodScope(AdminApplicationsTestBase):

    def test_faculty_lists_only_assigned_pod(self):
        r = self.client.get(BASE, headers=self.faculty)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(sorted(self.refs(r)), ["AIAC-001", "AIAC-002", "AIAC-006"])
        self.assertEqual(r.json()["scope"], "assigned")
        self.assertEqual(r.json()["summary"]["total"], 3)
        for name in ("Chitra", "Deepak", "Esha"):
            self.assertNotIn(name, r.text)

    def test_faculty_cannot_widen_scope_with_pod_filter(self):
        r = self.client.get(BASE, params={"pod_id": str(POD2)}, headers=self.faculty)
        self.assertEqual(r.json()["items"], [])

    def test_cross_pod_detail_denied(self):
        for headers in (self.faculty, self.pod_lead):
            self.assertEqual(self.client.get(f"{BASE}/{self.app_id('AIAC-001')}", headers=headers).status_code, 200)
            r = self.client.get(f"{BASE}/{self.app_id('AIAC-003')}", headers=headers)
            self.assertEqual(r.status_code, 403)
            self.assertNotIn("Chitra", r.text)
            # Applications without a target pod are admin-only.
            self.assertEqual(self.client.get(f"{BASE}/{self.app_id('AIAC-005')}", headers=headers).status_code, 403)

    def test_cross_pod_mutations_denied(self):
        aid = self.app_id("AIAC-003")
        r = self.client.post(f"{BASE}/{aid}/review", headers=self.faculty,
                             json={"recommendation": "recommend_approve", "review_notes": "Looks promising"})
        self.assertEqual(r.status_code, 403)
        r = self.client.patch(f"{BASE}/{aid}/status", headers=self.faculty, json={"status": "under_review"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.by_ref["AIAC-003"]["status"], "submitted")
        self.assertEqual(self.store.audit, [])

    def test_unconfirmed_mapping_fails_closed(self):
        self.mapping = {}
        r = self.client.get(BASE, headers=self.faculty)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["items"], [])
        self.assertEqual(r.json()["summary"]["total"], 0)
        self.assertEqual(self.client.get(f"{BASE}/{self.app_id('AIAC-001')}", headers=self.faculty).status_code, 403)
        r = self.client.post(f"{BASE}/{self.app_id('AIAC-001')}/review", headers=self.pod_lead,
                             json={"recommendation": "needs_followup", "review_notes": "Need more detail"})
        self.assertEqual(r.status_code, 403)

    def test_faculty_without_directory_link_has_no_scope(self):
        headers = self.user("faculty", person_pods=[(POD1, "oversight")], link_person=False)
        self.assertEqual(self.client.get(BASE, headers=headers).json()["items"], [])

    def test_wrong_assignment_role_gives_no_scope(self):
        headers = self.user("faculty", person_pods=[(POD1, "researcher")])
        self.assertEqual(self.client.get(BASE, headers=headers).json()["items"], [])

    def test_scope_lookup_failure_fails_closed(self):
        self.accounts.pods.clear()
        original = self.accounts.get_pod_assignments

        def boom(person_id):
            from app.services.account_repository import AccountLookupError
            raise AccountLookupError("synthetic")
        self.accounts.get_pod_assignments = boom
        try:
            r = self.client.get(BASE, headers=self.faculty)
        finally:
            self.accounts.get_pod_assignments = original
        self.assertEqual(r.status_code, 503)


# ------------------------------------------------------------------------------
# Reviews, transitions and decisions
# ------------------------------------------------------------------------------

class TestReviewsAndDecisions(AdminApplicationsTestBase):

    def test_pod_lead_review_is_recommendation_only(self):
        r = self.review("AIAC-001", self.pod_lead)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["status"], "submitted")
        self.assertEqual(self.store.reviews[-1]["reviewer_role"], "pod_lead")
        self.assertEqual(len(self.store.audit), 1)

    def test_pod_lead_cannot_change_status_or_shortlist(self):
        for status in ("under_review", "shortlisted", "approved", "rejected"):
            body = {"status": status}
            if status == "rejected":
                body["rejection_reason"] = "Not a good fit now"
            r = self.patch("AIAC-006" if status != "under_review" else "AIAC-001", body, self.pod_lead)
            self.assertEqual(r.status_code, 403, status)
        self.assertEqual(self.store.audit, [])

    def test_faculty_review_advances_to_under_review(self):
        r = self.review("AIAC-001", self.faculty)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()["status"], "under_review")
        self.assertEqual(r.json()["previous_status"], "submitted")
        detail = self.client.get(f"{BASE}/{self.app_id('AIAC-001')}", headers=self.admin).json()
        self.assertEqual(detail["reviews"][0]["recommendation"], "recommend_approve")
        self.assertEqual(detail["review_recommendation"], "recommend_approve")

    def test_faculty_scoped_shortlist(self):
        self.assertEqual(self.patch("AIAC-001", {"status": "under_review"}, self.faculty).status_code, 200)
        r = self.patch("AIAC-001", {"status": "shortlisted", "expected_status": "under_review"}, self.faculty)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["status"], "shortlisted")
        self.assertEqual(self.store.audit[-1]["action"], "application_status_changed")

    def test_non_admin_final_decisions_denied(self):
        for headers in (self.faculty, self.pod_lead):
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
        self.assertEqual(self.review("AIAC-001", self.faculty, key=key).status_code, 200)
        r = self.review("AIAC-001", self.faculty, key=key)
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
