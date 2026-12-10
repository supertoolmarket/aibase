import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { BusinessException, ErrorCode, type AiSecurityContext } from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../../guards/dynamic-ai-agent.guard';
import {
  AiAdminPermissionGuard,
  AiBypassTransform,
  AiCurrentContext,
  AiRequirePermissions,
} from '../../security/admin-auth';
import { throwMappedAdminError, toAiStorageContext } from './admin-controller.utils';
import type { AiStorageRequestContext } from '@supertoolmarket/ai-agent-core';
import {
  PostgresAiProviderConfigService,
  type SaveModelProviderInput,
} from '../../storage/postgres/postgres-ai-provider-config.service';

@Controller('ai-agent/providers')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiModelProviderController {
  constructor(
    @Inject(PostgresAiProviderConfigService)
    private readonly providerConfigService: PostgresAiProviderConfigService,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  @Get()
  @AiRequirePermissions(['ai:provider:view', 'ai:provider:manage'])
  async listProviders(@AiCurrentContext() user: AiSecurityContext) {
    return this.providerConfigService.listProviders(this.buildContext(user));
  }

  @Post()
  @AiRequirePermissions('ai:provider:manage')
  async createProvider(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: SaveModelProviderInput,
  ) {
    return this.providerConfigService.createProvider(this.buildContext(user), body);
  }

  @Put(':id')
  @AiRequirePermissions('ai:provider:manage')
  async updateProvider(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body() body: Partial<SaveModelProviderInput>,
  ) {
    return this.providerConfigService.updateProvider(this.buildContext(user), id, body);
  }

  @Post(':id/default')
  @AiRequirePermissions('ai:provider:manage')
  async setDefaultProvider(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    return this.providerConfigService.setDefaultProvider(this.buildContext(user), id);
  }

  @Delete(':id')
  @AiRequirePermissions('ai:provider:manage')
  async deleteProvider(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    return this.providerConfigService.deleteProvider(this.buildContext(user), id);
  }

  @Post(':id/test')
  @AiRequirePermissions('ai:provider:manage')
  async testProviderConnection(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
  ) {
    return this.providerConfigService.testProviderConnection(this.buildContext(user), id);
  }
}
