"""Shared error translation for Phase 7B.4 admin routers (fixed codes only)."""

from fastapi import HTTPException, Response

from app.services.account_repository import AccountLookupError
from app.services.admin_store import AdminStoreError

MESSAGES = {
    "FORBIDDEN": "You are not authorized to perform this action.",
    "ADMIN_ASSIGNMENT_NOT_PERMITTED": "The admin role cannot be assigned through this API.",
    "APPLICATION_NOT_FOUND": "Application not found.",
    "ACCOUNT_NOT_FOUND": "User account not found.",
    "PROVISIONING_NOT_FOUND": "Provisioning request not found.",
    "APPLICATION_NOT_APPROVED": "Only approved applications can be provisioned.",
    "ACCOUNT_ALREADY_EXISTS": "An institutional account already exists for this applicant.",
    "PROVISIONING_IN_PROGRESS": "Provisioning is already in progress; try again shortly.",
    "PROVISIONING_ROLE_MISMATCH": "Provisioning was already requested with a different role.",
    "PROVISIONING_REQUIRES_REVIEW": "Provisioning needs manual reconciliation by an administrator.",
    "PROVISIONING_ATTEMPTS_EXHAUSTED": "Provisioning attempts are exhausted; manual review required.",
    "PROVISIONING_LEASE_LOST": "Another provisioning attempt took over; reload and retry.",
    "INVALID_PROVISIONING_STATE": "Provisioning is not in a state that allows this step.",
    "AUTH_IDENTITY_IN_USE": "The sign-in identity is already linked to another account.",
    "AUTH_IDENTITY_CONFLICT": "A sign-in identity with this email already exists and is not linked to this "
                              "request; manual reconciliation is required.",
    "AUTH_IDENTITY_MISSING": "The sign-in identity no longer exists; manual reconciliation is required.",
    "APPLICATION_NOT_PROVISIONABLE": "The application can no longer be provisioned.",
    "PROVISIONING_NOT_CONFIGURED": "Account provisioning is not configured on this server.",
    "PROVISIONING_INCOMPLETE": "Provisioning did not finish; nothing was reported as created. Retry safely.",
    "INVALID_APPLICATION_EMAIL": "The application email is not valid for provisioning.",
    "ROLE_UNCHANGED": "The account already has this role.",
    "SELF_MODIFICATION_NOT_ALLOWED": "Administrators cannot change their own role or status.",
    "LAST_ACTIVE_ADMIN": "The last active administrator cannot be demoted, suspended or deactivated.",
    "INVALID_STATUS_TRANSITION": "This account status change is not allowed.",
    "IDEMPOTENCY_KEY_REUSED": "The Idempotency-Key was already used for a different request.",
    "POD_ALREADY_ASSIGNED": "The member is already assigned to this pod.",
    "NO_POD_ASSIGNMENT": "The member has no pod assignment.",
    "INVALID_POD": "Unknown pod.",
    "REASON_REQUIRED": "A reason (5-300 characters) is required.",
}


def translate(exc: Exception) -> HTTPException:
    if isinstance(exc, AdminStoreError) and exc.status_code != 503:
        return HTTPException(exc.status_code, {"code": exc.code,
                                               "message": MESSAGES.get(exc.code, "The request was rejected.")})
    code = exc.code if isinstance(exc, AdminStoreError) and exc.code in MESSAGES else "SERVICE_UNAVAILABLE"
    return HTTPException(503, {"code": code,
                               "message": MESSAGES.get(code, "The service is temporarily unavailable.")})


HANDLED = (AdminStoreError, AccountLookupError)


def no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"
