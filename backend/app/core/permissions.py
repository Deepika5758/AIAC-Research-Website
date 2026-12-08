"""
Initial-release permission policy (Member 2 - Phase 7B.4).

FINAL INITIAL-RELEASE DECISION
  * All five canonical roles exist (admin, faculty, pod_lead, scholar, student)
    and every ACTIVE account may sign in and read its own account info and
    assigned pod (GET /api/v1/auth/me).
  * Application administration, account provisioning, role assignment, pod
    assignment and account-status management are ADMIN-ONLY.
  * Faculty and Pod Lead remain distinct roles but receive NO application
    administration privileges in this release.

This is a server-side CODE constant on purpose: it is not read from the
environment, so an empty/missing/mis-set environment variable can never widen
access, and frontend controls are irrelevant to enforcement. The scoped
faculty/pod_lead review logic from Phase 7B.3 is preserved but dormant; a
future release must change this constant (and the matching checks inside the
PostgreSQL functions of migration 002) through an approved code change.

Enforcement layers (all three apply the same decision):
  1. FastAPI dependencies on every admin route (require_application_admin).
  2. Services: resolve_pod_scope() gives non-admins NO scope and the mutation
     services re-check the role.
  3. PostgreSQL functions re-check, under lock, that the actor is an ACTIVE
     account whose role is 'admin'.
"""

from typing import FrozenSet

from app.core.dependencies import require_roles

INITIAL_RELEASE_ADMIN_ONLY: bool = True

# Roles that may use application administration when the scoped model is
# eventually enabled. Not used while INITIAL_RELEASE_ADMIN_ONLY is True.
_SCOPED_REVIEWER_ROLES: FrozenSet[str] = frozenset({"admin", "faculty", "pod_lead"})
_SCOPED_STATUS_ROLES: FrozenSet[str] = frozenset({"admin", "faculty"})


def application_admin_roles(scoped_roles: FrozenSet[str]) -> FrozenSet[str]:
    """Roles allowed for an application-admin operation in this release."""
    return frozenset({"admin"}) if INITIAL_RELEASE_ADMIN_ONLY else scoped_roles


def is_application_admin_role(role: str, scoped_roles: FrozenSet[str] = _SCOPED_REVIEWER_ROLES) -> bool:
    return role in application_admin_roles(scoped_roles)


# FastAPI dependencies used by every admin router.
require_application_reviewer = require_roles(*sorted(application_admin_roles(_SCOPED_REVIEWER_ROLES)))
require_application_status_changer = require_roles(*sorted(application_admin_roles(_SCOPED_STATUS_ROLES)))
# Provisioning, user management and pod assignment are Admin-only in every release.
require_platform_admin = require_roles("admin")
