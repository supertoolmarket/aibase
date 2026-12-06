import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import {
  RequirePermissions,
  CurrentUser,
  JwtAuthGuard,
  PermissionGuard,
  type RequestContext,
} from '@stm/admin-core';
import { BusinessException } from '@stm/admin-common';
import { ApiKeyService } from './api-key.service.js';
import type {
  CreateApiAppDto,
  UpdateApiAppDto,
  CreateApiKeyDto,
} from './api-key.types.js';

@Controller('api-key')
@UseGuards(JwtAuthGuard, PermissionGuard)
export class ApiKeyController {
  constructor(private readonly apiKeyService: ApiKeyService) {}

  private getTenantId(u: RequestContext): string {
    if (!u.tenantId) {
      throw new BusinessException('FORBIDDEN', '未进入租户上下文', 403);
    }
    return u.tenantId;
  }

  // ---- 开放应用 CRUD ----

  @RequirePermissions('api-key:app:view')
  @Get('apps')
  async listApps(@CurrentUser() u: RequestContext) {
    const tenantId = this.getTenantId(u);
    return this.apiKeyService.listApps(tenantId);
  }

  @RequirePermissions('api-key:app:manage')
  @Post('apps')
  async createApp(@CurrentUser() u: RequestContext, @Body() dto: CreateApiAppDto) {
    const tenantId = this.getTenantId(u);
    return this.apiKeyService.createApp(tenantId, dto, u.membershipId);
  }

  @RequirePermissions('api-key:app:view')
  @Get('apps/:id')
  async getApp(@CurrentUser() u: RequestContext, @Param('id') id: string) {
    const tenantId = this.getTenantId(u);
    return this.apiKeyService.getApp(tenantId, id);
  }

  @RequirePermissions('api-key:app:manage')
  @Put('apps/:id')
  async updateApp(
    @CurrentUser() u: RequestContext,
    @Param('id') id: string,
    @Body() dto: UpdateApiAppDto,
  ) {
    const tenantId = this.getTenantId(u);
    return this.apiKeyService.updateApp(tenantId, id, dto, u.membershipId);
  }

  @RequirePermissions('api-key:app:manage')
  @Delete('apps/:id')
  async deleteApp(@CurrentUser() u: RequestContext, @Param('id') id: string) {
    const tenantId = this.getTenantId(u);
    await this.apiKeyService.deleteApp(tenantId, id);
    return { success: true };
  }

  // ---- 密钥凭据管理 ----

  @RequirePermissions('api-key:key:view')
  @Get('apps/:appId/keys')
  async listKeys(@CurrentUser() u: RequestContext, @Param('appId') appId: string) {
    const tenantId = this.getTenantId(u);
    return this.apiKeyService.listKeys(tenantId, appId);
  }

  @RequirePermissions('api-key:key:create')
  @Post('apps/:appId/keys')
  async createKey(
    @CurrentUser() u: RequestContext,
    @Param('appId') appId: string,
    @Body() dto: CreateApiKeyDto,
  ) {
    const tenantId = this.getTenantId(u);
    return this.apiKeyService.createKey(tenantId, appId, dto, u.membershipId);
  }

  @RequirePermissions('api-key:key:revoke')
  @Post('keys/:keyId/revoke')
  async revokeKey(@CurrentUser() u: RequestContext, @Param('keyId') keyId: string) {
    const tenantId = this.getTenantId(u);
    await this.apiKeyService.revokeKey(tenantId, keyId);
    return { success: true };
  }

  @RequirePermissions('api-key:key:revoke')
  @Post('tokens/:tokenId/revoke')
  async revokeToken(@CurrentUser() u: RequestContext, @Param('tokenId') tokenId: string) {
    const tenantId = this.getTenantId(u);
    await this.apiKeyService.revokeToken(tenantId, tokenId);
    return { success: true };
  }
}
