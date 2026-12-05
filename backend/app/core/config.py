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

    # Supabase Storage Configuration (Profile Images)
    PROFILE_IMAGE_BUCKET: str = (
        os.getenv("PROFILE_IMAGE_BUCKET", "profile-images").strip() or "profile-images"
    )
    MAX_AVATAR_SIZE_BYTES: int = int(
        os.getenv("MAX_AVATAR_SIZE_BYTES", str(5 * 1024 * 1024))
    )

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


# Instantiate settings
settings = Settings()
