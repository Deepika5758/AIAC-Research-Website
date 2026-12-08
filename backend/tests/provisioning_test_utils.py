"""
Injected test doubles for Phase 7B.4 (provisioning, user management, pods).

* InMemoryAuthGateway: stands in for the Supabase Auth ADMIN API. No real
  users are created and no real emails are sent.
* InMemoryProvisioningStore / InMemoryUserAdminStore: mirror the semantics of
  the proposed PostgreSQL functions in migration 002 section 8 (Admin-only
  actor check, lease fencing, idempotency, last-admin protection, atomic
  state + audit). The real SQL is verified separately on PGlite.
"""

from __future__ import annotations

import dataclasses
import threading
import time
from datetime import datetime, timezone
from typing import Dict, List, Optional
from uuid import UUID, uuid4

from app.services.account_repository import AccountPod, AccountRecord
from app.services.admin_store import (
    AdminConflict,
    AdminForbidden,
    AdminNotFound,
    AdminValidationError,
    StoreUnavailable,
)
from app.services.auth_admin_gateway import PROVISIONING_MARKER, AuthEmailExists, AuthGatewayError, AuthUser

PROVISIONABLE = ("student", "scholar", "pod_lead", "faculty")


def _now():
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------------------
# Supabase Auth admin double
# ------------------------------------------------------------------------------

class InMemoryAuthGateway:

    def __init__(self):
        self.users: Dict[UUID, Dict] = {}
        self.fail_create: Optional[str] = None      # error code to raise from create_user
        self.fail_invite: Optional[str] = None
        self.fail_lookup: Optional[str] = None
        self.fail_delete: Optional[str] = None
        self.invites: List[tuple] = []
        self.created = 0
        self.deleted: List[UUID] = []
        self.lock = threading.Lock()
        self.create_delay = 0.0

    def add_existing(self, email, marker=None, signed_in=False) -> UUID:
        uid = uuid4()
        self.users[uid] = {"email": email.lower(), "app_metadata": {PROVISIONING_MARKER: marker} if marker else {},
                           "last_sign_in_at": _now() if signed_in else None}
        return uid

    def _to(self, uid) -> AuthUser:
        u = self.users[uid]
        return AuthUser(id=uid, email=u["email"], provisioning_marker=u["app_metadata"].get(PROVISIONING_MARKER),
                        last_sign_in_at=u["last_sign_in_at"])

    def create_user(self, email, provisioning_request_id):
        if self.create_delay:
            time.sleep(self.create_delay)
        with self.lock:
            if self.fail_create:
                raise AuthGatewayError(self.fail_create)
            if any(u["email"] == email for u in self.users.values()):
                raise AuthEmailExists()
            self.created += 1
            return self._to(self.add_existing(email, marker=str(provisioning_request_id)))

    def find_user_by_email(self, email):
        if self.fail_lookup:
            raise AuthGatewayError(self.fail_lookup)
        for uid, u in self.users.items():
            if u["email"] == email:
                return self._to(uid)
        return None

    def get_user(self, user_id):
        if self.fail_lookup:
            raise AuthGatewayError(self.fail_lookup)
        return self._to(user_id) if user_id in self.users else None

    def invite_user(self, email, redirect_to):
        if self.fail_invite == "AUTH_EMAIL_EXISTS":  # identity already confirmed (invite accepted)
            raise AuthEmailExists()
        if self.fail_invite:
            raise AuthGatewayError(self.fail_invite)
        self.invites.append((email, redirect_to))

    def delete_user(self, user_id):
        if self.fail_delete:
            raise AuthGatewayError(self.fail_delete)
        self.users.pop(user_id, None)
        self.deleted.append(user_id)


# ------------------------------------------------------------------------------
# Shared Admin actor check (mirrors public.aiac_require_active_admin)
# ------------------------------------------------------------------------------

