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
import { Body, Controller, Get, Inject, Param, Post, Query, UseFilters, UseGuards } from '@nestjs/common';
import type { AiStorageRequestContext } from '@supertoolmarket/ai-agent-core';
import { PostgresAiFallbackAdapter } from '../../storage/postgres/postgres-ai-fallback.service';

@Controller('ai-agent/interventions')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiInterventionController {
  constructor(
    @Inject(PostgresAiFallbackAdapter)
    private readonly fallbackAdapter: PostgresAiFallbackAdapter,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  @Get()
  @AiRequirePermissions(['ai:intervention:view', 'ai:intervention:manage'])
  async listTickets(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.fallbackAdapter.listTickets(this.buildContext(user), {
      status: status || undefined,
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
    });
  }

  @Get(':id')
  @AiRequirePermissions(['ai:intervention:view', 'ai:intervention:manage'])
  async getTicket(@AiCurrentContext() user: AiSecurityContext, @Param('id') id: string) {
    return this.fallbackAdapter.getTicket(this.buildContext(user), id);
  }

  @Post(':id/resolve')
  @AiRequirePermissions('ai:intervention:manage')
  async resolveTicket(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body('resolutionNote') resolutionNote?: string,
    @Body('note') note?: string,
  ) {
    return this.fallbackAdapter.resolveTicket(
      this.buildContext(user),
      id,
      resolutionNote ?? note ?? '',
    );
  }

  @Post(':id/dismiss')
  @AiRequirePermissions('ai:intervention:manage')
  async dismissTicket(
    @AiCurrentContext() user: AiSecurityContext,
    @Param('id') id: string,
    @Body('reason') reason?: string,
    @Body('resolutionNote') resolutionNote?: string,
  ) {
    return this.fallbackAdapter.dismissTicket(
      this.buildContext(user),
      id,
      reason ?? resolutionNote ?? '',
    );
  }
}
