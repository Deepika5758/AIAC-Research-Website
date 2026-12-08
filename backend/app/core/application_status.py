"""
Server-enforced application status transition matrix (Phase 7B.2/7B.3).

Mirrors the authoritative checks inside the proposed PostgreSQL functions
(docs/phase7b/proposed-migrations/002_member2_auth_rbac.sql, section 7),
which re-validate every transition under a row lock.

Application status is independent of account status and of provisioning.
`approved` and `rejected` are terminal; no reopening operation is approved.

Phase 7B.3 decision: Pod Leads have recommendation-only access. They may
record reviews but may NOT change application status (including shortlist)
until Member 1 confirms broader permissions. Faculty transitions additionally
require pod scope on the application's target pod.
"""

from typing import Dict, FrozenSet, Tuple

APPLICATION_STATUSES: Tuple[str, ...] = (
    "submitted",
    "under_review",
    "shortlisted",
    "approved",
    "rejected",
)

TERMINAL_STATUSES: FrozenSet[str] = frozenset({"approved", "rejected"})
DECISION_STATUSES: FrozenSet[str] = TERMINAL_STATUSES

_WORKFLOW_ROLES = frozenset({"admin", "faculty"})
_ADMIN_ONLY = frozenset({"admin"})

# (from_status, to_status) -> roles allowed to perform it
ALLOWED_TRANSITIONS: Dict[Tuple[str, str], FrozenSet[str]] = {
    ("submitted", "under_review"): _WORKFLOW_ROLES,
    ("under_review", "shortlisted"): _WORKFLOW_ROLES,
    ("under_review", "approved"): _ADMIN_ONLY,
    ("under_review", "rejected"): _ADMIN_ONLY,
    ("shortlisted", "approved"): _ADMIN_ONLY,
    ("shortlisted", "rejected"): _ADMIN_ONLY,
}

# Roles that may record reviews / recommendations (scoped unless admin).
REVIEWER_ROLES: FrozenSet[str] = frozenset({"admin", "faculty", "pod_lead"})
# Roles that may change status at all (scoped unless admin).
STATUS_CHANGE_ROLES: FrozenSet[str] = _WORKFLOW_ROLES
# Scoped roles: require the application's target pod inside their pod scope.
POD_SCOPED_ROLES: FrozenSet[str] = frozenset({"faculty", "pod_lead"})
# A review by these roles moves a `submitted` application to `under_review`.
REVIEW_ADVANCES_STATUS_ROLES: FrozenSet[str] = _WORKFLOW_ROLES


def is_transition_allowed(from_status: str, to_status: str, role: str) -> bool:
    """True only for an explicitly listed transition performed by an allowed role."""
    return role in ALLOWED_TRANSITIONS.get((from_status, to_status), frozenset())


def is_listed_transition(from_status: str, to_status: str) -> bool:
    return (from_status, to_status) in ALLOWED_TRANSITIONS
