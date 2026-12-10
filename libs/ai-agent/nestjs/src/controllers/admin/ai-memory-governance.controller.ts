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
import { Body, Controller, Get, Inject, Optional, Post, Put, UseFilters, UseGuards } from '@nestjs/common';
import {
  AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN,
  BusinessException as AiBusinessException,
  ErrorCode,
  type AiMemoryGovernanceProvider,
  type AiStorageRequestContext,
  type MemoryCleanupRunOptions,
  type UpsertAiMemoryGovernancePolicyInput,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../../audit/ai-audit.service';
import { MemoryCleanupJob } from '../../memory/memory-cleanup.job';

@Controller('ai-agent/memory-governance')
@UseGuards(DynamicAiAgentGuard, AiAdminPermissionGuard)
@UseFilters(AiExceptionFilter)
export class AiMemoryGovernanceController {
  constructor(
    @Inject(AI_MEMORY_GOVERNANCE_PROVIDER_TOKEN)
    private readonly governanceProvider: AiMemoryGovernanceProvider,
    @Inject(MemoryCleanupJob)
    private readonly cleanupJob: MemoryCleanupJob,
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

  @Get('policy')
  @AiRequirePermissions(['ai:audit:view', 'ai:audit:manage'])
  async getPolicy(@AiCurrentContext() user: AiSecurityContext) {
    const ctx = this.buildContext(user);
    return this.runMapped(() => this.governanceProvider.getPolicy(ctx));
  }

  @Put('policy')
  @AiRequirePermissions('ai:audit:manage')
  async updatePolicy(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body: UpsertAiMemoryGovernancePolicyInput,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const saved = await this.governanceProvider.upsertPolicy(ctx, body || {});
      void this.auditService
        ?.recordBestEffort(ctx, {
          tenantId: ctx.tenantId,
          traceId: `mem_policy_${Date.now()}`,
          actorMemberId: ctx.memberId,
          actorAccountId: ctx.accountId,
          eventType: 'task_lifecycle' as any,
          outcome: 'SUCCESS',
          outputSnapshot: {
            action: 'memory_governance_policy_updated',
            halfLifeDays: saved.halfLifeDays,
            similarityThreshold: saved.similarityThreshold,
            coldArchiveDays: saved.coldArchiveDays,
            enabled: saved.enabled,
          },
        })
        .catch(() => {});
      return saved;
    });
  }

  @Post('run')
  @AiRequirePermissions('ai:audit:manage')
  async runGovernance(
    @AiCurrentContext() user: AiSecurityContext,
    @Body() body?: MemoryCleanupRunOptions,
  ) {
    const ctx = this.buildContext(user);
    return this.runMapped(async () => {
      const summary = await this.cleanupJob.runForTenant(ctx, {
        ...(body || {}),
        forceRun: true,
      });
      if (!summary.dryRun) {
        void this.auditService
          ?.recordBestEffort(ctx, {
            tenantId: ctx.tenantId,
            traceId: `mem_run_${Date.now()}`,
            actorMemberId: ctx.memberId,
            actorAccountId: ctx.accountId,
            eventType: 'task_lifecycle' as any,
            outcome: 'SUCCESS',
            outputSnapshot: {
              action: 'memory_governance_manual_run',
              ...summary,
            },
          })
          .catch(() => {});
      }
      return summary;
    });
  }
}
