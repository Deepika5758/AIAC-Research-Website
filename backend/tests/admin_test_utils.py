"""
Test-only in-memory application store for Admin Application API tests.

It mirrors the semantics of the proposed PostgreSQL functions
admin_record_application_review / admin_set_application_status (which are
verified separately against a disposable PostgreSQL in
docs/phase7b/proposed-migrations/verify_002_pglite.mjs). Never imported by
production code.
"""

import copy
import threading
import time
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from app.core.application_status import ALLOWED_TRANSITIONS, APPLICATION_STATUSES, TERMINAL_STATUSES
from app.services.application_admin_repository import (
    SORT_COLUMNS,
    ApplicationStoreError,
    map_function_error,
)

POD1 = UUID("11111111-0000-4000-8000-000000000001")
POD2 = UUID("22222222-0000-4000-8000-000000000002")
BASE_TIME = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)


def make_application(ref, name, pod=POD1, status="submitted", minutes=0, category="student_applicant",
                     usn=None, email=None, intake_cycle="Cycle 2026.1", **overrides):
    row = {
        "id": str(uuid4()),
        "application_ref": ref,
        "intake_cycle": intake_cycle,
        "full_name": name,
        "college_email": email or f"{ref.lower()}@example.invalid",
        "usn": usn or ref.replace("AIAC-", "USN"),
        "phone": "9876543210",
        "college": "Synthetic College",
        "program": "CSE",
        "study_year": "3rd year",
        "github_url": "https://github.com/synthetic",
        "research_interest": "AI",
        "experience": "Synthetic experience",
        "motivation": "Synthetic motivation text for testing purposes.",
        "weekly_hours": "8–10 hours",
        "evaluation_acknowledged": True,
        "application_category": category,
        "status": status,
        "target_pod_id": str(pod) if pod else None,
        "account_id": None,
        "review_recommendation": None,
        "review_notes": None,
        "reviewed_by_account_id": None,
        "reviewed_at": None,
        "decided_by_account_id": None,
        "decided_at": None,
        "decision_notes": None,
        "rejection_reason": None,
        "status_updated_at": None,
        "submitted_at": (BASE_TIME + timedelta(minutes=minutes)).isoformat(),
        "updated_at": (BASE_TIME + timedelta(minutes=minutes)).isoformat(),
    }
    row.update(overrides)
    return row


class _FunctionError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code, self.message = code, message


