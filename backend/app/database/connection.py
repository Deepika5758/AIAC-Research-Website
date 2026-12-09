"""
Database Connection Foundation for AIAC Backend.
Manages initialization of the Supabase PostgreSQL client.

THREAD SAFETY: FastAPI runs sync dependencies and endpoints in a worker
threadpool, so concurrent requests (e.g. the Admin Dashboard loading
applications, users and pods in parallel) query Supabase from several threads
at once. The synchronous supabase/postgrest client multiplexes requests over a
single HTTP/2 connection that is NOT safe to share across threads; doing so
produced intermittent ``httpx.ReadError`` failures surfaced as 503s. Clients
are therefore cached per thread (the threadpool is bounded, so the number of
clients is bounded too).
"""

import logging
import threading
from supabase import create_client, Client
from app.core.config import settings

logger = logging.getLogger("aiac.database")

# Per-thread client caches (never shared between threads)
_local = threading.local()


def get_supabase_client() -> Client:
    """
    Returns an initialized Supabase client for the calling thread.

    Raises:
        RuntimeError: If Supabase credentials are missing or set to placeholder values.
    """
    client = getattr(_local, "anon_client", None)
    if client is not None:
        return client

    if not settings.is_supabase_configured:
        error_msg = (
            "Supabase client cannot be initialized: SUPABASE_URL or SUPABASE_KEY is missing "
            "or set to template placeholders. Please configure your valid Supabase project "
            "credentials in backend/.env"
        )
        logger.error(error_msg)
        raise RuntimeError(error_msg)

    try:
        client = create_client(settings.SUPABASE_URL, settings.SUPABASE_KEY)
    except Exception as exc:
        # Avoid leaking raw credentials in error messages or logs
        logger.error("Failed to initialize Supabase client: %s", type(exc).__name__)
        raise RuntimeError("Database connection initialization failed. Verify your Supabase URL and network connectivity.") from exc
    _local.anon_client = client
    logger.info("Supabase client initialized for thread %s.", threading.current_thread().name)
    return client


def is_database_configured() -> bool:
    """Helper to check if database credentials have been configured without attempting a connection."""
    return settings.is_supabase_configured


def get_supabase_admin_client() -> Client:
    """
    Returns a backend-only Supabase client using the service-role key, cached
    per thread. Never expose this client or its key to the frontend.
    """
    client = getattr(_local, "admin_client", None)
    if client is not None:
        return client

    if not settings.SUPABASE_URL or not settings.SUPABASE_SERVICE_ROLE_KEY:
        raise RuntimeError(
            "Supabase service-role credentials are not configured."
        )

    try:
        client = create_client(
            settings.SUPABASE_URL,
            settings.SUPABASE_SERVICE_ROLE_KEY
        )
    except Exception as exc:
        logger.error("Failed to initialize Supabase admin client.")
        raise RuntimeError(
            "Admin database client initialization failed."
        ) from exc
    _local.admin_client = client
    logger.info("Supabase admin client initialized for thread %s.", threading.current_thread().name)
    return client
