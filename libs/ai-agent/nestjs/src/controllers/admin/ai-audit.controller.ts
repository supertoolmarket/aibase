import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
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
import type { Response } from 'express';
import type { AiStorageRequestContext } from '@supertoolmarket/ai-agent-core';
import { PostgresAiAuditAdapter } from '../../storage/postgres/postgres-ai-audit.service';

@Controller('ai-agent/audit')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiAuditController {
  constructor(
    @Inject(PostgresAiAuditAdapter)
    private readonly auditAdapter: PostgresAiAuditAdapter,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  @Get('logs')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async listLogs(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('eventType') eventType?: string,
    @Query('outcome') outcome?: string,
    @Query('toolName') toolName?: string,
    @Query('taskRunId') taskRunId?: string,
    @Query('actorMemberId') actorMemberId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    return this.auditAdapter.queryLogs(this.buildContext(user), {
      eventType: eventType || undefined,
      outcome: outcome || undefined,
      toolName: toolName || undefined,
      taskRunId: taskRunId || undefined,
      actorMemberId: actorMemberId || undefined,
      from: from || undefined,
      to: to || undefined,
      page: page ? Number(page) : 1,
      pageSize: pageSize ? Number(pageSize) : 20,
    });
  }

  @Get('logs/:id')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async getLogDetail(@AiCurrentContext() user: AiSecurityContext, @Param('id') id: string) {
    return this.auditAdapter.getLogDetail(this.buildContext(user), id);
  }

  @Get('epochs')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async listEpochs(@AiCurrentContext() user: AiSecurityContext) {
    return this.auditAdapter.listEpochs(this.buildContext(user));
  }

  @Post('verify')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async verifyChain(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('epochId') queryEpochId?: string,
    @Body('epochId') bodyEpochId?: string,
  ) {
    return this.auditAdapter.verifyEpochChain(
      this.buildContext(user),
      bodyEpochId || queryEpochId || undefined,
    );
  }

  @Post('epochs/rollover')
  @AiRequirePermissions('ai:audit:manage')
  async rolloverEpoch(
    @AiCurrentContext() user: AiSecurityContext,
    @Body('reason') reason?: string,
  ) {
    return this.auditAdapter.rolloverEpoch(
      this.buildContext(user),
      reason || 'manual_rollover',
    );
  }

  @Get('export')
  @AiBypassTransform()
  @AiRequirePermissions('ai:audit:export')
  async exportLogs(
    @AiCurrentContext() user: AiSecurityContext,
    @Res() res: Response,
    @Query('format') format?: 'csv' | 'json',
    @Query('eventType') eventType?: string,
    @Query('outcome') outcome?: string,
    @Query('toolName') toolName?: string,
    @Query('taskRunId') taskRunId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const exported = await this.auditAdapter.exportLogs(
      this.buildContext(user),
      {
        eventType: eventType || undefined,
        outcome: outcome || undefined,
        toolName: toolName || undefined,
        taskRunId: taskRunId || undefined,
        from: from || undefined,
        to: to || undefined,
      },
      format === 'json' ? 'json' : 'csv',
    );
    res.setHeader('Content-Type', exported.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
    return res.status(200).send(exported.content);
  }

  @Get('retention')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async getRetentionRule(@AiCurrentContext() user: AiSecurityContext) {
    return this.auditAdapter.getRetentionRule(this.buildContext(user));
  }

  @Put('retention')
  @AiRequirePermissions('ai:audit:manage')
  async updateRetentionRule(
    @AiCurrentContext() user: AiSecurityContext,
    @Body('retentionDays') retentionDays: number,
    @Body('archiveBeforeDrop') archiveBeforeDrop?: boolean,
  ) {
    return this.auditAdapter.updateRetentionRule(this.buildContext(user), {
      retentionDays,
      archiveBeforeDrop,
    });
  }
}