class _Base:

    def __init__(self, account_repo, applications=None):
        self.accounts = account_repo
        self.apps = {str(a["id"]): a for a in (applications or [])}
        self.audit: List[Dict] = []
        self.lock = threading.RLock()
        self.fail_ops: set = set()

    def _by_id(self, account_id) -> Optional[AccountRecord]:
        for a in self.accounts.accounts.values():
            if a.account_id == account_id:
                return a
        return None

    def _replace(self, account: AccountRecord, **changes) -> AccountRecord:
        new = dataclasses.replace(account, **changes)
        self.accounts.accounts[account.auth_user_id] = new
        return new

    def _admin(self, actor_id):
        actor = self._by_id(actor_id)
        if actor is None or actor.account_status != "active" or actor.roles != ("admin",):
            raise AdminForbidden("FORBIDDEN")
        return actor

    def _fail(self, op):
        if op in self.fail_ops:
            raise StoreUnavailable()


# ------------------------------------------------------------------------------
# Provisioning store (mirrors admin_*_provisioning functions)
# ------------------------------------------------------------------------------

class InMemoryProvisioningStore(_Base):

    def __init__(self, account_repo, applications):
        super().__init__(account_repo, applications)
        self.requests: Dict[str, Dict] = {}   # by application id

    def _state(self, r):
        return {"request_id": r["id"], "application_id": r["application_id"], "status": r["status"],
                "normalized_email": r["normalized_email"], "requested_role": r["requested_role"],
                "auth_user_id": r["auth_user_id"], "account_id": r["account_id"],
                "invitation_status": r["invitation_status"], "attempt_count": r["attempt_count"],
                "invitation_attempt_count": r["invitation_attempt_count"],
                "invitation_sent_at": r["invitation_sent_at"],
                "last_error_code": r["last_error_code"], "lease_token": r["lease_token"]}

    def _locked(self, request_id, lease):
        for r in self.requests.values():
            if r["id"] == str(request_id):
                if r["lease_token"] is None or r["lease_token"] != str(lease) or r["lease_expires"] < time.time():
                    raise AdminConflict("PROVISIONING_LEASE_LOST")
                return r
        raise AdminNotFound("PROVISIONING_NOT_FOUND")

    def begin(self, *, actor_account_id, application_id, role):
        with self.lock:
            self._fail("begin")
            self._admin(actor_account_id)
            if role not in PROVISIONABLE:
                raise AdminValidationError("INVALID_PROVISIONING_ROLE")
            app = self.apps.get(str(application_id))
            if app is None:
                raise AdminNotFound("APPLICATION_NOT_FOUND")
            if app["status"] != "approved":
                raise AdminConflict("APPLICATION_NOT_APPROVED")
            r = self.requests.get(str(application_id))
            if r is None:
                email = app["college_email"]
                if app.get("account_id") or any(a.email == email or (app.get("usn") and a.usn_or_employee_id == app["usn"])
                                                for a in self.accounts.accounts.values()):
                    raise AdminConflict("ACCOUNT_ALREADY_EXISTS")
                if any(x["normalized_email"] == email and x["status"] not in ("completed", "failed", "cancelled")
                       for x in self.requests.values()):
                    raise AdminConflict("PROVISIONING_IN_PROGRESS")
                r = {"id": str(uuid4()), "application_id": str(application_id), "status": "requested",
                     "normalized_email": email, "requested_role": role, "auth_user_id": None,
                     "account_id": None, "invitation_status": "not_sent", "attempt_count": 0,
                     "invitation_attempt_count": 0, "invitation_sent_at": None, "max_attempts": 5,
                     "last_error_code": None, "lease_token": None, "lease_expires": 0, "created_by_us": False}
                self.requests[str(application_id)] = r
                self.audit.append({"action": "provisioning_requested", "target_id": r["id"]})
            elif r["requested_role"] != role:
                raise AdminConflict("PROVISIONING_ROLE_MISMATCH")
            if r["status"] in ("failed", "needs_reconciliation", "cancelled"):
                raise AdminConflict("PROVISIONING_REQUIRES_REVIEW")
            if r["lease_token"] and r["lease_expires"] > time.time():
                raise AdminConflict("PROVISIONING_IN_PROGRESS")
            if r["status"] != "completed" and r["attempt_count"] >= r["max_attempts"]:
                raise AdminConflict("PROVISIONING_ATTEMPTS_EXHAUSTED")
            r["lease_token"], r["lease_expires"] = str(uuid4()), time.time() + 120
            if r["status"] != "completed":
                r["attempt_count"] += 1
            return self._state(r)

    def record_identity(self, *, actor_account_id, request_id, lease_token, auth_user_id, reconciled):
        with self.lock:
            self._fail("record_identity")
            self._admin(actor_account_id)
            r = self._locked(request_id, lease_token)
            if r["status"] == "auth_identity_created" and r["auth_user_id"] == str(auth_user_id):
                return self._state(r)
            if r["status"] != "requested":
                raise AdminConflict("INVALID_PROVISIONING_STATE")
            if auth_user_id in self.accounts.accounts or any(
                    x["auth_user_id"] == str(auth_user_id) for x in self.requests.values()):
                raise AdminConflict("AUTH_IDENTITY_IN_USE")
            r.update(status="auth_identity_created", auth_user_id=str(auth_user_id), created_by_us=True,
                     last_error_code=None)
            self.audit.append({"action": "provisioning_reconciled" if reconciled
                               else "provisioning_auth_identity_created", "target_id": r["id"]})
            return self._state(r)

    def complete(self, *, actor_account_id, request_id, lease_token):
        with self.lock:
            self._fail("complete")   # before any write: whole transaction rolls back
            self._admin(actor_account_id)
            r = self._locked(request_id, lease_token)
            if r["status"] == "completed":
                return self._state(r)
            if r["status"] != "auth_identity_created":
                raise AdminConflict("INVALID_PROVISIONING_STATE")
            app = self.apps[r["application_id"]]
            if app["status"] != "approved" or app.get("account_id"):
                raise AdminConflict("APPLICATION_NOT_PROVISIONABLE")
            auth_id = UUID(r["auth_user_id"])
            if auth_id in self.accounts.accounts or any(a.email == app["college_email"]
                                                        for a in self.accounts.accounts.values()):
                raise AdminConflict("ACCOUNT_ALREADY_EXISTS")
            account = AccountRecord(account_id=uuid4(), auth_user_id=auth_id, account_status="pending",
                                    roles=(r["requested_role"],), full_name=app["full_name"],
                                    email=app["college_email"], usn_or_employee_id=app.get("usn"),
                                    account_category=app.get("application_category"))
            self.accounts.accounts[auth_id] = account
            app["account_id"] = str(account.account_id)
            r.update(status="completed", account_id=str(account.account_id), last_error_code=None)
            self.audit.append({"action": "account_created", "target_id": str(account.account_id)})
            return self._state(r)

    def record_outcome(self, *, actor_account_id, request_id, lease_token, outcome, error_code, release):
        with self.lock:
            self._fail("record_outcome")
            self._admin(actor_account_id)
            r = self._locked(request_id, lease_token)
            action = None
            if outcome in ("invitation_sent", "invitation_failed"):
                if r["status"] != "completed":
                    raise AdminConflict("INVALID_PROVISIONING_STATE")
                r["invitation_status"] = "sent" if outcome == "invitation_sent" else "failed"
                r["invitation_attempt_count"] += 1
                if outcome == "invitation_sent":
                    r["invitation_sent_at"] = _now()
                r["last_error_code"] = error_code
                action = outcome
            elif outcome == "retryable_error":
                r["last_error_code"] = error_code or "RETRYABLE_ERROR"
                action = "provisioning_failed"
            elif outcome == "needs_reconciliation":
                if r["status"] == "completed":
                    raise AdminConflict("INVALID_PROVISIONING_STATE")
                r.update(status="needs_reconciliation", last_error_code=error_code)
                action = "provisioning_failed"
            elif outcome == "compensated":
                if r["status"] != "auth_identity_created" or not r["created_by_us"]:
                    raise AdminConflict("COMPENSATION_NOT_ALLOWED")
                r.update(status="failed", last_error_code=error_code)
                action = "provisioning_compensated"
            elif outcome != "release":
                raise AdminValidationError("INVALID_OUTCOME")
            if release:
                r["lease_token"], r["lease_expires"] = None, 0
            if action:
                self.audit.append({"action": action, "target_id": r["id"], "error_code": error_code})
            return self._state(r)

    def get_status(self, application_id):
        self._fail("get_status")
        r = self.requests.get(str(application_id))
        if not r:
            return None
        data = self._state(r)
        data.pop("lease_token")
        data["id"] = data.pop("request_id")
        return data


