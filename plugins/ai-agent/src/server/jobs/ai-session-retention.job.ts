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
  AiAuditService,
  PostgresAiSessionGovernanceAdapter,
} from '@supertoolmarket/ai-agent-nestjs';

@PlatformJob({
  code: 'ai-agent-session-retention',
  cronOrRepeat: '0 4 * * *',
  remark: 'AI 租户级会话合规留存自动归档与清理（每日凌晨 4:00）',
  category: 'ai-governance',
  priority: 3,
})
@Injectable()
export class AiSessionRetentionJobHandler implements AdminPluginJobHandler {
  public readonly type = 'ai-agent-session-retention';
  private readonly logger = new Logger(AiSessionRetentionJobHandler.name);
  public executedCount = 0;

  constructor(
    private readonly governanceAdapter: PostgresAiSessionGovernanceAdapter,
    @Optional()
    @Inject(AI_AGENT_SCHEDULER_DATABASE_POOL)
    private readonly schedulerPool?: pg.Pool,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  async execute(
    _ctx?: AdminPluginJobExecutionContext,
  ): Promise<AdminPluginJobExecutionResult> {
    this.executedCount += 1;
    if (!this.schedulerPool) {
      this.logger.warn('[AiSessionRetentionJobHandler] schedulerPool unavailable, skipping run');
      return { outcome: 'COMPLETED' };
    }

    let tenantsScanned = 0;
    let archivedCount = 0;
    let purgedCount = 0;

    try {
      const { rows } = await this.schedulerPool.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM fn_admin_ai_session_retention_get_active_tenants()`,
      );
      for (const row of rows) {
        if (!row?.tenant_id) continue;
        const summaryRes = await this.schedulerPool.query<{ res: any }>(
          `SELECT fn_admin_ai_session_retention_sweep($1::text) AS res`,
          [row.tenant_id],
        );
        const summary = summaryRes.rows?.[0]?.res || {
          tenantsScanned: 1,
          archivedCount: 0,
          purgedCount: 0,
        };
        tenantsScanned += Number(summary.tenantsScanned || 0);
        const tenantArchived = Number(summary.archivedCount || 0);
        const tenantPurged = Number(summary.purgedCount || 0);
        archivedCount += tenantArchived;
        purgedCount += tenantPurged;

        if (tenantArchived > 0 || tenantPurged > 0) {
          void this.auditService
            ?.recordBestEffort(
              {
                tenantId: row.tenant_id,
                memberId: 'system-retention-job',
                isPlatformOperator: true,
              },
              {
                tenantId: row.tenant_id,
                traceId: `retention_job_${row.tenant_id}_${Date.now()}`,
                actorMemberId: 'system-retention-job',
                eventType: 'task_lifecycle' as any,
                outcome: 'SUCCESS',
                outputSnapshot: {
                  action: 'session_retention_job_sweep',
                  archivedCount: tenantArchived,
                  purgedCount: tenantPurged,
                },
              },
            )
            .catch(() => {});
        }
      }
      this.logger.log(
        `[AiSessionRetentionJobHandler] Completed: tenants=${tenantsScanned}, archived=${archivedCount}, purged=${purgedCount}`,
      );
    } catch (err: any) {
      this.logger.warn(
        `[AiSessionRetentionJobHandler] Retention sweep skipped/failed: ${err?.message || err}`,
      );
    }

    return { outcome: 'COMPLETED' };
  }

  async afterExecute(_ctx?: AdminPluginJobExecutionContext): Promise<void> {}
}
