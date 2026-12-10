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
import { Body, Controller, Get, Inject, Optional, Post, Put, Query, UseFilters, UseGuards } from '@nestjs/common';
import {
  BusinessException as AiBusinessException,
  ErrorCode,
  type AiStorageRequestContext,
  type TransferMemberSessionsDto,
  type UpsertSessionRetentionPolicyDto,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../../audit/ai-audit.service';
import { SessionRetentionService } from '../../session/session-retention.service';

@Controller('ai-agent/session-governance')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiSessionGovernanceController {
  constructor(
    @Inject(SessionRetentionService)
    private readonly retentionService: SessionRetentionService,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  private buildContext(sec: AiSecurityContext): AiStorageRequestContext {
    return toAiStorageContext(sec);
  }

  private async runMapped<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }

  @Get('sessions')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async searchSessions(
    @AiCurrentContext() user: AiSecurityContext,
    @Query('memberId') memberId?: string,
    @Query('keyword') keyword?: string,
    @Query('status') status?: string,
    @Query('isArchived') isArchived?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(() =>
      this.retentionService.searchTenantSessions(ctx, {
        memberId: memberId?.trim() || undefined,
        keyword: keyword?.trim() || undefined,
        status: status?.trim() || undefined,
        isArchived: isArchived !== undefined ? isArchived === 'true' : undefined,
        fromDate: fromDate?.trim() || undefined,
        toDate: toDate?.trim() || undefined,
        page: page ? parseInt(page, 10) : 1,
        pageSize: pageSize ? parseInt(pageSize, 10) : 20,
      }),
    );
  }

  @Get('retention-policy')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async getPolicy(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.retentionService.getPolicy(ctx));
  }

  @Put('retention-policy')
  @AiRequirePermissions('ai:audit:manage')
  async updatePolicy(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: UpsertSessionRetentionPolicyDto,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const res = await this.retentionService.upsertPolicy(ctx, body || {});
      void this.auditService
        ?.recordBestEffort(ctx, {
          tenantId: ctx.tenantId,
          traceId: `gov_policy_${Date.now()}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'task_lifecycle' as any,
          outcome: 'SUCCESS',
          outputSnapshot: {
            action: 'session_retention_policy_updated',
            retentionDays: res.retentionDays,
            policyAction: res.action,
            enabled: res.enabled,
          },
        })
        .catch(() => {});
      return res;
    });
  }

  @Post('retention-sweep')
  @AiRequirePermissions('ai:audit:manage')
  async triggerSweep(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const res = await this.retentionService.runRetentionSweep(ctx);
      void this.auditService
        ?.recordBestEffort(ctx, {
          tenantId: ctx.tenantId,
          traceId: `gov_sweep_${Date.now()}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'task_lifecycle' as any,
          outcome: 'SUCCESS',
          outputSnapshot: {
            action: 'session_retention_sweep_triggered',
            archivedCount: res.archivedCount,
            purgedCount: res.purgedCount,
          },
        })
        .catch(() => {});
      return res;
    });
  }

  @Post('transfer')
  @AiRequirePermissions('ai:audit:manage')
  async transferMemberSessions(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: TransferMemberSessionsDto,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const res = await this.retentionService.transferMemberSessions(ctx, body || ({} as any));
      void this.auditService
        ?.recordBestEffort(ctx, {
          tenantId: ctx.tenantId,
          traceId: `gov_transfer_${Date.now()}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'task_lifecycle' as any,
          outcome: 'SUCCESS',
          outputSnapshot: {
            action: 'session_member_transferred',
            fromMemberId: res.fromMemberId,
            toMemberId: res.toMemberId,
            archiveOnly: res.archiveOnly,
            affectedCount: res.affectedCount,
          },
        })
        .catch(() => {});
      return res;
    });
  }
}
