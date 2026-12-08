"""Admin account provisioning endpoints (Member 2 - Phase 7B.4). Admin-only."""

from typing import Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.core.config import settings
from app.core.dependencies import CurrentUser
from app.core.permissions import require_platform_admin
from app.routers.admin_common import HANDLED, no_store, translate
from app.schemas.admin_provisioning import (ProvisioningConfigResponse, ProvisionRequest, ProvisionResponse,
                                           ProvisioningStatusResponse)
from app.schemas.auth import ErrorResponse
from app.services import provisioning_service as service
from app.services.auth_admin_gateway import AuthAdminGateway, SupabaseAuthAdminGateway
from app.services.provisioning_repository import ProvisioningRepository, SupabaseProvisioningRepository

router = APIRouter(prefix="/api/v1/admin/applications", tags=["Admin Provisioning"],
                   responses={c: {"model": ErrorResponse} for c in (401, 403, 404, 409, 422, 503)})


def get_provisioning_repository() -> ProvisioningRepository:
    from app.database.connection import get_supabase_admin_client
    return SupabaseProvisioningRepository(get_supabase_admin_client)


def get_auth_admin_gateway() -> AuthAdminGateway:
    from app.database.connection import get_supabase_admin_client
    return SupabaseAuthAdminGateway(get_supabase_admin_client)


def get_invite_redirect_url() -> Optional[str]:
    # Server configuration only; a client can never choose the redirect.
    return service.validated_redirect_url(settings.SUPABASE_INVITE_REDIRECT_URL, settings.ENVIRONMENT)


@router.post("/{application_id}/provision", response_model=ProvisionResponse)
def provision_account(
    application_id: UUID,
    body: ProvisionRequest,
    response: Response,
    user: CurrentUser = Depends(require_platform_admin),
    repo: ProvisioningRepository = Depends(get_provisioning_repository),
    gateway: AuthAdminGateway = Depends(get_auth_admin_gateway),
    redirect_url: Optional[str] = Depends(get_invite_redirect_url),
) -> ProvisionResponse:
    no_store(response)
    try:
        return service.provision(repo, gateway, user, application_id, body.role,
                                 body.resend_invitation, redirect_url)
    except HANDLED as exc:
        raise translate(exc) from exc


@router.get("/{application_id}/provisioning", response_model=ProvisioningStatusResponse)
def provisioning_status(
    application_id: UUID,
    response: Response,
    user: CurrentUser = Depends(require_platform_admin),
    repo: ProvisioningRepository = Depends(get_provisioning_repository),
) -> ProvisioningStatusResponse:
    no_store(response)
    try:
        return service.get_status(repo, application_id)
    except HANDLED as exc:
        raise translate(exc) from exc


# ------------------------------------------------------------------------------
# Provisioning availability (Phase 7B.6). Lets the Admin UI disable provisioning
# controls with an explanation. Exposes ONLY a boolean, never the URL itself.
# ------------------------------------------------------------------------------

config_router = APIRouter(prefix="/api/v1/admin/provisioning", tags=["Admin Provisioning"],
                          responses={c: {"model": ErrorResponse} for c in (401, 403, 503)})


@config_router.get("/config", response_model=ProvisioningConfigResponse)
def provisioning_config(
    response: Response,
    user: CurrentUser = Depends(require_platform_admin),
    redirect_url: Optional[str] = Depends(get_invite_redirect_url),
) -> ProvisioningConfigResponse:
    no_store(response)
    return ProvisioningConfigResponse(provisioning_enabled=redirect_url is not None)
