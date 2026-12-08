"""
API-level tests for authentication / RBAC dependencies, GET /api/v1/auth/me,
CORS PATCH preflight and regressions on existing routes.

Production dependencies are exercised for real; only the trust anchor (a
synthetic local JWKS) and the account store (an in-memory repository) are
injected via app.dependency_overrides. No live Supabase access.
"""

import unittest
from unittest.mock import MagicMock, patch
from uuid import uuid4

from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient

from app.core import dependencies as deps
from app.core.config import settings
from app.main import app
from app.services.account_repository import PodAssignment
from tests.auth_test_utils import (
    InMemoryAccountRepository,
    make_account,
    make_claims,
    make_es256_verifier,
    sign_es256,
)

ME_URL = "/api/v1/auth/me"


def _bearer(token):
    return {"Authorization": f"Bearer {token}"}


class AuthTestBase(unittest.TestCase):
    """Wires a synthetic verifier and in-memory repository into an app."""

    target_app = app

    def setUp(self):
        self.verifier, _ = make_es256_verifier()
        self.repo = InMemoryAccountRepository()
        self.target_app.dependency_overrides[deps.get_jwt_verifier] = lambda: self.verifier
        self.target_app.dependency_overrides[deps.get_account_repository] = lambda: self.repo
        self.client = TestClient(self.target_app)

    def tearDown(self):
        self.target_app.dependency_overrides.clear()

    def add_user(self, status="active", roles=("student",), **kwargs):
        sub = uuid4()
        self.repo.accounts[sub] = make_account(sub, status=status, roles=roles, **kwargs)
        return sub, sign_es256(make_claims(sub=str(sub)))


# ------------------------------------------------------------------------------
# GET /api/v1/auth/me
# ------------------------------------------------------------------------------

class TestAuthMeEndpoint(AuthTestBase):

    def test_missing_bearer_token(self):
        response = self.client.get(ME_URL)
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.headers.get("www-authenticate"), "Bearer")
        self.assertEqual(response.json()["detail"]["code"], "INVALID_TOKEN")
        self.assertEqual(self.repo.lookups, 0)

    def test_malformed_authorization_header(self):
        for header in ["Basic dXNlcjpwYXNz", "Bearer", "Bearer ", "Token abc.def.ghi",
                       "bearer not-a-jwt", "Bearer a.b.c"]:
            response = self.client.get(ME_URL, headers={"Authorization": header})
            self.assertEqual(response.status_code, 401, header)
        self.assertEqual(self.repo.lookups, 0, "invalid tokens must be rejected before DB lookup")

    def test_invalid_token_rejected_before_db(self):
        _, token = self.add_user()
        response = self.client.get(ME_URL, headers=_bearer(token[:-4] + "AAAA"))
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.repo.lookups, 0)

    def test_successful_me_for_active_scholar(self):
        person_id, pod_id = uuid4(), uuid4()
        sub, token = self.add_user(roles=("scholar",), person_id=person_id)
        self.repo.pods[person_id] = (PodAssignment(pod_id=pod_id, assignment_role="researcher",
                                                   pod_badge="POD 01", pod_name="Synthetic Pod"),)
        response = self.client.get(ME_URL, headers=_bearer(token))
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        account = self.repo.accounts[sub]
        self.assertEqual(body["user_id"], str(account.account_id))
        self.assertEqual(body["role"], "scholar")
        self.assertEqual(body["account_status"], "active")
        self.assertEqual(body["pod_scope"], "assigned")
        self.assertEqual(body["pods"][0]["pod_id"], str(pod_id))
        self.assertIn("view_own_profile", body["permissions"])
        self.assertEqual(response.headers.get("cache-control"), "no-store")
        # No identity-provider internals, tokens or secrets in the response.
        text = response.text
        for forbidden in ("auth_user_id", "access_token", "app_metadata", token, "password"):
            self.assertNotIn(forbidden, text)

    def test_pending_account_gets_minimal_profile(self):
        _, token = self.add_user(status="pending", roles=("student",))
        body = self.client.get(ME_URL, headers=_bearer(token)).json()
        self.assertEqual(body["account_status"], "pending")
        self.assertEqual(body["permissions"], ["view_own_profile"])
        self.assertEqual(body["pods"], [])
        self.assertEqual(body["pod_scope"], "none")

    def test_missing_institutional_account(self):
        token = sign_es256(make_claims())
        response = self.client.get(ME_URL, headers=_bearer(token))
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["detail"]["code"], "ACCOUNT_PROVISIONING_REQUIRED")

    def test_missing_canonical_role(self):
        _, token = self.add_user(roles=())
        response = self.client.get(ME_URL, headers=_bearer(token))
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["detail"]["code"], "ROLE_NOT_ASSIGNED")

    def test_multiple_or_unknown_roles_fail_closed(self):
        for roles in [("admin", "student"), ("superuser",), ("Admin",)]:
            _, token = self.add_user(roles=roles)
            response = self.client.get(ME_URL, headers=_bearer(token))
            self.assertEqual(response.status_code, 403, roles)

    def test_suspended_account(self):
        _, token = self.add_user(status="suspended", roles=("admin",))
        response = self.client.get(ME_URL, headers=_bearer(token))
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["detail"]["code"], "ACCOUNT_DISABLED")

    def test_inactive_account(self):
        _, token = self.add_user(status="inactive")
        response = self.client.get(ME_URL, headers=_bearer(token))
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["detail"]["code"], "ACCOUNT_DISABLED")

    def test_unknown_account_status_fails_closed(self):
        _, token = self.add_user(status="archived")
        self.assertEqual(self.client.get(ME_URL, headers=_bearer(token)).status_code, 403)

    def test_jwt_role_claim_cannot_override_database_role(self):
        sub = uuid4()
        self.repo.accounts[sub] = make_account(sub, roles=("faculty",))
        token = sign_es256(make_claims(sub=str(sub), app_metadata={"role": "admin"},
                                       user_metadata={"role": "admin"}))
        body = self.client.get(ME_URL, headers={**_bearer(token), "X-Role": "admin"}).json()
        self.assertEqual(body["role"], "faculty")

    def test_database_lookup_failure_fails_closed(self):
        _, token = self.add_user()
        self.repo.fail = True
        response = self.client.get(ME_URL, headers=_bearer(token))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "AUTH_UNAVAILABLE")
        self.assertNotIn("synthetic lookup failure", response.text)


