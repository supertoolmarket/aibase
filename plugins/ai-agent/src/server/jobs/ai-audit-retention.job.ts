import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PlatformJob } from '@supertoolmarket/pg-scheduler-nestjs';
import type {
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
  AdminPluginJobHandler,
} from '@supertoolmarket/admin-common';
import pg from 'pg';
import {
  AI_AGENT_SCHEDULER_DATABASE_POOL,
  PostgresAiAuditAdapter,
} from '@supertoolmarket/ai-agent-nestjs';

@PlatformJob({
  code: 'ai-agent-audit-retention',
  cronOrRepeat: '30 3 * * *',
  remark: 'AI 全链路审计日志合规保留清理（每日凌晨 3:30）',
  category: 'ai-governance',
  priority: 3,
})
@Injectable()
export class AiAuditRetentionJobHandler implements AdminPluginJobHandler {
  public readonly type = 'ai-agent-audit-retention';
  private readonly logger = new Logger(AiAuditRetentionJobHandler.name);
  public executedCount = 0;

  constructor(
    private readonly auditAdapter: PostgresAiAuditAdapter,
    @Optional()
    @Inject(AI_AGENT_SCHEDULER_DATABASE_POOL)
    private readonly schedulerPool?: pg.Pool,
  ) {}

  async execute(
    _ctx?: AdminPluginJobExecutionContext,
  ): Promise<AdminPluginJobExecutionResult> {
    this.executedCount += 1;
    if (!this.schedulerPool) {
      this.logger.warn('[AiAuditRetentionJobHandler] schedulerPool unavailable, skipping run');
      return { outcome: 'COMPLETED' };
    }

    const summary = await this.auditAdapter.cleanupExpiredEpochsViaScheduler();
    this.logger.log(
      `[AiAuditRetentionJobHandler] Cleanup completed: tenants=${summary.tenantsScanned}, purgedEpochs=${summary.totalPurgedEpochs}`,
    );
    return { outcome: 'COMPLETED' };
  }

  async afterExecute(_ctx?: AdminPluginJobExecutionContext): Promise<void> {}
}
