"""
API tests for Admin User Management and basic pod assignment (Phase 7B.4).

MOCKED: synthetic ES256 tokens, in-memory account store and an in-memory
user/pod store that mirrors the proposed SQL functions.
"""

import threading
import unittest
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.core import dependencies as deps
from app.main import app
from app.routers import admin_users as users_router
from tests.auth_test_utils import InMemoryAccountRepository, make_account, make_claims, make_es256_verifier, sign_es256
from tests.provisioning_test_utils import InMemoryUserAdminStore

USERS = "/api/v1/admin/users"
PODS = "/api/v1/admin/pods"
POD_A = UUID("aaaaaaaa-0000-4000-8000-000000000001")
POD_B = UUID("bbbbbbbb-0000-4000-8000-000000000002")
POD_ROWS = [{"id": str(POD_A), "badge": "POD 01", "name": "Applied Intelligence", "number": "01"},
            {"id": str(POD_B), "badge": "POD 02", "name": "Systems Research", "number": "02"}]


class UsersTestBase(unittest.TestCase):

    def setUp(self):
        self.verifier, _ = make_es256_verifier()
        self.accounts = InMemoryAccountRepository()
        self.store = InMemoryUserAdminStore(self.accounts, POD_ROWS)
        app.dependency_overrides[deps.get_jwt_verifier] = lambda: self.verifier
        app.dependency_overrides[deps.get_account_repository] = lambda: self.accounts
        app.dependency_overrides[users_router.get_user_admin_repository] = lambda: self.store
        self.client = TestClient(app)
        self.admin, self.admin_id = self.user("admin", name="Aarav Admin", email="aarav@example.invalid")
        self.members = {}
        for name, role, status in [("Bhavya Student", "student", "active"), ("Chirag Scholar", "scholar", "active"),
                                   ("Diya Faculty", "faculty", "active"), ("Eshan Lead", "pod_lead", "suspended"),
                                   ("Farah Pending", "student", "pending")]:
            headers, aid = self.user(role, status, name=name,
                                     email=f"{name.split()[0].lower()}@example.invalid")
            self.members[name.split()[0]] = (headers, aid)

    def tearDown(self):
        app.dependency_overrides.clear()

    def user(self, role, status="active", **kw):
        sub = uuid4()
        acct = make_account(sub, status=status, roles=(role,),
                            **{k: v for k, v in (("full_name", kw.get("name")), ("email", kw.get("email"))) if v})
        self.accounts.accounts[sub] = acct
        return {"Authorization": f"Bearer {sign_es256(make_claims(sub=str(sub)))}"}, acct.account_id

    def id_of(self, first):
        return self.members[first][1]

    def role_of(self, account_id):
        return next(a for a in self.accounts.accounts.values() if a.account_id == account_id).roles

    def status_of(self, account_id):
        return next(a for a in self.accounts.accounts.values() if a.account_id == account_id).account_status

    def patch(self, uid, what, body, headers=None, key=None):
        h = dict(headers or self.admin)
        if key:
            h["Idempotency-Key"] = key
        return self.client.patch(f"{USERS}/{uid}/{what}", json=body, headers=h)

    def put_pod(self, uid, pod, headers=None, key=None):
        h = dict(headers or self.admin)
        if key:
            h["Idempotency-Key"] = key
        return self.client.put(f"{USERS}/{uid}/pod", json={"pod_id": str(pod)}, headers=h)


