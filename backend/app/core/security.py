"""
Stateless Supabase access-token verification (Member 2 - Phase 7B.2).

Design rules enforced here:

* The trusted algorithm allowlist, issuer, audience and key source come only
  from backend configuration. The token header never selects the trust anchor:
  an algorithm outside the allowlist (including "none") is rejected, and token
  supplied key locations (jku, x5u, jwk, x5c) are refused outright.
* Symmetric (HS*) and asymmetric (RS*/ES*) algorithms may not be mixed in one
  allowlist, preventing algorithm-confusion attacks.
* Verification is stateless: no Supabase client session is created, read or
  mutated. Asymmetric keys are fetched only from the configured JWKS URL with
  a bounded cache and refresh cooldown.
* Missing or inconsistent configuration raises AuthConfigurationError, which
  the FastAPI dependencies translate into a fail-closed 503.
* The Supabase anon / service-role API keys are never accepted as a JWT secret.

The live Dev signing algorithm and JWKS configuration are NOT verified yet;
see docs/phase7b/auth-rbac-backend-foundation.md.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import urlparse
from uuid import UUID

import httpx
import jwt

logger = logging.getLogger("aiac.security")

ASYMMETRIC_ALGORITHMS = frozenset({"RS256", "ES256"})
SYMMETRIC_ALGORITHMS = frozenset({"HS256"})
SUPPORTED_ALGORITHMS = ASYMMETRIC_ALGORITHMS | SYMMETRIC_ALGORITHMS

# Header parameters that would let a token point at its own key material.
FORBIDDEN_HEADER_PARAMS = frozenset({"jku", "x5u", "jwk", "x5c", "crit"})

MAX_TOKEN_LENGTH = 8192
MAX_LEEWAY_SECONDS = 120
MIN_HMAC_SECRET_LENGTH = 32


class TokenVerificationError(Exception):
    """The presented token is missing, malformed, untrusted or expired (401)."""


class AuthConfigurationError(Exception):
    """Trusted verification configuration is missing or unsafe (fail closed)."""


class KeySourceUnavailableError(Exception):
    """The trusted key source could not be reached (fail closed)."""


@dataclass(frozen=True)
class AuthIdentity:
    """A verified Supabase Auth identity. Carries no authorization data."""

    auth_user_id: UUID
    email: Optional[str] = None
    session_id: Optional[str] = None


@dataclass(frozen=True)
class JWTVerifierConfig:
    algorithms: Tuple[str, ...]
    issuer: str
    audience: str
    leeway_seconds: int = 30
    jwks_url: Optional[str] = None
    hmac_secret: Optional[str] = field(default=None, repr=False)

    @property
    def is_symmetric(self) -> bool:
        return set(self.algorithms) <= SYMMETRIC_ALGORITHMS


def _looks_like_supabase_api_key(value: str) -> bool:
    """Detect API keys (legacy JWT-format keys or new sb_* keys)."""
    if value.startswith(("sb_publishable_", "sb_secret_")):
        return True
    return value.startswith("eyJ") and value.count(".") == 2


def build_jwt_config(settings: Any) -> JWTVerifierConfig:
    """Build and validate the trusted verifier configuration from settings.

    Raises AuthConfigurationError with a non-secret reason when the
    configuration is missing or unsafe.
    """
    raw_algorithms = getattr(settings, "SUPABASE_JWT_ALGORITHMS", "") or ""
    algorithms = tuple(
        dict.fromkeys(a.strip() for a in raw_algorithms.split(",") if a.strip())
    )
    if not algorithms:
        raise AuthConfigurationError("SUPABASE_JWT_ALGORITHMS is not configured.")

    unsupported = [a for a in algorithms if a not in SUPPORTED_ALGORITHMS]
    if unsupported:
        raise AuthConfigurationError("SUPABASE_JWT_ALGORITHMS contains unsupported values.")

    alg_set = set(algorithms)
    if alg_set & SYMMETRIC_ALGORITHMS and alg_set & ASYMMETRIC_ALGORITHMS:
        raise AuthConfigurationError(
            "Symmetric and asymmetric JWT algorithms must not be mixed."
        )

    issuer = (getattr(settings, "SUPABASE_JWT_ISSUER", "") or "").strip()
    if not issuer:
        raise AuthConfigurationError("SUPABASE_JWT_ISSUER is not configured.")
    if urlparse(issuer).scheme != "https":
        raise AuthConfigurationError("SUPABASE_JWT_ISSUER must be an https URL.")

    audience = (getattr(settings, "SUPABASE_JWT_AUDIENCE", "") or "").strip()
    if not audience:
        raise AuthConfigurationError("SUPABASE_JWT_AUDIENCE is not configured.")

    try:
        leeway = int(str(getattr(settings, "SUPABASE_JWT_LEEWAY_SECONDS", "30")).strip())
    except ValueError as exc:
        raise AuthConfigurationError("SUPABASE_JWT_LEEWAY_SECONDS must be an integer.") from exc
    if leeway < 0 or leeway > MAX_LEEWAY_SECONDS:
        raise AuthConfigurationError("SUPABASE_JWT_LEEWAY_SECONDS is out of range.")

    if alg_set <= SYMMETRIC_ALGORITHMS:
        secret = (getattr(settings, "SUPABASE_JWT_SECRET", "") or "").strip()
        if not secret:
            raise AuthConfigurationError("SUPABASE_JWT_SECRET is not configured.")
        forbidden = {
            (getattr(settings, "SUPABASE_KEY", "") or "").strip(),
            (getattr(settings, "SUPABASE_SERVICE_ROLE_KEY", "") or "").strip(),
        } - {""}
        if secret in forbidden or _looks_like_supabase_api_key(secret):
            raise AuthConfigurationError(
                "SUPABASE_JWT_SECRET must not be a Supabase API key."
            )
        if len(secret) < MIN_HMAC_SECRET_LENGTH:
            raise AuthConfigurationError("SUPABASE_JWT_SECRET is too short.")
        return JWTVerifierConfig(
            algorithms=algorithms,
            issuer=issuer,
            audience=audience,
            leeway_seconds=leeway,
            hmac_secret=secret,
        )

    jwks_url = (getattr(settings, "SUPABASE_JWKS_URL", "") or "").strip()
    if not jwks_url:
        raise AuthConfigurationError("SUPABASE_JWKS_URL is not configured.")
    if urlparse(jwks_url).scheme != "https":
        raise AuthConfigurationError("SUPABASE_JWKS_URL must be an https URL.")

    return JWTVerifierConfig(
        algorithms=algorithms,
        issuer=issuer,
        audience=audience,
        leeway_seconds=leeway,
        jwks_url=jwks_url,
    )


def _default_jwks_fetcher(url: str, timeout: float) -> Dict[str, Any]:
    """Fetch the JWKS document from the configured URL only (no redirects)."""
    response = httpx.get(url, timeout=timeout, follow_redirects=False)
    response.raise_for_status()
    return response.json()


class JWKSKeyProvider:
    """Thread-safe, bounded JWKS cache bound to one trusted URL.

    Unknown key IDs trigger at most one refresh per `min_refresh_interval`
    seconds, so forged `kid` values cannot be used to flood the JWKS endpoint.
    """

    def __init__(
        self,
        jwks_url: str,
        allowed_algorithms: Tuple[str, ...],
        fetcher: Optional[Callable[[str, float], Dict[str, Any]]] = None,
        cache_ttl_seconds: float = 600.0,
        min_refresh_interval_seconds: float = 30.0,
        timeout_seconds: float = 5.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._url = jwks_url
        self._allowed = frozenset(allowed_algorithms)
        self._fetcher = fetcher or _default_jwks_fetcher
        self._ttl = cache_ttl_seconds
        self._cooldown = min_refresh_interval_seconds
        self._timeout = timeout_seconds
        self._clock = clock
        self._lock = threading.Lock()
        self._keys: Dict[str, jwt.PyJWK] = {}
        self._loaded_at: Optional[float] = None
        self._last_attempt: Optional[float] = None

    def _refresh_locked(self) -> None:
        self._last_attempt = self._clock()
        try:
            document = self._fetcher(self._url, self._timeout)
        except Exception as exc:  # network, HTTP status, JSON errors
            logger.error("JWKS fetch failed: %s", type(exc).__name__)
            raise KeySourceUnavailableError("Signing keys are unavailable.") from exc

        keys: Dict[str, jwt.PyJWK] = {}
        for entry in (document or {}).get("keys", []) if isinstance(document, dict) else []:
            if not isinstance(entry, dict):
                continue
            kid = entry.get("kid")
            if not isinstance(kid, str) or not kid:
                continue
            if entry.get("use") not in (None, "sig"):
                continue
            if "d" in entry or "k" in entry:
                # Never accept private or symmetric key material from a JWKS.
                continue
            try:
                parsed = jwt.PyJWK(entry)
            except jwt.PyJWTError:
                continue
            if parsed.algorithm_name not in self._allowed:
                continue
            keys[kid] = parsed

        self._keys = keys
        self._loaded_at = self._clock()

    def get_key(self, kid: str, algorithm: str) -> Any:
        with self._lock:
            now = self._clock()
            expired = self._loaded_at is None or (now - self._loaded_at) > self._ttl
            missing = kid not in self._keys
            if expired or missing:
                may_refresh = (
                    self._last_attempt is None
                    or (now - self._last_attempt) >= self._cooldown
                    or self._loaded_at is None
                )
                if may_refresh:
                    self._refresh_locked()
                elif self._loaded_at is None:
                    raise KeySourceUnavailableError("Signing keys are unavailable.")
            key = self._keys.get(kid)

        if key is None:
            raise TokenVerificationError("Unknown signing key.")
        if key.algorithm_name != algorithm:
            raise TokenVerificationError("Signing key does not match token algorithm.")
        return key.key


class SupabaseJWTVerifier:
    """Verifies Supabase access tokens against trusted configuration."""

    def __init__(
        self,
        config: JWTVerifierConfig,
        key_provider: Optional[JWKSKeyProvider] = None,
    ) -> None:
        self._config = config
        if config.is_symmetric:
            if not config.hmac_secret:
                raise AuthConfigurationError("HMAC secret missing.")
            self._key_provider = None
        else:
            if key_provider is None:
                if not config.jwks_url:
                    raise AuthConfigurationError("JWKS URL missing.")
                key_provider = JWKSKeyProvider(config.jwks_url, config.algorithms)
            self._key_provider = key_provider

    def verify(self, token: str) -> AuthIdentity:
        if not isinstance(token, str) or not token or len(token) > MAX_TOKEN_LENGTH:
            raise TokenVerificationError("Malformed token.")
        if token.count(".") != 2:
            raise TokenVerificationError("Malformed token.")

        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise TokenVerificationError("Malformed token header.") from exc

        algorithm = header.get("alg")
        if not isinstance(algorithm, str) or algorithm not in self._config.algorithms:
            raise TokenVerificationError("Untrusted signing algorithm.")
        if FORBIDDEN_HEADER_PARAMS & set(header):
            raise TokenVerificationError("Token-supplied key material is not accepted.")

        if self._config.is_symmetric:
            key: Any = self._config.hmac_secret
        else:
            kid = header.get("kid")
            if not isinstance(kid, str) or not kid or len(kid) > 256:
                raise TokenVerificationError("Missing key identifier.")
            key = self._key_provider.get_key(kid, algorithm)  # type: ignore[union-attr]

        try:
            claims = jwt.decode(
                token,
                key,
                algorithms=[algorithm],
                audience=self._config.audience,
                issuer=self._config.issuer,
                leeway=self._config.leeway_seconds,
                options={
                    "require": ["exp", "iat", "sub", "iss", "aud"],
                    "verify_signature": True,
                    "verify_exp": True,
                    "verify_nbf": True,
                    "verify_iat": True,
                    "verify_aud": True,
                    "verify_iss": True,
                },
            )
        except jwt.InvalidTokenError as exc:
            raise TokenVerificationError("Token validation failed.") from exc
        except jwt.PyJWTError as exc:
            # e.g. InvalidKeyError: key material unusable for this algorithm.
            logger.error("JWT key error during verification: %s", type(exc).__name__)
            raise TokenVerificationError("Token validation failed.") from exc

        subject = claims.get("sub")
        try:
            auth_user_id = UUID(subject) if isinstance(subject, str) else None
        except ValueError:
            auth_user_id = None
        if auth_user_id is None or str(auth_user_id) != subject.lower():
            raise TokenVerificationError("Invalid subject.")

        # Only signed-in user tokens are accepted: reject anon / service tokens
        # and anonymous sessions even if they were to carry a subject.
        if claims.get("role") not in (None, "authenticated"):
            raise TokenVerificationError("Unsupported token role.")
        if claims.get("is_anonymous") is True:
            raise TokenVerificationError("Anonymous sessions are not accepted.")

        email = claims.get("email")
        session_id = claims.get("session_id")
        return AuthIdentity(
            auth_user_id=auth_user_id,
            email=email.strip().lower() if isinstance(email, str) and email.strip() else None,
            session_id=session_id if isinstance(session_id, str) else None,
        )
