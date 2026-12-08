
"""
Centralized Configuration Module for AIAC Backend.
Loads and validates environment variables from .env using python-dotenv.
"""

import os
from pathlib import Path
from typing import List
from dotenv import load_dotenv

# Base paths
BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
ENV_PATH = BACKEND_DIR / ".env"

# Load environment variables
if ENV_PATH.is_file():
    load_dotenv(dotenv_path=ENV_PATH)
else:
    load_dotenv()


class Settings:
    """Application settings and environment variable management."""

    # Project Information
    PROJECT_NAME: str = "AIAC Research Lab API"
    PROJECT_DESCRIPTION: str = (
        "Backend API foundation for the Advanced Intelligence and Applied Computing "
        "(AIAC) Research Lab website at BMSIT, Department of CSE."
    )
    API_VERSION: str = "0.1.0"

    # Environment
    ENVIRONMENT: str = os.getenv("ENVIRONMENT", "development")
    HOST: str = os.getenv("HOST", "127.0.0.1")
    PORT: int = int(os.getenv("PORT", "8000"))

    # CORS Configuration
    _raw_origins: str = os.getenv(
        "ALLOWED_ORIGINS",
        "http://127.0.0.1:5500,http://localhost:5500,http://localhost:3000,http://127.0.0.1:8000",
    )
    ALLOWED_ORIGINS: List[str] = [
        origin.strip() for origin in _raw_origins.split(",") if origin.strip()
    ]

    # Supabase Configuration
    SUPABASE_URL: str = os.getenv("SUPABASE_URL", "").strip()
    SUPABASE_KEY: str = os.getenv("SUPABASE_KEY", "").strip()

    # Private service-role key. Backend only.
    SUPABASE_SERVICE_ROLE_KEY: str = os.getenv(
        "SUPABASE_SERVICE_ROLE_KEY", ""
    ).strip()

    # --------------------------------------------------------------------------
    # Supabase Auth JWT verification (Member 2 - Phase 7B.2)
    #
    # There are deliberately NO defaults that assume a signing algorithm, issuer
    # or key location. If the trusted configuration is missing or inconsistent,
    # every protected endpoint fails closed (HTTP 503). See
    # docs/phase7b/auth-rbac-backend-foundation.md for the live verification
    # steps required before these values are filled in.
    # --------------------------------------------------------------------------

    # Comma-separated allowlist, e.g. "ES256" or "RS256" (asymmetric, JWKS) or
    # "HS256" (legacy shared secret). Symmetric and asymmetric must not be mixed.
    SUPABASE_JWT_ALGORITHMS: str = os.getenv("SUPABASE_JWT_ALGORITHMS", "").strip()

    # Exact expected "iss" claim, e.g. https://<project-ref>.supabase.co/auth/v1
    SUPABASE_JWT_ISSUER: str = os.getenv("SUPABASE_JWT_ISSUER", "").strip()

    # Expected "aud" claim for signed-in users.
    SUPABASE_JWT_AUDIENCE: str = os.getenv(
        "SUPABASE_JWT_AUDIENCE", "authenticated"
    ).strip()

    # Trusted JWKS endpoint (asymmetric algorithms only). Must be https.
    # Key URLs supplied inside tokens (jku / x5u) are never used.
    SUPABASE_JWKS_URL: str = os.getenv("SUPABASE_JWKS_URL", "").strip()

    # Legacy JWT secret (HS256 only). Backend only. This is NOT the anon key
    # and NOT the service-role key; those are rejected if supplied here.
    SUPABASE_JWT_SECRET: str = os.getenv("SUPABASE_JWT_SECRET", "").strip()

    # Allowed clock skew for exp / nbf / iat checks (capped in security.py).
    SUPABASE_JWT_LEEWAY_SECONDS: str = os.getenv(
        "SUPABASE_JWT_LEEWAY_SECONDS", "30"
    ).strip()

    # --------------------------------------------------------------------------
    # Pod scope mapping (Phase 7B.3). Maps scoped application roles to the
    # person_pods.assignment_role values that grant pod scope, e.g.
    #   POD_SCOPE_ASSIGNMENT_ROLES=faculty:oversight,pod_lead:pod_anchor
    # The mapping is PENDING CONFIRMATION by Member 1, so the default is EMPTY:
    # faculty / pod_lead then have NO pod scope and scoped operations fail
    # closed (never widened to global access).
    # --------------------------------------------------------------------------
    POD_SCOPE_ASSIGNMENT_ROLES: str = os.getenv("POD_SCOPE_ASSIGNMENT_ROLES", "").strip()

    # --------------------------------------------------------------------------
    # Account provisioning invitations (Phase 7B.4). The ONLY redirect target
    # ever sent to Supabase Auth; clients can never supply one. Must be an
    # https URL (http allowed only for localhost outside production) that is
    # also listed in Supabase Auth > URL Configuration > Redirect URLs.
    # Empty => provisioning fails closed (503) before any Auth or DB change.
    # --------------------------------------------------------------------------
    SUPABASE_INVITE_REDIRECT_URL: str = os.getenv("SUPABASE_INVITE_REDIRECT_URL", "").strip()

    @property
    def is_supabase_configured(self) -> bool:
        """Check whether valid Supabase credentials have been configured."""
        placeholder_indicators = ["your-project-id", "your_supabase", "example"]

        if not self.SUPABASE_URL or not self.SUPABASE_KEY:
            return False

        if any(p in self.SUPABASE_URL.lower() for p in placeholder_indicators):
            return False

        if any(p in self.SUPABASE_KEY.lower() for p in placeholder_indicators):
            return False

        return True

    def config_problems(self) -> List[str]:
        """Return human-readable configuration problems. NEVER includes values,
        only variable names, so the result is safe to log."""
        problems: List[str] = []
        if not ENV_PATH.is_file():
            problems.append(f"{ENV_PATH} not found (copy .env.example to .env and fill it in)")
        if not self.is_supabase_configured:
            problems.append("SUPABASE_URL / SUPABASE_KEY empty or placeholder")
        for name in ("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_JWT_ALGORITHMS", "SUPABASE_JWT_ISSUER"):
            if not getattr(self, name):
                problems.append(f"{name} is empty")
        if self.SUPABASE_JWT_ALGORITHMS and not self.SUPABASE_JWT_ALGORITHMS.upper().startswith("HS") \
                and not self.SUPABASE_JWKS_URL:
            problems.append("SUPABASE_JWKS_URL is empty (required for asymmetric algorithms)")
        example = BACKEND_DIR / ".env.example"
        if example.is_file():
            text = example.read_text(encoding="utf-8", errors="ignore")
            if any(marker in text for marker in ("eyJ", "sb_secret_", "sb_publishable_")):
                problems.append(
                    ".env.example appears to contain REAL keys: move them to .env "
                    "(git-ignored) and restore the template with "
                    "'git checkout -- backend/.env.example'"
                )
        return problems


# Instantiate settings
settings = Settings()