class TestUserAccess(UsersTestBase):

    def endpoints(self):
        uid = self.id_of("Bhavya")
        return [("get", USERS, None), ("get", f"{USERS}/{uid}", None), ("get", f"{USERS}/{uid}/pod", None),
                ("patch", f"{USERS}/{uid}/role", {"role": "scholar"}),
                ("patch", f"{USERS}/{uid}/status", {"status": "suspended", "reason": "Policy review"}),
                ("put", f"{USERS}/{uid}/pod", {"pod_id": str(POD_A)}), ("delete", f"{USERS}/{uid}/pod", None),
                ("get", PODS, None)]

    def call(self, method, url, body, headers):
        kw = {"headers": headers}
        if body is not None:
            kw["json"] = body
        return getattr(self.client, method)(url, **kw)

    def test_non_admin_roles_denied_everywhere(self):
        for role in ("faculty", "pod_lead", "scholar", "student"):
            headers, _ = self.user(role)
            for method, url, body in self.endpoints():
                r = self.call(method, url, body, headers)
                self.assertEqual(r.status_code, 403, (role, method, url))
                self.assertNotIn("Bhavya", r.text)
        self.assertEqual(self.store.audit, [])

    def test_inactive_admins_and_anonymous_denied(self):
        for status in ("pending", "suspended", "inactive"):
            headers, _ = self.user("admin", status)
            for method, url, body in self.endpoints():
                self.assertEqual(self.call(method, url, body, headers).status_code, 403)
        for method, url, body in self.endpoints():
            self.assertEqual(self.call(method, url, body, {}).status_code, 401)

    def test_no_account_deletion_endpoint(self):
        self.assertEqual(self.client.delete(f"{USERS}/{self.id_of('Bhavya')}", headers=self.admin).status_code, 405)


