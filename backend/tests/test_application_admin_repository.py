"""
Unit tests for SupabaseApplicationAdminRepository and pod scope parsing.

MOCKED: a recording fake of the PostgREST query builder; no network.
Verifies query construction (scope, filters, search, sort, range), that empty
scopes never query the database, RPC parameters, and error mapping.
"""

import unittest
from uuid import uuid4

from postgrest.exceptions import APIError

from app.services.application_admin_repository import (
    ApplicationConflict,
    ApplicationForbidden,
    ApplicationListQuery,
    ApplicationNotFound,
    ApplicationStoreError,
    ApplicationValidationError,
    SupabaseApplicationAdminRepository,
)
from app.services.pod_scope import GLOBAL_SCOPE, NO_SCOPE, PodScope, parse_scope_mapping
from tests.admin_test_utils import POD1, POD2


class _Result:
    def __init__(self, data=None, count=None):
        self.data, self.count = data, count


class RecordingClient:
    """Records every builder call; returns configured results / raises."""

    def __init__(self, result=None, error=None):
        self.calls = []
        self.result = result or _Result([], 0)
        self.error = error

    def __getattr__(self, name):
        def method(*args, **kwargs):
            self.calls.append((name, args, kwargs))
            return self
        return method

    def execute(self):
        self.calls.append(("execute", (), {}))
        if self.error:
            raise self.error
        return self.result

    def names(self):
        return [c[0] for c in self.calls]

    def find(self, name):
        return [c for c in self.calls if c[0] == name]


def repo_with(client):
    return SupabaseApplicationAdminRepository(lambda: client)


class TestListQueryConstruction(unittest.TestCase):

    def test_admin_query_has_no_scope_filter(self):
        client = RecordingClient(_Result([{"id": "x"}], 1))
        rows, total = repo_with(client).list_applications(ApplicationListQuery(), GLOBAL_SCOPE)
        self.assertEqual(total, 1)
        self.assertEqual(client.find("in_"), [])
        self.assertEqual(client.find("table")[0][1], ("student_applications",))
        self.assertEqual(client.find("range")[0][1], (0, 19))

    def test_scoped_query_restricts_to_pods(self):
        client = RecordingClient()
        repo_with(client).list_applications(ApplicationListQuery(), PodScope(False, frozenset({POD1})))
        self.assertEqual(client.find("in_")[0][1], ("target_pod_id", [str(POD1)]))

    def test_empty_scope_never_queries(self):
        client = RecordingClient()
        self.assertEqual(repo_with(client).list_applications(ApplicationListQuery(), NO_SCOPE), ([], 0))
        self.assertEqual(repo_with(client).status_counts(NO_SCOPE)["submitted"], 0)
        self.assertEqual(client.calls, [])

    def test_filters_search_sort_and_pagination(self):
        client = RecordingClient()
        query = ApplicationListQuery(page=3, page_size=10, status="shortlisted", category="student_applicant",
                                     intake_cycle="Cycle 2026.1", pod_id=POD2, search="Ananya", sort="name_asc")
        repo_with(client).list_applications(query, GLOBAL_SCOPE)
        eqs = {c[1][0]: c[1][1] for c in client.find("eq")}
        self.assertEqual(eqs, {"status": "shortlisted", "application_category": "student_applicant",
                               "intake_cycle": "Cycle 2026.1", "target_pod_id": str(POD2)})
        self.assertEqual(client.find("or_")[0][1][0],
                         "full_name.ilike.*Ananya*,college_email.ilike.*Ananya*,"
                         "usn.ilike.*Ananya*,application_ref.ilike.*Ananya*")
        self.assertEqual([(c[1][0], c[2]["desc"]) for c in client.find("order")],
                         [("full_name", False), ("id", False)])
        self.assertEqual(client.find("range")[0][1], (20, 29))

    def test_status_counts_use_head_count(self):
        client = RecordingClient(_Result(None, 2))
        counts = repo_with(client).status_counts(GLOBAL_SCOPE)
        self.assertEqual(set(counts.values()), {2})
        self.assertTrue(all(c[2].get("head") is True for c in client.find("select")))

    def test_read_failure_is_store_error_without_details(self):
        client = RecordingClient(error=APIError({"message": 'relation "student_applications" does not exist',
                                                 "code": "42P01"}))
        with self.assertRaises(ApplicationStoreError) as ctx:
            repo_with(client).list_applications(ApplicationListQuery(), GLOBAL_SCOPE)
        self.assertNotIn("relation", str(ctx.exception))

    def test_client_unavailable(self):
        def factory():
            raise RuntimeError("not configured")
        with self.assertRaises(ApplicationStoreError):
            SupabaseApplicationAdminRepository(factory).get_application(uuid4())