# ------------------------------------------------------------------------------
# User management + pod store (mirrors admin_set_account_* functions)
# ------------------------------------------------------------------------------

class InMemoryUserAdminStore(_Base):

    def __init__(self, account_repo, pods):
        super().__init__(account_repo)
        self.pods = {str(p["id"]): p for p in pods}
        self.assignments: Dict[str, Dict] = {}   # account_id -> {pod_id, assigned_at}
        self.keys: Dict[str, Dict] = {}
        self.people_writes = 0                   # must stay 0: never publishes to people/person_pods

    # reads -------------------------------------------------------------------
    def _row(self, a: AccountRecord):
        asg = self.assignments.get(str(a.account_id))
        pod = self.pods.get(asg["pod_id"]) if asg else None
        return {"id": str(a.account_id), "full_name": a.full_name, "email": a.email,
                "usn_or_employee_id": a.usn_or_employee_id, "department": a.department,
                "account_category": a.account_category, "account_status": a.account_status,
                "created_at": None, "activated_at": None, "updated_at": None, "person_id": a.person_id,
                "account_roles": [{"role": r} for r in a.roles],
                "account_pod_assignments": [{"pod_id": asg["pod_id"], "assigned_at": asg["assigned_at"],
                                             "pods": {"badge": pod["badge"], "name": pod["name"]}}] if asg else []}

    def list_users(self, query):
        self._fail("read")
        rows = [self._row(a) for a in self.accounts.accounts.values()]
        if query.role:
            rows = [r for r in rows if [x["role"] for x in r["account_roles"]] == [query.role]]
        if query.status:
            rows = [r for r in rows if r["account_status"] == query.status]
        if query.pod_id:
            rows = [r for r in rows if r["account_pod_assignments"]
                    and r["account_pod_assignments"][0]["pod_id"] == str(query.pod_id)]
        if query.search:
            t = query.search.lower()
            rows = [r for r in rows if any(t in (r[c] or "").lower()
                                           for c in ("full_name", "email", "usn_or_employee_id"))]
        key = {"name_asc": ("full_name", False), "name_desc": ("full_name", True),
               "email_asc": ("email", False)}.get(query.sort, ("full_name", False))
        rows.sort(key=lambda r: (r[key[0]] or "", r["id"]), reverse=key[1])
        start = (query.page - 1) * query.page_size
        return rows[start:start + query.page_size], len(rows)

    def status_counts(self):
        self._fail("read")
        counts = {s: 0 for s in ("pending", "active", "inactive", "suspended")}
        for a in self.accounts.accounts.values():
            counts[a.account_status] += 1
        return counts

    def get_user(self, user_id):
        self._fail("read")
        a = self._by_id(user_id)
        return self._row(a) if a else None

    def list_pods(self):
        self._fail("read")
        return sorted(self.pods.values(), key=lambda p: p["number"])

    # mutations ---------------------------------------------------------------
    def _replay(self, key, action, target, actor, field, value):
        prior = self.keys.get(str(key))
        if prior is None:
            return None
        if (prior["action"] not in action or prior["target"] != str(target) or prior["actor"] != str(actor)
                or prior["result"].get(field) != value):
            raise AdminConflict("IDEMPOTENCY_KEY_REUSED")
        return {**prior["result"], "replayed": True}

    def _record(self, key, action, target, actor, result):
        self.keys[str(key)] = {"action": action, "target": str(target), "actor": str(actor), "result": result}
        self.audit.append({"action": action, "target_id": str(target), **result})

    def _other_active_admins(self, account_id):
        return [a for a in self.accounts.accounts.values() if a.roles == ("admin",)
                and a.account_status == "active" and a.account_id != account_id]

    def set_role(self, *, actor_account_id, user_id, role, reason, idempotency_key, request_id):
        with self.lock:
            self._fail("mutation")
            self._admin(actor_account_id)
            if role == "admin":
                raise AdminForbidden("ADMIN_ASSIGNMENT_NOT_PERMITTED")
            if role not in ("faculty", "pod_lead", "scholar", "student"):
                raise AdminValidationError("INVALID_ROLE")
            target = self._by_id(user_id)
            if target is None:
                raise AdminNotFound("ACCOUNT_NOT_FOUND")
            replay = self._replay(idempotency_key, ("role_changed",), user_id, actor_account_id, "role", role)
            if replay:
                return replay
            if user_id == actor_account_id:
                raise AdminConflict("SELF_MODIFICATION_NOT_ALLOWED")
            old = target.roles[0] if len(target.roles) == 1 else None
            if old == role:
                raise AdminConflict("ROLE_UNCHANGED")
            if old == "admin" and target.account_status == "active" and not self._other_active_admins(user_id):
                raise AdminConflict("LAST_ACTIVE_ADMIN")
            self._replace(target, roles=(role,))
            result = {"user_id": str(user_id), "role": role, "previous_role": old, "replayed": False}
            self._record(idempotency_key, "role_changed", user_id, actor_account_id, result)
            return result

    _TRANSITIONS = {("pending", "active"), ("pending", "inactive"), ("active", "suspended"),
                    ("active", "inactive"), ("suspended", "active"), ("suspended", "inactive"),
                    ("inactive", "active")}

    def set_status(self, *, actor_account_id, user_id, status, reason, idempotency_key, request_id):
        with self.lock:
            self._fail("mutation")
            self._admin(actor_account_id)
            if status not in ("active", "suspended", "inactive"):
                raise AdminValidationError("INVALID_ACCOUNT_STATUS")
            if status != "active" and (not reason or not 5 <= len(reason.strip()) <= 300):
                raise AdminValidationError("REASON_REQUIRED")
            target = self._by_id(user_id)
            if target is None:
                raise AdminNotFound("ACCOUNT_NOT_FOUND")
            replay = self._replay(idempotency_key, ("account_status_changed",), user_id, actor_account_id,
                                  "account_status", status)
            if replay:
                return replay
            if user_id == actor_account_id:
                raise AdminConflict("SELF_MODIFICATION_NOT_ALLOWED")
            if (target.account_status, status) not in self._TRANSITIONS:
                raise AdminConflict("INVALID_STATUS_TRANSITION")
            if (target.roles == ("admin",) and target.account_status == "active" and status != "active"
                    and not self._other_active_admins(user_id)):
                raise AdminConflict("LAST_ACTIVE_ADMIN")
            previous = target.account_status
            self._replace(target, account_status=status)
            result = {"user_id": str(user_id), "account_status": status, "previous_status": previous,
                      "replayed": False}
            self._record(idempotency_key, "account_status_changed", user_id, actor_account_id, result)
            return result

    def set_pod(self, *, actor_account_id, user_id, pod_id, idempotency_key, request_id):
        with self.lock:
            self._fail("mutation")
            self._admin(actor_account_id)
            if self._by_id(user_id) is None:
                raise AdminNotFound("ACCOUNT_NOT_FOUND")
            if pod_id is not None and str(pod_id) not in self.pods:
                raise AdminValidationError("INVALID_POD")
            replay = self._replay(idempotency_key, ("pod_assigned", "pod_unassigned"), user_id, actor_account_id,
                                  "pod_id", str(pod_id) if pod_id else None)
            if replay:
                return replay
            old = self.assignments.get(str(user_id), {}).get("pod_id")
            if pod_id is None:
                if old is None:
                    raise AdminConflict("NO_POD_ASSIGNMENT")
                del self.assignments[str(user_id)]
            else:
                if old == str(pod_id):
                    raise AdminConflict("POD_ALREADY_ASSIGNED")
                self.assignments[str(user_id)] = {"pod_id": str(pod_id), "assigned_at": _now().isoformat()}
            result = {"user_id": str(user_id), "pod_id": str(pod_id) if pod_id else None,
                      "previous_pod_id": old, "replayed": False}
            self._record(idempotency_key, "pod_assigned" if pod_id else "pod_unassigned", user_id,
                         actor_account_id, result)
            # Keep /auth/me's private pod view in sync (same table in production).
            self.accounts.account_pods[self._by_id(user_id).account_id] = (
                AccountPod(pod_id=pod_id, pod_badge=self.pods[str(pod_id)]["badge"],
                           pod_name=self.pods[str(pod_id)]["name"]) if pod_id else None)
            return result