class InMemoryApplicationRepository:

    def __init__(self, applications, account_repo, mutation_delay=0.0):
        self.apps = {row["id"]: row for row in applications}
        self.account_repo = account_repo
        self.reviews = []
        self.audit = []
        self.idempotency = {}
        self.provisioning = {}
        self.lock = threading.Lock()
        self.mutation_delay = mutation_delay
        self.fail_reads = False
        self.fail_mutations = False

    # -- reads ---------------------------------------------------------------
    def _check_reads(self):
        if self.fail_reads:
            raise ApplicationStoreError("synthetic read failure")

    def _in_scope(self, row, scope):
        return scope.is_global or (row["target_pod_id"] is not None
                                   and UUID(row["target_pod_id"]) in scope.pod_ids)

    def _with_provisioning(self, row):
        out = copy.deepcopy(row)
        out["account_provisioning_requests"] = self.provisioning.get(row["id"])
        return out

    def list_applications(self, query, scope):
        self._check_reads()
        rows = [r for r in self.apps.values() if self._in_scope(r, scope)]
        if query.status:
            rows = [r for r in rows if r["status"] == query.status]
        if query.category:
            rows = [r for r in rows if r["application_category"] == query.category]
        if query.intake_cycle:
            rows = [r for r in rows if r["intake_cycle"] == query.intake_cycle]
        if query.pod_id:
            rows = [r for r in rows if r["target_pod_id"] == str(query.pod_id)]
        if query.search:
            term = query.search.lower()
            rows = [r for r in rows if any(term in (r[c] or "").lower()
                                           for c in ("full_name", "college_email", "usn", "application_ref"))]
        for column, desc in reversed(SORT_COLUMNS[query.sort]):
            rows.sort(key=lambda r: r[column], reverse=desc)
        start = (query.page - 1) * query.page_size
        return [self._with_provisioning(r) for r in rows[start:start + query.page_size]], len(rows)

    def status_counts(self, scope):
        self._check_reads()
        counts = {s: 0 for s in APPLICATION_STATUSES}
        for r in self.apps.values():
            if self._in_scope(r, scope):
                counts[r["status"]] += 1
        return counts

    def get_application(self, application_id):
        self._check_reads()
        row = self.apps.get(str(application_id))
        return self._with_provisioning(row) if row else None

    def list_reviews(self, application_id):
        self._check_reads()
        return [copy.deepcopy(r) for r in reversed(self.reviews) if r["application_id"] == str(application_id)]

    # -- mutations (emulate one locked DB transaction) -----------------------
    def _actor(self, account_id):
        for account in self.account_repo.accounts.values():
            if account.account_id == account_id:
                return account
        return None

    def _run(self, fn):
        try:
            with self.lock:
                if self.mutation_delay:
                    time.sleep(self.mutation_delay)
                if self.fail_mutations:
                    raise ApplicationStoreError("synthetic transaction failure")  # nothing written
                return fn()
        except _FunctionError as exc:
            raise map_function_error(exc.code, exc.message) from exc

    def _locked_app(self, actor_account_id, application_id, allowed_roles, scope):
        # Mirrors the SQL functions: initial release is Admin-only.
        from app.core.permissions import application_admin_roles
        allowed_roles = application_admin_roles(frozenset(allowed_roles))
        actor = self._actor(actor_account_id)
        if actor is None or actor.account_status != "active" or len(actor.roles) != 1 \
                or actor.roles[0] not in allowed_roles:
            raise _FunctionError("AC403", "FORBIDDEN")
        app = self.apps.get(str(application_id))
        if app is None:
            raise _FunctionError("AC404", "APPLICATION_NOT_FOUND")
        if actor.roles[0] != "admin":
            pods = scope.rpc_param()
            if app["target_pod_id"] is None or pods is None or app["target_pod_id"] not in pods:
                raise _FunctionError("AC403", "FORBIDDEN")
        return actor, app

    def record_review(self, *, actor_account_id, application_id, recommendation, notes,
                      scope, idempotency_key, request_id):
        def tx():
            actor, app = self._locked_app(actor_account_id, application_id,
                                          ("admin", "faculty", "pod_lead"), scope)
            prior = self.idempotency.get(idempotency_key)
            if prior:
                if prior["action"] != "application_reviewed" or prior["target"] != app["id"] \
                        or prior["actor"] != actor_account_id:
                    raise _FunctionError("AC409", "IDEMPOTENCY_KEY_REUSED")
                return {**prior["result"], "replayed": True}
            if app["status"] in TERMINAL_STATUSES:
                raise _FunctionError("AC409", "APPLICATION_FINALIZED")
            role = actor.roles[0]
            previous = app["status"]
            new_status = "under_review" if role in ("admin", "faculty") and previous == "submitted" else previous
            now = datetime.now(timezone.utc).isoformat()
            review_id = str(uuid4())
            self.reviews.append({"id": review_id, "application_id": app["id"],
                                 "reviewer_account_id": str(actor_account_id), "reviewer_role": role,
                                 "recommendation": recommendation, "notes": notes, "created_at": now})
            app.update(status=new_status, review_recommendation=recommendation, review_notes=notes,
                       reviewed_by_account_id=str(actor_account_id), reviewed_at=now)
            result = {"application_id": app["id"], "review_id": review_id, "status": new_status,
                      "previous_status": previous, "review_recommendation": recommendation,
                      "reviewed_at": now, "replayed": False}
            self.audit.append({"action": "application_reviewed", "target": app["id"],
                               "actor": str(actor_account_id), "request_id": request_id})
            self.idempotency[idempotency_key] = {"action": "application_reviewed", "target": app["id"],
                                                 "actor": actor_account_id, "result": result}
            return result
        return self._run(tx)

    def set_status(self, *, actor_account_id, application_id, new_status, expected_status,
                   decision_notes, rejection_reason, scope, idempotency_key, request_id):
        def tx():
            is_decision = new_status in TERMINAL_STATUSES
            actor, app = self._locked_app(actor_account_id, application_id, ("admin", "faculty"), scope)
            if is_decision and actor.roles[0] != "admin":
                raise _FunctionError("AC403", "FORBIDDEN")
            prior = self.idempotency.get(idempotency_key)
            if prior:
                if prior["action"] not in ("application_status_changed", "application_decided") \
                        or prior["target"] != app["id"] or prior["actor"] != actor_account_id \
                        or prior["result"]["status"] != new_status:
                    raise _FunctionError("AC409", "IDEMPOTENCY_KEY_REUSED")
                return {**prior["result"], "replayed": True}
            if app["status"] in TERMINAL_STATUSES:
                raise _FunctionError("AC409", "APPLICATION_FINALIZED")
            if expected_status is not None and expected_status != app["status"]:
                raise _FunctionError("AC409", "STALE_STATUS")
            if (app["status"], new_status) not in ALLOWED_TRANSITIONS:
                raise _FunctionError("AC409", "INVALID_TRANSITION")
            if new_status == "rejected" and not rejection_reason:
                raise _FunctionError("AC422", "REJECTION_REASON_REQUIRED")
            now = datetime.now(timezone.utc).isoformat()
            previous = app["status"]
            app.update(status=new_status, status_updated_at=now)
            if is_decision:
                app.update(decided_by_account_id=str(actor_account_id), decided_at=now,
                           decision_notes=decision_notes,
                           rejection_reason=rejection_reason if new_status == "rejected" else None)
            prov = self.provisioning.get(app["id"])
            result = {"application_id": app["id"], "status": new_status, "previous_status": previous,
                      "decided_at": now if is_decision else None, "account_id": app["account_id"],
                      "provisioning_status": prov["status"] if prov else "not_requested",
                      "replayed": False}
            action = "application_decided" if is_decision else "application_status_changed"
            self.audit.append({"action": action, "target": app["id"], "actor": str(actor_account_id),
                               "request_id": request_id})
            self.idempotency[idempotency_key] = {"action": action, "target": app["id"],
                                                 "actor": actor_account_id, "result": result}
            return result
        return self._run(tx)
