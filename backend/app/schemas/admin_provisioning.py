"""Schemas for Admin account provisioning (Phase 7B.4)."""

from datetime import datetime
from typing import Literal, Optional
from uuid import UUID

from pydantic import BaseModel, ConfigDict

# Ordinary provisioning can NEVER create an admin.
ProvisionableRole = Literal["student", "scholar", "pod_lead", "faculty"]
ProvisioningState = Literal["not_requested", "requested", "auth_identity_created", "account_created",
                            "completed", "failed", "needs_reconciliation", "cancelled"]
InvitationState = Literal["not_sent", "sent", "failed"]


class ProvisionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: ProvisionableRole = "student"
    # Re-send the invitation for an already-completed provisioning.
    resend_invitation: bool = False


class ProvisioningStatusResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    application_id: UUID
    request_id: Optional[UUID] = None
    provisioning_status: ProvisioningState
    requested_role: Optional[ProvisionableRole] = None
    account_id: Optional[UUID] = None
    invitation_status: Optional[InvitationState] = None
    invitation_attempt_count: int = 0
    invitation_sent_at: Optional[datetime] = None
    attempt_count: int = 0
    last_error_code: Optional[str] = None


class ProvisionResponse(ProvisioningStatusResponse):
    message: str


class ProvisioningConfigResponse(BaseModel):
    """Whether provisioning is configured on this server (Phase 7B.6). Boolean only."""
    model_config = ConfigDict(extra="forbid")

    provisioning_enabled: bool
