"""
Server-enforced application status transition matrix (Phase 7B.2 proposal).

Pure policy only: no endpoint uses this yet (Admin Application Management APIs
are out of scope for this phase). The same matrix is enforced in the database
by the proposed trigger in
docs/phase7b/proposed-migrations/002_member2_auth_rbac.sql.

Application status is independent of account status and of provisioning.
`approved` and `rejected` are terminal; no reopening operation is approved.
Faculty / Pod Lead transitions additionally require pod scope on the
application's target pod (checked by the future endpoint, not here).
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

_REVIEWERS = frozenset({"admin", "faculty", "pod_lead"})
_ADMIN_ONLY = frozenset({"admin"})

# (from_status, to_status) -> roles allowed to perform it
ALLOWED_TRANSITIONS: Dict[Tuple[str, str], FrozenSet[str]] = {
    ("submitted", "under_review"): _REVIEWERS,
    ("under_review", "shortlisted"): _REVIEWERS,
    ("under_review", "approved"): _ADMIN_ONLY,
    ("under_review", "rejected"): _ADMIN_ONLY,
    ("shortlisted", "approved"): _ADMIN_ONLY,
    ("shortlisted", "rejected"): _ADMIN_ONLY,
}

POD_SCOPED_ROLES: FrozenSet[str] = frozenset({"faculty", "pod_lead"})


def is_transition_allowed(from_status: str, to_status: str, role: str) -> bool:
    """True only for an explicitly listed transition performed by an allowed role."""
    return role in ALLOWED_TRANSITIONS.get((from_status, to_status), frozenset())