class TestFailClosedProductionWiring(unittest.TestCase):
    """Real providers, no fake accounts: missing config/tables must fail closed."""

    def tearDown(self):
        app.dependency_overrides.clear()
        deps._build_verifier.cache_clear()

    def test_missing_trusted_jwt_configuration(self):
        deps._build_verifier.cache_clear()
        with patch.object(settings, "SUPABASE_JWT_ALGORITHMS", ""), \
             patch.object(settings, "SUPABASE_JWT_ISSUER", ""):
            response = TestClient(app).get(ME_URL, headers=_bearer(sign_es256(make_claims())))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["detail"]["code"], "AUTH_UNAVAILABLE")
        self.assertNotIn("SUPABASE", response.text)

    def test_unconfigured_database_fails_closed(self):
        verifier, _ = make_es256_verifier()
        app.dependency_overrides[deps.get_jwt_verifier] = lambda: verifier
        with patch("app.database.connection.get_supabase_admin_client",
                   side_effect=RuntimeError("Supabase service-role credentials are not configured.")):
            response = TestClient(app).get(ME_URL, headers=_bearer(sign_es256(make_claims())))
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("service-role", response.text)

    def test_missing_tables_fail_closed_without_leaking_internals(self):
        verifier, _ = make_es256_verifier()
        app.dependency_overrides[deps.get_jwt_verifier] = lambda: verifier
        client = MagicMock()
        client.table.return_value.select.return_value.eq.return_value.limit.return_value \
            .execute.side_effect = Exception('relation "public.user_accounts" does not exist')
        with patch("app.database.connection.get_supabase_admin_client", return_value=client):
            response = TestClient(app).get(ME_URL, headers=_bearer(sign_es256(make_claims())))
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("user_accounts", response.text)
        client.auth.assert_not_called()


# ------------------------------------------------------------------------------
# Reusable RBAC dependencies (test-only routes on an isolated app)
# ------------------------------------------------------------------------------

rbac_app = FastAPI()


@rbac_app.get("/active")
def _active(user: deps.CurrentUser = Depends(deps.require_active_account)):
    return {"role": user.role}


@rbac_app.get("/admin-only")
def _admin_only(user: deps.CurrentUser = Depends(deps.require_admin)):
    return {"role": user.role}


@rbac_app.get("/reviewers")
def _reviewers(user: deps.CurrentUser = Depends(deps.require_roles("admin", "faculty", "pod_lead"))):
    return {"role": user.role}


