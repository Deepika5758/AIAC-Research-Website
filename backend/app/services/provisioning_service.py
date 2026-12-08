"""
Admin account provisioning orchestration (Phase 7B.4).

Flow for an APPROVED application (every DB step is one atomic RPC, fenced by
a lease so concurrent attempts cannot interleave):

  1. begin       -> creates/resumes the tracking row, takes a lease.
  2. identity    -> Supabase Auth admin create_user (unconfirmed email, no
                    password, server-only app_metadata marker = request id).
                    If the email already exists, the existing identity is
                    adopted ONLY if its marker equals this request id (i.e. we
                    created it in an earlier attempt whose DB write was lost).
                    Any other identity -> needs_reconciliation (409); never
                    attached on email match alone.
  3. complete    -> user_accounts (pending) + account_roles + application link
                    + audit in ONE transaction.
  4. invitation  -> invite_user_by_email with the configured trusted redirect;
                    the outcome is recorded separately (sent/failed) and can be
                    retried with resend_invitation without touching the account.

Failure semantics (never fake success):
  * Auth or DB unavailable mid-way -> 503 PROVISIONING_INCOMPLETE; the
    persisted state lets a retry resume safely (idempotent steps).
  * Duplicate institutional account at step 3 -> compensate: delete the Auth
    identity ONLY if it carries our marker and never signed in; otherwise
    needs_reconciliation.
  * The application stays `approved` in every case; a new account is
    `pending`, so it has no protected access until an Admin activates it.
"""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, Optional
from urllib.parse import urlsplit
from uuid import UUID

from app.core.dependencies import CurrentUser
from app.schemas.admin_provisioning import ProvisionResponse, ProvisioningStatusResponse
from app.services.admin_store import AdminConflict, AdminStoreError, AdminValidationError, StoreUnavailable
from app.services.auth_admin_gateway import AuthAdminGateway, AuthEmailExists, AuthGatewayError
from app.services.provisioning_repository import ProvisioningRepository

logger = logging.getLogger("aiac.provisioning")

_EMAIL_RE = re.compile(r"^[a-z0-9._%+\-]{1,64}@[a-z0-9.\-]{1,190}\.[a-z]{2,24}$")
_LOCAL_HOSTS = {"localhost", "127.0.0.1"}


class ProvisioningNotConfigured(AdminStoreError):
    status_code = 503

    def __init__(self) -> None:
        super().__init__("PROVISIONING_NOT_CONFIGURED")


class ProvisioningIncomplete(AdminStoreError):
    """Partial progress is persisted; the operation must be retried."""
    status_code = 503

    def __init__(self, code: str = "PROVISIONING_INCOMPLETE") -> None:
        super().__init__(code)


def validated_redirect_url(raw: str, environment: str) -> Optional[str]:
    """Return the trusted invite redirect URL, or None if missing/unsafe."""
    if not raw:
        return None
    try:
        parts = urlsplit(raw)
    except ValueError:
        return None
    if parts.username or parts.password or parts.fragment or not parts.hostname:
        return None
    if parts.scheme == "https":
        return raw
    if parts.scheme == "http" and parts.hostname in _LOCAL_HOSTS and environment.lower() != "production":
        return raw
    return None


