"""
AIAC Research Lab Website - Main FastAPI Application.
Entry point for the backend service.
"""

import logging
from datetime import datetime, timezone
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.routers.applications import router as applications_router
from app.routers.auth import router as auth_router
from app.routers.admin_applications import router as admin_applications_router
from app.routers.admin_provisioning import config_router as admin_provisioning_config_router
from app.routers.admin_provisioning import router as admin_provisioning_router
from app.routers.admin_users import pods_router as admin_pods_router
from app.routers.admin_users import router as admin_users_router

# Report configuration problems at startup (variable names only, never values)
# so a missing or misplaced .env is visible immediately instead of surfacing
# later as 503 AUTH_UNAVAILABLE.
for _problem in settings.config_problems():
    logging.getLogger("uvicorn.error").warning("CONFIG: %s", _problem)

# Initialize the FastAPI application
app = FastAPI(
    title=settings.PROJECT_NAME,
    description=settings.PROJECT_DESCRIPTION,
    version=settings.API_VERSION,
    docs_url="/docs",
    redoc_url="/redoc",
)

# Configure CORS (Cross-Origin Resource Sharing)
# Allowed origins are loaded from environment variables (ALLOWED_ORIGINS)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["*"],
)


@app.get("/", tags=["Root"])
def root():
    """
    Root endpoint providing API information and documentation links.
    """
    return {
        "project": settings.PROJECT_NAME,
        "version": settings.API_VERSION,
        "environment": settings.ENVIRONMENT,
        "docs_url": "/docs",
        "health_url": "/health",
        "message": "Welcome to the AIAC Research Lab Backend API.",
    }


@app.get("/health", tags=["Health"])
def health_check():
    """
    Health check endpoint to confirm that the backend server is running.
    Returns status confirmation and current server timestamp.
    """
    return {
        "status": "healthy",
        "message": "AIAC Backend is running smoothly",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "database_configured": settings.is_supabase_configured,
    }


# ==============================================================================
app.include_router(applications_router)
app.include_router(auth_router)
app.include_router(admin_applications_router)
app.include_router(admin_provisioning_router)
app.include_router(admin_provisioning_config_router)
app.include_router(admin_users_router)
app.include_router(admin_pods_router)
# ==============================================================================
# When new modules are added, import and register their routers here:
#
# from app.routers import auth, faculty, projects, publications, contact
#
# app.include_router(auth.router, prefix="/api/v1/auth", tags=["Auth"])
# app.include_router(faculty.router, prefix="/api/v1/faculty", tags=["Faculty"])
# app.include_router(projects.router, prefix="/api/v1/projects", tags=["Projects"])
# app.include_router(publications.router, prefix="/api/v1/publications", tags=["Publications"])
# app.include_router(contact.router, prefix="/api/v1/contact", tags=["Contact"])
# ==============================================================================
