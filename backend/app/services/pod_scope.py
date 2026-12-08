"""
Pod scope resolution for scoped application roles (Phase 7B.3).

admin            -> global scope.
faculty/pod_lead -> pods where the account's linked directory person holds a
                    person_pods.assignment_role listed for that role in
                    POD_SCOPE_ASSIGNMENT_ROLES.
anything else    -> no scope.

The role <-> assignment_role mapping is PENDING CONFIRMATION, so the default
configuration is empty and scoped roles resolve to an EMPTY scope (fail
closed). A missing mapping, a missing person link or an invalid configuration
never widens access.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Dict, FrozenSet, List, Optional
from uuid import UUID

from app.core.application_status import POD_SCOPED_ROLES
from app.core.dependencies import CurrentUser
from app.services.account_repository import AccountRepository

logger = logging.getLogger("aiac.pod_scope")

KNOWN_ASSIGNMENT_ROLES = frozenset({"oversight", "council_liaison", "pod_anchor", "researcher"})


@dataclass(frozen=True)
class PodScope:
    is_global: bool
    pod_ids: FrozenSet[UUID] = field(default_factory=frozenset)

    def allows(self, pod_id: Optional[UUID]) -> bool:
        if self.is_global:
            return True
        return pod_id is not None and pod_id in self.pod_ids

    @property
    def is_empty(self) -> bool:
        return not self.is_global and not self.pod_ids

    def rpc_param(self) -> Optional[List[str]]:
        """NULL for admin (global); explicit list (possibly empty) otherwise."""
        return None if self.is_global else sorted(str(p) for p in self.pod_ids)


GLOBAL_SCOPE = PodScope(is_global=True)
NO_SCOPE = PodScope(is_global=False)


def parse_scope_mapping(raw: str) -> Dict[str, FrozenSet[str]]:
    """Parse 'faculty:oversight|council_liaison,pod_lead:pod_anchor'.

    Any malformed entry invalidates the WHOLE mapping (fail closed).
    """
    mapping: Dict[str, FrozenSet[str]] = {}
    if not raw or not raw.strip():
        return mapping
    for entry in raw.split(","):
        entry = entry.strip()
        if not entry:
            continue
        role, sep, values = entry.partition(":")
        role = role.strip()
        assignments = frozenset(v.strip() for v in values.split("|") if v.strip())
        if (not sep or role not in POD_SCOPED_ROLES or not assignments
                or not assignments <= KNOWN_ASSIGNMENT_ROLES or role in mapping):
            logger.error("Invalid POD_SCOPE_ASSIGNMENT_ROLES configuration; scoped access disabled.")
            return {}
        mapping[role] = assignments
    return mapping


def resolve_pod_scope(
    user: CurrentUser,
    account_repository: AccountRepository,
    mapping: Dict[str, FrozenSet[str]],
) -> PodScope:
    """Resolve the caller's pod scope. Raises AccountLookupError on DB failure."""
    if user.role == "admin":
        return GLOBAL_SCOPE
    # Initial release: application administration is Admin-only, so scoped
    # roles resolve to NO scope regardless of configuration.
    from app.core.permissions import INITIAL_RELEASE_ADMIN_ONLY
    if INITIAL_RELEASE_ADMIN_ONLY:
        return NO_SCOPE
    if user.role not in POD_SCOPED_ROLES:
        return NO_SCOPE
    allowed_assignments = mapping.get(user.role)
    if not allowed_assignments or user.account.person_id is None:
        return NO_SCOPE
    assignments = account_repository.get_pod_assignments(user.account.person_id)
    pod_ids = frozenset(a.pod_id for a in assignments if a.assignment_role in allowed_assignments)
    return PodScope(is_global=False, pod_ids=pod_ids)
