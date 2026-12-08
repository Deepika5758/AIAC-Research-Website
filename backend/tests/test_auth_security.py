"""
Unit tests for stateless JWT verification and trusted configuration
(app/core/security.py). Synthetic local keys only; no network access.
"""

import time
import unittest
from types import SimpleNamespace
from uuid import uuid4

import jwt

from app.core.security import (
    AuthConfigurationError,
    JWKSKeyProvider,
    KeySourceUnavailableError,
    SupabaseJWTVerifier,
    TokenVerificationError,
    build_jwt_config,
)
from tests.auth_test_utils import (
    DROP,
    EC_PRIVATE_KEY,
    HMAC_TEST_SECRET,
    OTHER_EC_PRIVATE_KEY,
    RSA_PRIVATE_KEY,
    TEST_AUDIENCE,
    TEST_ISSUER,
    TEST_JWKS_URL,
    TEST_KID,
    StubJWKSFetcher,
    es256_config,
    make_claims,
    make_es256_verifier,
    public_jwk,
    sign_es256,
)


class TestJWTVerification(unittest.TestCase):

    def setUp(self):
        self.verifier, self.fetcher = make_es256_verifier()

    def assertRejected(self, token):
        with self.assertRaises(TokenVerificationError):
            self.verifier.verify(token)

    def test_valid_synthetic_token(self):
        sub = str(uuid4())
        identity = self.verifier.verify(sign_es256(make_claims(sub=sub)))
        self.assertEqual(str(identity.auth_user_id), sub)
        self.assertEqual(identity.email, "synthetic.user@example.invalid")

    def test_invalid_signature(self):
        # Signed by a different key but claiming the trusted kid.
        self.assertRejected(sign_es256(make_claims(), key=OTHER_EC_PRIVATE_KEY))

    def test_tampered_payload(self):
        token = sign_es256(make_claims())
        header, payload, signature = token.split(".")
        forged = jwt.utils.base64url_encode(
            b'{"sub":"' + str(uuid4()).encode() + b'","aud":"authenticated"}'
        ).decode()
        self.assertRejected(".".join([header, forged, signature]))

    def test_expired_token(self):
        now = int(time.time())
        self.assertRejected(sign_es256(make_claims(iat=now - 7200, exp=now - 3600)))

    def test_missing_exp(self):
        self.assertRejected(sign_es256(make_claims(exp=DROP)))

    def test_not_yet_valid_token(self):
        self.assertRejected(sign_es256(make_claims(nbf=int(time.time()) + 3600)))

    def test_issued_in_future(self):
        now = int(time.time())
        self.assertRejected(sign_es256(make_claims(iat=now + 3600, exp=now + 7200)))

    def test_incorrect_issuer(self):
        self.assertRejected(sign_es256(make_claims(iss="https://attacker.invalid/auth/v1")))

    def test_incorrect_audience(self):
        self.assertRejected(sign_es256(make_claims(aud="anon")))

    def test_unsigned_alg_none_token(self):
        token = jwt.encode(make_claims(), None, algorithm="none")
        self.assertRejected(token)

    def test_unsigned_token_with_stripped_signature(self):
        token = sign_es256(make_claims())
        self.assertRejected(token.rsplit(".", 1)[0] + ".")

    def test_unexpected_algorithm_hs256(self):
        # Algorithm-confusion attempt: HS256 is not in the ES256 allowlist.
        token = jwt.encode(make_claims(), HMAC_TEST_SECRET, algorithm="HS256",
                           headers={"kid": TEST_KID})
        self.assertRejected(token)

    def test_unexpected_algorithm_rs256(self):
        token = jwt.encode(make_claims(), RSA_PRIVATE_KEY, algorithm="RS256",
                           headers={"kid": TEST_KID})
        self.assertRejected(token)

    def test_token_supplied_key_url_rejected(self):
        token = sign_es256(make_claims(), extra_headers={"jku": "https://attacker.invalid/jwks.json"})
        self.assertRejected(token)
        token = sign_es256(make_claims(), extra_headers={"x5u": "https://attacker.invalid/cert"})
        self.assertRejected(token)

    def test_embedded_jwk_rejected(self):
        token = sign_es256(make_claims(), key=OTHER_EC_PRIVATE_KEY,
                           extra_headers={"jwk": public_jwk(OTHER_EC_PRIVATE_KEY, "x")})
        self.assertRejected(token)

    def test_missing_kid(self):
        token = jwt.encode(make_claims(), EC_PRIVATE_KEY, algorithm="ES256")
        self.assertRejected(token)

    def test_unknown_kid(self):
        self.assertRejected(sign_es256(make_claims(), kid="forged-kid"))

    def test_missing_subject(self):
        self.assertRejected(sign_es256(make_claims(sub=DROP)))

    def test_invalid_subject(self):
        self.assertRejected(sign_es256(make_claims(sub="not-a-uuid")))
        self.assertRejected(sign_es256(make_claims(sub="")))

    def test_anon_and_service_role_tokens_rejected(self):
        self.assertRejected(sign_es256(make_claims(role="anon")))
        self.assertRejected(sign_es256(make_claims(role="service_role")))

    def test_anonymous_session_rejected(self):
        self.assertRejected(sign_es256(make_claims(is_anonymous=True)))

    def test_malformed_tokens(self):
        for token in ["", "abc", "a.b", "a.b.c.d", "not.a.jwt", "x" * 9000]:
            self.assertRejected(token)

    def test_role_claims_are_not_returned_as_authority(self):
        identity = self.verifier.verify(
            sign_es256(make_claims(app_metadata={"role": "admin"}, user_metadata={"role": "admin"}))
        )
        self.assertFalse(hasattr(identity, "role"))
        self.assertFalse(hasattr(identity, "claims"))