class TestRpcMutations(unittest.TestCase):

    def call_status(self, client, scope=GLOBAL_SCOPE):
        return repo_with(client).set_status(
            actor_account_id=uuid4(), application_id=uuid4(), new_status="approved",
            expected_status=None, decision_notes=None, rejection_reason=None, scope=scope,
            idempotency_key=uuid4(), request_id="req-1")

    def test_single_rpc_call_per_mutation(self):
        client = RecordingClient(_Result({"application_id": "a", "status": "approved"}))
        self.call_status(client)
        rpc = client.find("rpc")
        self.assertEqual(len(rpc), 1)
        self.assertEqual(rpc[0][1][0], "admin_set_application_status")
        self.assertIsNone(rpc[0][1][1]["p_scope_pod_ids"])
        self.assertEqual(client.find("table"), [], "mutations must not use separate table requests")

    def test_scoped_rpc_passes_pod_list(self):
        client = RecordingClient(_Result([{"application_id": "a"}]))
        repo_with(client).record_review(actor_account_id=uuid4(), application_id=uuid4(),
                                        recommendation="needs_followup", notes="Valid notes",
                                        scope=PodScope(False, frozenset({POD1})),
                                        idempotency_key=uuid4(), request_id="r")
        self.assertEqual(client.find("rpc")[0][1][1]["p_scope_pod_ids"], [str(POD1)])

    def test_function_error_mapping(self):
        cases = [
            ({"code": "AC403", "message": "FORBIDDEN"}, ApplicationForbidden, None),
            ({"code": "AC404", "message": "APPLICATION_NOT_FOUND"}, ApplicationNotFound, None),
            ({"code": "AC409", "message": "APPLICATION_FINALIZED"}, ApplicationConflict, "APPLICATION_FINALIZED"),
            ({"code": "AC409", "message": "something with Applicant Name"}, ApplicationConflict, "CONFLICT"),
            ({"code": "AC422", "message": "REJECTION_REASON_REQUIRED"}, ApplicationValidationError, "REJECTION_REASON_REQUIRED"),
            ({"code": "PGRST202", "message": "Could not find the function"}, ApplicationStoreError, None),
            ({"code": "23514", "message": "violates check constraint"}, ApplicationStoreError, None),
        ]
        for error, exc_type, code in cases:
            with self.assertRaises(exc_type) as ctx:
                self.call_status(RecordingClient(error=APIError(error)))
            if code:
                self.assertEqual(ctx.exception.code, code)

    def test_unexpected_payload_fails_closed(self):
        for data in (None, [], {"unexpected": True}, "ok"):
            with self.assertRaises(ApplicationStoreError):
                self.call_status(RecordingClient(_Result(data)))


class TestScopeMappingParsing(unittest.TestCase):

    def test_valid_mapping(self):
        self.assertEqual(parse_scope_mapping("faculty:oversight|council_liaison, pod_lead:pod_anchor"),
                         {"faculty": frozenset({"oversight", "council_liaison"}),
                          "pod_lead": frozenset({"pod_anchor"})})

    def test_empty_mapping(self):
        self.assertEqual(parse_scope_mapping(""), {})

    def test_invalid_mapping_disables_all_scoped_access(self):
        for raw in ["admin:oversight", "faculty:", "faculty:superpower", "faculty oversight",
                    "scholar:researcher", "faculty:oversight,faculty:pod_anchor",
                    "faculty:oversight,pod_lead:bogus"]:
            self.assertEqual(parse_scope_mapping(raw), {}, raw)

    def test_scope_rpc_param(self):
        self.assertIsNone(GLOBAL_SCOPE.rpc_param())
        self.assertEqual(NO_SCOPE.rpc_param(), [])
        self.assertTrue(NO_SCOPE.is_empty)
        self.assertFalse(NO_SCOPE.allows(None))
        self.assertTrue(GLOBAL_SCOPE.allows(None))


if __name__ == "__main__":
    unittest.main()