class TestRBACDependencies(AuthTestBase):

    target_app = rbac_app

    def test_active_account_passes(self):
        _, token = self.add_user(roles=("student",))
        self.assertEqual(self.client.get("/active", headers=_bearer(token)).status_code, 200)

    def test_pending_account_denied_on_protected_route(self):
        _, token = self.add_user(status="pending", roles=("admin",))
        response = self.client.get("/active", headers=_bearer(token))
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["detail"]["code"], "ACCOUNT_PENDING")

    def test_suspended_admin_denied(self):
        _, token = self.add_user(status="suspended", roles=("admin",))
        self.assertEqual(self.client.get("/admin-only", headers=_bearer(token)).status_code, 403)

    def test_admin_only_allows_admin(self):
        _, token = self.add_user(roles=("admin",))
        response = self.client.get("/admin-only", headers=_bearer(token))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["role"], "admin")

    def test_faculty_denied_admin_only(self):
        _, token = self.add_user(roles=("faculty",))
        response = self.client.get("/admin-only", headers=_bearer(token))
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.json()["detail"]["code"], "INSUFFICIENT_ROLE")

    def test_jwt_admin_claim_does_not_grant_admin(self):
        sub = uuid4()
        self.repo.accounts[sub] = make_account(sub, roles=("student",))
        token = sign_es256(make_claims(sub=str(sub), app_metadata={"role": "admin"}))
        response = self.client.get("/admin-only", headers={**_bearer(token), "X-User-Role": "admin"})
        self.assertEqual(response.status_code, 403)

    def test_require_roles_multiple(self):
        for role, expected in [("faculty", 200), ("pod_lead", 200), ("admin", 200),
                               ("scholar", 403), ("student", 403)]:
            _, token = self.add_user(roles=(role,))
            self.assertEqual(self.client.get("/reviewers", headers=_bearer(token)).status_code,
                             expected, role)

    def test_unauthenticated_admin_route(self):
        self.assertEqual(self.client.get("/admin-only").status_code, 401)

    def test_account_lookup_failure_on_protected_route(self):
        _, token = self.add_user(roles=("admin",))
        self.repo.fail = True
        self.assertEqual(self.client.get("/admin-only", headers=_bearer(token)).status_code, 503)

    def test_require_roles_rejects_unknown_role_names(self):
        with self.assertRaises(ValueError):
            deps.require_roles("superadmin")
        with self.assertRaises(ValueError):
            deps.require_roles()


# ------------------------------------------------------------------------------
# Shared FastAPI integration & regressions
# ------------------------------------------------------------------------------

class TestSharedIntegration(unittest.TestCase):

    def setUp(self):
        self.client = TestClient(app)

    def test_cors_patch_preflight(self):
        origin = settings.ALLOWED_ORIGINS[0]
        response = self.client.options(
            "/api/v1/auth/me",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "PATCH",
                "Access-Control-Request-Headers": "authorization,content-type",
            },
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("PATCH", response.headers.get("access-control-allow-methods", ""))
        self.assertEqual(response.headers.get("access-control-allow-origin"), origin)

    def test_cors_preflight_from_unlisted_origin_rejected(self):
        response = self.client.options(
            "/api/v1/auth/me",
            headers={"Origin": "https://attacker.invalid", "Access-Control-Request-Method": "PATCH"},
        )
        self.assertNotEqual(response.headers.get("access-control-allow-origin"), "https://attacker.invalid")

    def test_health_endpoint_regression(self):
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["status"], "healthy")

    @patch("app.routers.applications.submit_application")
    def test_public_application_submission_regression(self, mock_submit):
        mock_submit.return_value = {"application_ref": "AIAC-SYNTHETIC", "submitted_at": "2026-12-08T00:00:00Z"}
        payload = {
            "full_name": "Test Student", "usn": "BMS123", "college_email": "test@example.com",
            "phone": "9876543210", "college": "BMS Institute of Technology",
            "program": "Computer Science", "study_year": "3rd year",
            "github_url": "https://github.com/test", "research_interest": "AI",
            "experience": "Beginner Python experience",
            "motivation": "I want to learn and contribute to research projects.",
            "weekly_hours": "8–10 hours", "evaluation_acknowledged": True,
        }
        # Public submission requires no Authorization header.
        response = self.client.post("/api/v1/applications/", json=payload)
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["application_ref"], "AIAC-SYNTHETIC")

    def test_existing_routes_still_registered(self):
        paths = self.client.get("/openapi.json").json()["paths"]
        for path, method in [("/", "get"), ("/health", "get"),
                             ("/api/v1/applications/", "post"), ("/api/v1/auth/me", "get")]:
            self.assertIn(method, paths.get(path, {}), path)


if __name__ == "__main__":
    unittest.main()