class TestJWKSKeyProvider(unittest.TestCase):

    def test_unknown_kid_refresh_is_rate_limited(self):
        clock = [1000.0]
        verifier, fetcher = make_es256_verifier(
            min_refresh_interval_seconds=30, clock=lambda: clock[0]
        )
        verifier.verify(sign_es256(make_claims()))
        self.assertEqual(fetcher.calls, 1)
        for _ in range(5):
            with self.assertRaises(TokenVerificationError):
                verifier.verify(sign_es256(make_claims(), kid="forged-kid"))
        self.assertEqual(fetcher.calls, 1, "forged kids must not flood the JWKS endpoint")

    def test_key_rotation_picked_up_after_cooldown(self):
        clock = [1000.0]
        fetcher = StubJWKSFetcher()
        verifier, _ = make_es256_verifier(fetcher, min_refresh_interval_seconds=30,
                                          clock=lambda: clock[0])
        verifier.verify(sign_es256(make_claims()))
        fetcher.document = {"keys": [public_jwk(EC_PRIVATE_KEY, TEST_KID),
                                     public_jwk(OTHER_EC_PRIVATE_KEY, "rotated-key-2")]}
        clock[0] += 31
        verifier.verify(sign_es256(make_claims(), kid="rotated-key-2", key=OTHER_EC_PRIVATE_KEY))
        self.assertEqual(fetcher.calls, 2)

    def test_jwks_unavailable_fails_closed(self):
        verifier, _ = make_es256_verifier(StubJWKSFetcher(fail=True))
        with self.assertRaises(KeySourceUnavailableError):
            verifier.verify(sign_es256(make_claims()))

    def test_jwks_key_with_wrong_algorithm_ignored(self):
        # An RSA key published under the trusted kid must not verify ES256 tokens
        # and RSA keys are filtered out when only ES256 is allowed.
        fetcher = StubJWKSFetcher(keys=[public_jwk(RSA_PRIVATE_KEY, TEST_KID)])
        verifier, _ = make_es256_verifier(fetcher)
        with self.assertRaises(TokenVerificationError):
            verifier.verify(sign_es256(make_claims()))

    def test_private_or_symmetric_jwks_entries_ignored(self):
        fetcher = StubJWKSFetcher(keys=[{"kty": "oct", "k": "c2VjcmV0", "kid": TEST_KID, "alg": "HS256"}])
        verifier, _ = make_es256_verifier(fetcher)
        with self.assertRaises(TokenVerificationError):
            verifier.verify(sign_es256(make_claims()))

    def test_rs256_jwks_path(self):
        from app.core.security import JWTVerifierConfig
        config = JWTVerifierConfig(algorithms=("RS256",), issuer=TEST_ISSUER,
                                   audience=TEST_AUDIENCE, leeway_seconds=0, jwks_url=TEST_JWKS_URL)
        fetcher = StubJWKSFetcher(keys=[public_jwk(RSA_PRIVATE_KEY, "rsa-1")])
        verifier = SupabaseJWTVerifier(config, JWKSKeyProvider(TEST_JWKS_URL, ("RS256",), fetcher=fetcher))
        token = jwt.encode(make_claims(), RSA_PRIVATE_KEY, algorithm="RS256", headers={"kid": "rsa-1"})
        self.assertIsNotNone(verifier.verify(token))
        # ES256 token rejected when only RS256 is trusted.
        with self.assertRaises(TokenVerificationError):
            verifier.verify(sign_es256(make_claims()))