def _status_response(application_id: UUID, row: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    if not row:
        return {"application_id": application_id, "provisioning_status": "not_requested"}
    return {
        "application_id": application_id,
        "request_id": row.get("request_id") or row.get("id"),
        "provisioning_status": row["status"],
        "requested_role": row.get("requested_role"),
        "account_id": row.get("account_id"),
        "invitation_status": row.get("invitation_status"),
        "invitation_attempt_count": row.get("invitation_attempt_count") or 0,
        "invitation_sent_at": row.get("invitation_sent_at"),
        "attempt_count": row.get("attempt_count") or 0,
        "last_error_code": row.get("last_error_code"),
    }


def get_status(repo: ProvisioningRepository, application_id: UUID) -> ProvisioningStatusResponse:
    return ProvisioningStatusResponse(**_status_response(application_id, repo.get_status(application_id)))


class _Run:
    def __init__(self, repo: ProvisioningRepository, gateway: AuthAdminGateway, actor: UUID, state: Dict[str, Any]):
        self.repo, self.gateway, self.actor = repo, gateway, actor
        self.state = state
        self.request_id = UUID(str(state["request_id"]))
        self.lease = UUID(str(state["lease_token"]))
        self.released = False

    def outcome(self, outcome: str, error_code: Optional[str] = None, release: bool = True) -> None:
        self.state = self.repo.record_outcome(
            actor_account_id=self.actor, request_id=self.request_id, lease_token=self.lease,
            outcome=outcome, error_code=error_code, release=release)
        if release:
            self.released = True

    def safe_outcome(self, outcome: str, error_code: Optional[str] = None) -> None:
        """Best effort: if this fails too, the lease simply expires."""
        try:
            self.outcome(outcome, error_code)
        except AdminStoreError as exc:
            logger.error("Could not record provisioning outcome %s: %s", outcome, exc.code)


def provision(repo: ProvisioningRepository, gateway: AuthAdminGateway, user: CurrentUser,
              application_id: UUID, role: str, resend_invitation: bool,
              redirect_url: Optional[str]) -> ProvisionResponse:
    if user.role != "admin":  # defence in depth (router + SQL also enforce)
        from app.services.admin_store import AdminForbidden
        raise AdminForbidden("FORBIDDEN")
    if not redirect_url:
        # Fail closed BEFORE any Auth or DB change.
        raise ProvisioningNotConfigured()

    actor = user.account.account_id
    already_accepted = False
    run = _Run(repo, gateway, actor, repo.begin(actor_account_id=actor, application_id=application_id, role=role))
    previously_completed = run.state["status"] == "completed"
    try:
        email = str(run.state.get("normalized_email") or "").strip().lower()
        if not _EMAIL_RE.fullmatch(email):
            run.safe_outcome("needs_reconciliation", "INVALID_APPLICATION_EMAIL")
            raise AdminValidationError("INVALID_APPLICATION_EMAIL")

        if run.state["status"] == "requested":
            _ensure_identity(run, email)
        if run.state["status"] == "auth_identity_created":
            _complete_account(run)
        if run.state["status"] != "completed":
            raise ProvisioningIncomplete()

        invitation = run.state.get("invitation_status")
        if invitation != "sent" or resend_invitation:
            try:
                gateway.invite_user(email, redirect_url)
            except AuthEmailExists:
                # Supabase refuses to invite a CONFIRMED identity: the applicant
                # already accepted an earlier invitation. Nothing to resend and
                # not a delivery failure (Phase 7B.7C).
                already_accepted = True
                run.outcome("release")
            except AuthGatewayError as exc:
                run.outcome("invitation_failed", exc.code)
            else:
                run.outcome("invitation_sent")
        else:
            run.outcome("release")
    except StoreUnavailable as exc:
        # A DB step failed after earlier steps may have succeeded: report the
        # truth (incomplete) and keep the persisted state for a safe retry.
        if not run.released:
            run.safe_outcome("retryable_error", "DB_UNAVAILABLE")
        raise ProvisioningIncomplete() from exc
    finally:
        if not run.released:
            run.safe_outcome("release")

    data = _status_response(application_id, run.state)
    if already_accepted:
        message = "Invitation already accepted: the applicant has set a password. No new invitation was sent."
    elif data["invitation_status"] == "sent":
        message = ("Invitation re-sent." if previously_completed else
                   "Account created (pending activation) and invitation sent.")
    else:
        message = ("Account created (pending activation); invitation delivery FAILED - retry with "
                   "resend_invitation." if not previously_completed else
                   "Invitation delivery FAILED - retry later.")
    return ProvisionResponse(message=message, **data)


def _ensure_identity(run: _Run, email: str) -> None:
    reconciled = False
    try:
        auth_user = run.gateway.create_user(email, run.request_id)
    except AuthEmailExists:
        try:
            auth_user = run.gateway.find_user_by_email(email)
        except AuthGatewayError as exc:
            run.safe_outcome("retryable_error", exc.code)
            raise ProvisioningIncomplete() from exc
        # Adopt ONLY an identity we created for THIS request (lost DB write).
        if (auth_user is None or auth_user.provisioning_marker != str(run.request_id)
                or auth_user.email != email):
            run.safe_outcome("needs_reconciliation", "AUTH_IDENTITY_CONFLICT")
            raise AdminConflict("AUTH_IDENTITY_CONFLICT")
        reconciled = True
    except AuthGatewayError as exc:
        run.safe_outcome("retryable_error", exc.code)
        raise ProvisioningIncomplete() from exc

    try:
        run.state = run.repo.record_identity(actor_account_id=run.actor, request_id=run.request_id,
                                             lease_token=run.lease, auth_user_id=auth_user.id,
                                             reconciled=reconciled)
    except AdminConflict as exc:
        if exc.code == "AUTH_IDENTITY_IN_USE":
            run.safe_outcome("needs_reconciliation", "AUTH_IDENTITY_IN_USE")
        raise
    # StoreUnavailable propagates: the identity exists with our marker, so the
    # next attempt reconciles it instead of creating a second one.


def _complete_account(run: _Run) -> None:
    try:
        run.state = run.repo.complete(actor_account_id=run.actor, request_id=run.request_id,
                                      lease_token=run.lease)
    except AdminConflict as exc:
        if exc.code == "ACCOUNT_ALREADY_EXISTS":
            _compensate(run)
        elif exc.code in ("AUTH_IDENTITY_MISSING", "APPLICATION_NOT_PROVISIONABLE"):
            run.safe_outcome("needs_reconciliation", exc.code)
        raise


def _compensate(run: _Run) -> None:
    """Delete the Auth identity only if provably ours and never used."""
    auth_user_id = UUID(str(run.state["auth_user_id"]))
    try:
        auth_user = run.gateway.get_user(auth_user_id)
        safe = (auth_user is not None and auth_user.provisioning_marker == str(run.request_id)
                and auth_user.last_sign_in_at is None
                and auth_user.email == str(run.state.get("normalized_email") or "").lower())
        if not safe:
            run.safe_outcome("needs_reconciliation", "DUPLICATE_ACCOUNT")
            return
        run.gateway.delete_user(auth_user_id)
    except AuthGatewayError as exc:
        run.safe_outcome("needs_reconciliation", exc.code)
        return
    run.safe_outcome("compensated", "DUPLICATE_ACCOUNT")