class TestUserListing(UsersTestBase):

    def test_list_search_filter_paginate(self):
        r = self.client.get(USERS, params={"summary": "true"}, headers=self.admin)
        self.assertEqual(r.status_code, 200, r.text)
        body = r.json()
        self.assertEqual(body["total"], 6)
        self.assertEqual(body["summary"], {"total": 6, "pending": 1, "active": 4, "inactive": 0, "suspended": 1})
        self.assertEqual(r.headers["cache-control"], "no-store")
        names = lambda resp: [i["full_name"] for i in resp.json()["items"]]
        self.assertEqual(names(self.client.get(USERS, params={"search": "chirag"}, headers=self.admin)),
                         ["Chirag Scholar"])
        self.assertEqual(names(self.client.get(USERS, params={"role": "student"}, headers=self.admin)),
                         ["Bhavya Student", "Farah Pending"])
        self.assertEqual(names(self.client.get(USERS, params={"status": "suspended"}, headers=self.admin)),
                         ["Eshan Lead"])
        r = self.client.get(USERS, params={"page": 2, "page_size": 2}, headers=self.admin)
        self.assertEqual(names(r), ["Chirag Scholar", "Diya Faculty"])
        self.assertEqual(r.json()["total"], 6)

    def test_invalid_query_parameters(self):
        for params in ({"role": "superuser"}, {"status": "deleted"}, {"page_size": 500}, {"page": 0},
                       {"search": "a,b)or(x"}, {"sort": "random"}, {"pod_id": "nope"}):
            self.assertEqual(self.client.get(USERS, params=params, headers=self.admin).status_code, 422, params)

    def test_detail_and_not_found(self):
        r = self.client.get(f"{USERS}/{self.id_of('Diya')}", headers=self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual((r.json()["role"], r.json()["assigned_pod"]), ("faculty", None))
        self.assertNotIn("auth_user_id", r.json())
        r = self.client.get(f"{USERS}/{uuid4()}", headers=self.admin)
        self.assertEqual((r.status_code, r.json()["detail"]["code"]), (404, "ACCOUNT_NOT_FOUND"))
        self.assertEqual(self.client.get(f"{USERS}/not-a-uuid", headers=self.admin).status_code, 422)

    def test_store_failure_fails_closed(self):
        self.store.fail_ops = {"read", "mutation"}
        r = self.client.get(USERS, headers=self.admin)
        self.assertEqual((r.status_code, r.json()["detail"]["code"]), (503, "SERVICE_UNAVAILABLE"))
        self.assertEqual(self.patch(self.id_of("Bhavya"), "role", {"role": "scholar"}).status_code, 503)
        self.assertEqual(self.role_of(self.id_of("Bhavya")), ("student",))


class TestRolesAndStatus(UsersTestBase):

    def test_assign_role_with_audit(self):
        r = self.patch(self.id_of("Bhavya"), "role", {"role": "scholar", "reason": "Joined a pod project"})
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual((r.json()["role"], r.json()["previous_role"]), ("scholar", "student"))
        self.assertEqual(self.role_of(self.id_of("Bhavya")), ("scholar",))
        self.assertEqual(self.store.audit[-1]["action"], "role_changed")
        for role in ("faculty", "pod_lead", "student"):
            self.assertEqual(self.patch(self.id_of("Bhavya"), "role", {"role": role}).status_code, 200, role)

    def test_privilege_escalation_blocked(self):
        self.assertEqual(self.patch(self.id_of("Bhavya"), "role", {"role": "admin"}).status_code, 422)
        self.assertEqual(self.patch(self.id_of("Bhavya"), "role", {"role": "superuser"}).status_code, 422)
        self.assertEqual(self.patch(self.id_of("Bhavya"), "role", {"role": "scholar", "account_status": "active"}).status_code, 422)
        # Even a direct store call (as the SQL function would) refuses admin.
        from app.services.admin_store import AdminForbidden
        with self.assertRaises(AdminForbidden):
            self.store.set_role(actor_account_id=self.admin_id, user_id=self.id_of("Bhavya"), role="admin",
                                reason=None, idempotency_key=uuid4(), request_id="r")
        # A faculty member cannot change anyone's role (including their own).
        fac_headers, fac_id = self.members["Diya"]
        self.assertEqual(self.patch(fac_id, "role", {"role": "pod_lead"}, fac_headers).status_code, 403)
        self.assertEqual(self.role_of(self.id_of("Bhavya")), ("student",))

    def test_self_modification_blocked(self):
        r = self.patch(self.admin_id, "role", {"role": "faculty"})
        self.assertEqual((r.status_code, r.json()["detail"]["code"]), (409, "SELF_MODIFICATION_NOT_ALLOWED"))
        r = self.patch(self.admin_id, "status", {"status": "suspended", "reason": "Testing self"})
        self.assertEqual(r.status_code, 409)

    def test_admins_cannot_remove_each_other_concurrently(self):
        """Two admins demoting/suspending each other at the same time: the store
        (like the SQL advisory lock) serialises them, the loser is no longer an
        active admin, so at least one active admin always remains."""
        b_headers, b_id = self.user("admin")
        results = []
        barrier = threading.Barrier(2)

        def go(headers, target, body, what):
            barrier.wait()
            results.append(self.patch(target, what, body, headers))
        threads = [threading.Thread(target=go, args=(self.admin, b_id, {"role": "faculty"}, "role")),
                   threading.Thread(target=go, args=(b_headers, self.admin_id,
                                                     {"status": "suspended", "reason": "Rotation"}, "status"))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(sorted(r.status_code for r in results), [200, 403])
        active_admins = [a for a in self.accounts.accounts.values()
                         if a.roles == ("admin",) and a.account_status == "active"]
        self.assertEqual(len(active_admins), 1)

    def test_last_active_admin_guard(self):
        """The guard itself (defence in depth inside the transaction): target is the
        last active admin once the actor's own admin status is concurrently lost."""
        from app.services.admin_store import AdminConflict
        _, b_id = self.user("admin")
        original = self.store._other_active_admins
        self.store._other_active_admins = lambda account_id: []
        try:
            for call in (
                lambda: self.patch(b_id, "role", {"role": "faculty"}),
                lambda: self.patch(b_id, "status", {"status": "suspended", "reason": "Rotation"}),
                lambda: self.patch(b_id, "status", {"status": "inactive", "reason": "Rotation"}),
            ):
                r = call()
                self.assertEqual((r.status_code, r.json()["detail"]["code"]), (409, "LAST_ACTIVE_ADMIN"))
        finally:
            self.store._other_active_admins = original
        self.assertEqual((self.role_of(b_id), self.status_of(b_id)), (("admin",), "active"))
        self.assertEqual(self.store.audit, [])
        self.assertTrue(issubclass(AdminConflict, Exception))

    def test_suspend_deactivate_reactivate_and_activate(self):
        uid = self.id_of("Chirag")
        self.assertEqual(self.patch(uid, "status", {"status": "suspended"}).status_code, 422, "reason required")
        self.assertEqual(self.patch(uid, "status", {"status": "suspended", "reason": "ok"}).status_code, 422)
        r = self.patch(uid, "status", {"status": "suspended", "reason": "Conduct review"})
        self.assertEqual((r.status_code, r.json()["previous_status"]), (200, "active"))
        self.assertEqual(self.client.get("/api/v1/auth/me", headers=self.members["Chirag"][0]).status_code, 403)
        self.assertEqual(self.patch(uid, "status", {"status": "active"}).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/auth/me", headers=self.members["Chirag"][0]).status_code, 200)
        self.assertEqual(self.patch(uid, "status", {"status": "inactive", "reason": "Graduated"}).status_code, 200)
        r = self.patch(uid, "status", {"status": "suspended", "reason": "Not from inactive"})
        self.assertEqual(r.json()["detail"]["code"], "INVALID_STATUS_TRANSITION")
        self.assertEqual(self.patch(self.id_of("Farah"), "status", {"status": "active"}).status_code, 200)
        self.assertEqual(self.status_of(self.id_of("Farah")), "active")
        self.assertEqual(self.patch(uid, "status", {"status": "pending"}).status_code, 422)
        self.assertEqual(self.patch(uid, "status", {"status": "deleted"}).status_code, 422)

    def test_idempotent_retry_and_key_reuse(self):
        key = str(uuid4())
        first = self.patch(self.id_of("Bhavya"), "role", {"role": "scholar"}, key=key)
        second = self.patch(self.id_of("Bhavya"), "role", {"role": "scholar"}, key=key)
        self.assertEqual((first.json()["replayed"], second.json()["replayed"]), (False, True))
        self.assertEqual(len(self.store.audit), 1)
        r = self.patch(self.id_of("Chirag"), "role", {"role": "faculty"}, key=key)
        self.assertEqual(r.json()["detail"]["code"], "IDEMPOTENCY_KEY_REUSED")
        r = self.patch(self.id_of("Bhavya"), "role", {"role": "scholar"})
        self.assertEqual(r.json()["detail"]["code"], "ROLE_UNCHANGED")

    def test_failed_mutation_leaves_no_partial_state(self):
        self.store.fail_ops = {"mutation"}
        self.assertEqual(self.patch(self.id_of("Bhavya"), "status",
                                    {"status": "suspended", "reason": "Policy review"}).status_code, 503)
        self.assertEqual((self.status_of(self.id_of("Bhavya")), self.store.audit), ("active", []))

    def test_concurrent_role_changes_serialised(self):
        results = []
        key = str(uuid4())

        def go():
            results.append(self.patch(self.id_of("Bhavya"), "role", {"role": "scholar"}, key=key))
        threads = [threading.Thread(target=go) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertTrue(all(r.status_code == 200 for r in results))
        self.assertEqual(sum(not r.json()["replayed"] for r in results), 1)
        self.assertEqual(len(self.store.audit), 1)


class TestPods(UsersTestBase):

    def test_list_pods_for_dropdown(self):
        r = self.client.get(PODS, headers=self.admin)
        self.assertEqual(r.status_code, 200)
        self.assertEqual([p["badge"] for p in r.json()["items"]], ["POD 01", "POD 02"])

    def test_assign_change_remove_and_show(self):
        uid = self.id_of("Chirag")
        r = self.put_pod(uid, POD_A)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["assigned_pod"]["pod_badge"], "POD 01")
        self.assertEqual(self.client.get(f"{USERS}/{uid}/pod", headers=self.admin).json()["assigned_pod"]["pod_id"],
                         str(POD_A))
        listed = self.client.get(USERS, params={"pod_id": str(POD_A)}, headers=self.admin).json()["items"]
        self.assertEqual([i["full_name"] for i in listed], ["Chirag Scholar"])
        me = self.client.get("/api/v1/auth/me", headers=self.members["Chirag"][0]).json()
        self.assertEqual(me["assigned_pod"]["pod_name"], "Applied Intelligence")
        self.assertEqual(me["role"], "scholar", "pod assignment never changes the account role")
        r = self.put_pod(uid, POD_B)
        self.assertEqual(r.json()["previous_pod_id"], str(POD_A))
        r = self.client.delete(f"{USERS}/{uid}/pod", headers=self.admin)
        self.assertEqual((r.status_code, r.json()["pod_id"]), (200, None))
        self.assertIsNone(self.client.get("/api/v1/auth/me", headers=self.members["Chirag"][0]).json()["assigned_pod"])
        self.assertEqual(self.client.delete(f"{USERS}/{uid}/pod", headers=self.admin).json()["detail"]["code"],
                         "NO_POD_ASSIGNMENT")
        self.assertEqual([a["action"] for a in self.store.audit], ["pod_assigned", "pod_assigned", "pod_unassigned"])

    def test_invalid_and_duplicate_assignments(self):
        uid = self.id_of("Chirag")
        r = self.put_pod(uid, uuid4())
        self.assertEqual((r.status_code, r.json()["detail"]["code"]), (422, "INVALID_POD"))
        self.assertEqual(self.client.put(f"{USERS}/{uid}/pod", json={"pod_id": "x"}, headers=self.admin).status_code, 422)
        self.assertEqual(self.client.put(f"{USERS}/{uid}/pod", json={"pod_id": str(POD_A), "assignment_role": "pod_anchor"},
                                         headers=self.admin).status_code, 422)
        self.assertEqual(self.put_pod(uuid4(), POD_A).status_code, 404)
        self.assertEqual(self.put_pod(uid, POD_A).status_code, 200)
        r = self.put_pod(uid, POD_A)
        self.assertEqual((r.status_code, r.json()["detail"]["code"]), (409, "POD_ALREADY_ASSIGNED"))
        self.assertEqual(len(self.store.assignments), 1)

    def test_pod_assignment_never_publishes_or_changes_role(self):
        uid = self.id_of("Bhavya")
        self.put_pod(uid, POD_A)
        self.assertEqual(self.store.people_writes, 0)
        self.assertEqual(self.role_of(uid), ("student",))
        detail = self.client.get(f"{USERS}/{uid}", headers=self.admin).json()
        self.assertFalse(detail["linked_directory_profile"])

    def test_pending_member_has_no_pod_in_auth_me(self):
        uid = self.id_of("Farah")
        self.put_pod(uid, POD_A)
        me = self.client.get("/api/v1/auth/me", headers=self.members["Farah"][0]).json()
        self.assertEqual(me["account_status"], "pending")
        self.assertIsNone(me["assigned_pod"])


class TestRepositoryQueries(unittest.TestCase):
    """The production repository builds safe PostgREST queries and single RPCs."""

    def test_list_query_and_rpc_shapes(self):
        from tests.test_application_admin_repository import RecordingClient, _Result
        from app.services.user_admin_repository import (
            POD_EMBED, ROLE_EMBED, SupabaseUserAdminRepository, UserListQuery)
        client = RecordingClient(_Result([], 0))
        repo = SupabaseUserAdminRepository(lambda: client)
        repo.list_users(UserListQuery(page=2, page_size=10, search="bha", role="student", status="active",
                                      pod_id=POD_A))
        flat = str(client.calls)
        self.assertIn(f"{ROLE_EMBED}!inner(role)", flat)
        self.assertIn(f"{POD_EMBED}!inner", flat)
        self.assertIn(("account_roles.role", "student"), [c[1] for c in client.find("eq")])
        self.assertIn("full_name.ilike.*bha*", flat)
        self.assertEqual(client.find("range")[0][1], (10, 19))
        client = RecordingClient(_Result({"user_id": "u"}, None))
        SupabaseUserAdminRepository(lambda: client).set_pod(actor_account_id=uuid4(), user_id=uuid4(), pod_id=None,
                                                            idempotency_key=uuid4(), request_id="r")
        rpcs = client.find("rpc")
        self.assertEqual(len(rpcs), 1)
        self.assertEqual(rpcs[0][1][0], "admin_set_account_pod")
        self.assertIsNone(rpcs[0][1][1]["p_pod_id"])

    def test_rpc_error_mapping(self):
        from app.services.admin_store import AdminConflict, StoreUnavailable, map_rpc_error
        self.assertEqual(map_rpc_error("AC409", "LAST_ACTIVE_ADMIN").code, "LAST_ACTIVE_ADMIN")
        self.assertEqual(map_rpc_error("AC409", "raw text with a@b.c").code, "CONFLICT")
        self.assertIsInstance(map_rpc_error("AC409", "X"), AdminConflict)
        self.assertIsInstance(map_rpc_error("42P01", "relation missing"), StoreUnavailable)


if __name__ == "__main__":
    unittest.main()
