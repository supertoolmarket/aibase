import type { AiSecurityContext } from '@supertoolmarket/ai-agent-core';
import { AiExceptionFilter } from '../../filters/ai-exception.filter';
import { DynamicAiAgentGuard } from '../../guards/dynamic-ai-agent.guard';
import {
  AiAdminPermissionGuard,
  AiBypassTransform,
  AiCurrentContext,
  AiRequirePermissions,
} from '../../security/admin-auth';
import { throwMappedAdminError, toAiStorageContext } from './admin-controller.utils';
import { Body, Controller, Get, Inject, Put, UseFilters, UseGuards } from '@nestjs/common';
import {
  AI_QUOTA_PROVIDER_TOKEN,
  BusinessException as AiBusinessException,
  ErrorCode,
  type AiQuotaProvider,
  type AiStorageRequestContext,
  type UpsertTenantQuotaDto,
} from '@supertoolmarket/ai-agent-core';

@Controller('ai-agent/quotas')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiQuotaController {
  constructor(
    @Inject(AI_QUOTA_PROVIDER_TOKEN)
    private readonly quotaProvider: AiQuotaProvider,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get('summary')
  @AiRequirePermissions(['ai:assistant:use', 'ai:ops:view', 'ai:quota:manage'])
  async getSummary(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.quotaProvider.getPeriodUsage(ctx));
  }

  @Put('config')
  @AiRequirePermissions('ai:quota:manage')
  async updateConfig(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: UpsertTenantQuotaDto,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.quotaProvider.upsertQuotaConfig(ctx, body || {}));
  }
}