class TestHS256Verification(unittest.TestCase):

    def setUp(self):
        config = build_jwt_config(_settings(
            SUPABASE_JWT_ALGORITHMS="HS256", SUPABASE_JWT_SECRET=HMAC_TEST_SECRET,
            SUPABASE_JWKS_URL="",
        ))
        self.verifier = SupabaseJWTVerifier(config)

    def test_valid_hs256_token(self):
        token = jwt.encode(make_claims(), HMAC_TEST_SECRET, algorithm="HS256")
        self.assertIsNotNone(self.verifier.verify(token))

    def test_wrong_secret_rejected(self):
        token = jwt.encode(make_claims(), "a-different-synthetic-secret-0123456789abcd", algorithm="HS256")
        with self.assertRaises(TokenVerificationError):
            self.verifier.verify(token)

    def test_asymmetric_token_rejected_by_hs256_config(self):
        with self.assertRaises(TokenVerificationError):
            self.verifier.verify(sign_es256(make_claims()))


def _settings(**overrides):
    values = dict(
        SUPABASE_JWT_ALGORITHMS="ES256",
        SUPABASE_JWT_ISSUER=TEST_ISSUER,
        SUPABASE_JWT_AUDIENCE=TEST_AUDIENCE,
        SUPABASE_JWKS_URL=TEST_JWKS_URL,
        SUPABASE_JWT_SECRET="",
        SUPABASE_JWT_LEEWAY_SECONDS="30",
        SUPABASE_KEY="synthetic-anon-placeholder",
        SUPABASE_SERVICE_ROLE_KEY="synthetic-service-placeholder",
    )
    values.update(overrides)
    return SimpleNamespace(**values)


class TestTrustedConfiguration(unittest.TestCase):

    def assertConfigError(self, **overrides):
        with self.assertRaises(AuthConfigurationError):
            build_jwt_config(_settings(**overrides))

    def test_valid_asymmetric_config(self):
        config = build_jwt_config(_settings())
        self.assertEqual(config.algorithms, ("ES256",))
        self.assertEqual(config.jwks_url, TEST_JWKS_URL)

    def test_missing_algorithms(self):
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="")

    def test_none_or_unknown_algorithm(self):
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="none")
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="ES256,HS512")

    def test_mixed_symmetric_and_asymmetric(self):
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="ES256,HS256",
                               SUPABASE_JWT_SECRET=HMAC_TEST_SECRET)

    def test_missing_issuer_or_audience(self):
        self.assertConfigError(SUPABASE_JWT_ISSUER="")
        self.assertConfigError(SUPABASE_JWT_ISSUER="http://insecure.invalid/auth/v1")
        self.assertConfigError(SUPABASE_JWT_AUDIENCE="")

    def test_missing_or_insecure_jwks_url(self):
        self.assertConfigError(SUPABASE_JWKS_URL="")
        self.assertConfigError(SUPABASE_JWKS_URL="http://insecure.invalid/jwks.json")

    def test_hs256_requires_secret(self):
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="HS256", SUPABASE_JWT_SECRET="")
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="HS256", SUPABASE_JWT_SECRET="short")

    def test_api_keys_rejected_as_jwt_secret(self):
        anon_like = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.synthetic-signature-value"
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="HS256", SUPABASE_JWT_SECRET=anon_like)
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="HS256",
                               SUPABASE_JWT_SECRET="sb_secret_synthetic_value_0123456789abcdef")
        service = "synthetic-service-role-value-that-is-long-enough-0123"
        self.assertConfigError(SUPABASE_JWT_ALGORITHMS="HS256", SUPABASE_JWT_SECRET=service,
                               SUPABASE_SERVICE_ROLE_KEY=service)

    def test_leeway_bounds(self):
        self.assertConfigError(SUPABASE_JWT_LEEWAY_SECONDS="abc")
        self.assertConfigError(SUPABASE_JWT_LEEWAY_SECONDS="-1")
        self.assertConfigError(SUPABASE_JWT_LEEWAY_SECONDS="3600")

    def test_secret_not_in_repr(self):
        config = build_jwt_config(_settings(SUPABASE_JWT_ALGORITHMS="HS256",
                                            SUPABASE_JWT_SECRET=HMAC_TEST_SECRET))
        self.assertNotIn(HMAC_TEST_SECRET, repr(config))


if __name__ == "__main__":
    unittest.main()
