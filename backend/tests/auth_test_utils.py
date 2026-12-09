"""
Test-only helpers: synthetic signing keys, token factory and an in-memory
account repository. Nothing here is imported by production code.
"""

import dataclasses
import json
import time
from typing import Dict, Optional, Tuple
from uuid import UUID, uuid4

import jwt
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from jwt.algorithms import ECAlgorithm, RSAAlgorithm

from app.core.security import JWKSKeyProvider, JWTVerifierConfig, SupabaseJWTVerifier
from app.services.account_repository import AccountLookupError, AccountRecord, PodAssignment

TEST_ISSUER = "https://synthetic-test-project.supabase.invalid/auth/v1"
TEST_AUDIENCE = "authenticated"
TEST_JWKS_URL = "https://synthetic-test-project.supabase.invalid/auth/v1/.well-known/jwks.json"
TEST_KID = "synthetic-es256-key-1"

# Generated fresh per test run; never real Supabase keys.
EC_PRIVATE_KEY = ec.generate_private_key(ec.SECP256R1())
OTHER_EC_PRIVATE_KEY = ec.generate_private_key(ec.SECP256R1())
RSA_PRIVATE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
HMAC_TEST_SECRET = "synthetic-local-hmac-secret-for-tests-only-0123456789"


def public_jwk(private_key, kid: str) -> Dict:
    if isinstance(private_key, ec.EllipticCurvePrivateKey):
        data = json.loads(ECAlgorithm.to_jwk(private_key.public_key()))
        data["alg"] = "ES256"
    else:
        data = json.loads(RSAAlgorithm.to_jwk(private_key.public_key()))
        data["alg"] = "RS256"
    data["kid"] = kid
    data["use"] = "sig"
    return data


class StubJWKSFetcher:
    """Serves a fixed JWKS document and counts fetches."""

    def __init__(self, keys=None, fail: bool = False):
        self.document = {"keys": keys if keys is not None else [public_jwk(EC_PRIVATE_KEY, TEST_KID)]}
        self.fail = fail
        self.calls = 0

    def __call__(self, url: str, timeout: float) -> Dict:
        self.calls += 1
        assert url == TEST_JWKS_URL, "verifier must only contact the configured JWKS URL"
        if self.fail:
            raise ConnectionError("synthetic network failure")
        return self.document


def es256_config(**overrides) -> JWTVerifierConfig:
    values = dict(
        algorithms=("ES256",),
        issuer=TEST_ISSUER,
        audience=TEST_AUDIENCE,
        leeway_seconds=0,
        jwks_url=TEST_JWKS_URL,
    )
    values.update(overrides)
    return JWTVerifierConfig(**values)


def make_es256_verifier(fetcher: Optional[StubJWKSFetcher] = None, **provider_kwargs) -> Tuple[SupabaseJWTVerifier, StubJWKSFetcher]:
    fetcher = fetcher or StubJWKSFetcher()
    config = es256_config()
    provider = JWKSKeyProvider(config.jwks_url, config.algorithms, fetcher=fetcher, **provider_kwargs)
    return SupabaseJWTVerifier(config, key_provider=provider), fetcher


def make_claims(sub=None, **overrides) -> Dict:
    now = int(time.time())
    claims = {
        "sub": str(uuid4()) if sub is None else sub,
        "iss": TEST_ISSUER,
        "aud": TEST_AUDIENCE,
        "iat": now,
        "exp": now + 600,
        "role": "authenticated",
        "email": "synthetic.user@example.invalid",
        "session_id": "synthetic-session",
    }
    if sub is _DROP:
        claims.pop("sub")
    for key, value in overrides.items():
        if value is _DROP:
            claims.pop(key, None)
        else:
            claims[key] = value
    return claims


_DROP = object()
DROP = _DROP


def sign_es256(claims: Dict, kid: str = TEST_KID, key=None, extra_headers: Optional[Dict] = None) -> str:
    headers = {"kid": kid}
    if extra_headers:
        headers.update(extra_headers)
    return jwt.encode(claims, key or EC_PRIVATE_KEY, algorithm="ES256", headers=headers)


class InMemoryAccountRepository:
    """Injected test double for the authoritative account store."""

    def __init__(self, accounts: Optional[Dict[UUID, AccountRecord]] = None, fail: bool = False,
                 pods: Optional[Dict[UUID, Tuple[PodAssignment, ...]]] = None):
        self.accounts = accounts or {}
        self.pods = pods or {}
        self.account_pods: Dict[UUID, object] = {}
        self.fail = fail
        self.lookups = 0

    def get_account_by_auth_user_id(self, auth_user_id: UUID) -> Optional[AccountRecord]:
        self.lookups += 1
        if self.fail:
            raise AccountLookupError("synthetic lookup failure")
        return self.accounts.get(auth_user_id)

    def get_pod_assignments(self, person_id: UUID):
        if self.fail:
            raise AccountLookupError("synthetic lookup failure")
        return self.pods.get(person_id, ())

    def get_account_pod(self, account_id: UUID):
        if self.fail:
            raise AccountLookupError("synthetic lookup failure")
        return self.account_pods.get(account_id)

    def update_own_department(self, account_id: UUID, auth_user_id: UUID, department):
        # Mirrors the PostgREST filter: id AND auth_user_id AND status = active.
        if self.fail or getattr(self, "fail_writes", False):
            raise AccountLookupError("synthetic write failure")
        self.writes = getattr(self, "writes", []) + [(account_id, auth_user_id, department)]
        account = self.accounts.get(auth_user_id)
        if account is None or account.account_id != account_id or account.account_status != "active":
            return False
        self.accounts[auth_user_id] = dataclasses.replace(account, department=department)
        return True


def make_account(auth_user_id: UUID, status: str = "active", roles=("student",), **overrides) -> AccountRecord:
    values = dict(
        account_id=uuid4(),
        auth_user_id=auth_user_id,
        account_status=status,
        roles=tuple(roles),
        full_name="Synthetic Test User",
        email="synthetic.user@example.invalid",
        person_id=None,
        usn_or_employee_id=None,
        department="Department of CSE",
        account_category="student_applicant",
    )
    values.update(overrides)
    return AccountRecord(**values)
