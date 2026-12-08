import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PlatformJob } from '@supertoolmarket/pg-scheduler-nestjs';
import type {
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
  AdminPluginJobHandler,
} from '@supertoolmarket/admin-common';
import {
  AI_AGENT_SCHEDULER_DATABASE_POOL,
  MemoryCleanupJob,
} from '@supertoolmarket/ai-agent-nestjs';
import pg from 'pg';

@PlatformJob({
  code: 'ai-agent-memory-governance',
  cronOrRepeat: '30 4 * * *',
  remark: 'AI 租户级长期记忆半衰期软归档与向量相似度聚类整理（每日凌晨 4:30）',
  category: 'ai-governance',
  priority: 3,
})
@Injectable()
export class AiMemoryGovernanceJobHandler implements AdminPluginJobHandler {
  public readonly type = 'ai-agent-memory-governance';
  private readonly logger = new Logger(AiMemoryGovernanceJobHandler.name);
  public executedCount = 0;

  constructor(
    @Inject(MemoryCleanupJob)
    private readonly cleanupJob: MemoryCleanupJob,
    @Optional()
    @Inject(AI_AGENT_SCHEDULER_DATABASE_POOL)
    private readonly schedulerPool?: pg.Pool,
  ) {}

  async execute(
    _ctx?: AdminPluginJobExecutionContext,
  ): Promise<AdminPluginJobExecutionResult> {
    this.executedCount += 1;
    if (!this.schedulerPool) {
      this.logger.warn('[AiMemoryGovernanceJobHandler] schedulerPool unavailable, skipping run');
      return { outcome: 'COMPLETED' };
    }

    let tenantsScanned = 0;
    let archivedCount = 0;
    let createdCanonicalCount = 0;

    try {
      const { rows } = await this.schedulerPool.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM fn_admin_ai_memory_gov_get_active_tenants()`,
      );
      for (const row of rows) {
        if (!row?.tenant_id) continue;
        const summary = await this.cleanupJob.runForTenant({
          tenantId: row.tenant_id,
          memberId: 'system-memory-governance-job',
          isPlatformOperator: true,
        });
        tenantsScanned += summary.tenantsScanned;
        archivedCount += summary.archivedCount;
        createdCanonicalCount += summary.createdCanonicalCount;
      }
      this.logger.log(
        `[AiMemoryGovernanceJobHandler] Completed: tenants=${tenantsScanned}, archived=${archivedCount}, consolidated=${createdCanonicalCount}`,
      );
    } catch (err: any) {
      this.logger.warn(
        `[AiMemoryGovernanceJobHandler] Memory governance sweep skipped/failed: ${err?.message || err}`,
      );
    }

    return { outcome: 'COMPLETED' };
  }

  async afterExecute(_ctx?: AdminPluginJobExecutionContext): Promise<void> {}
}
