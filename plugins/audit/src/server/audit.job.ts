import { Inject, Injectable, Logger } from '@nestjs/common';
import { PlatformJob } from '@stm/pg-scheduler-nestjs';
import type {
  AdminPluginJobHandler,
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
} from '@stm/admin-common';
import { AuditService, AUDIT_SCHEDULER_DATABASE_POOL } from './audit.service.js';
import pg from 'pg';

@PlatformJob({
  code: 'platform-audit-retention',
  cronOrRepeat: '0 3 * * *',
  remark: '合规审计日志保留清理（每日凌晨 3:00）',
  category: 'platform-maintenance',
  priority: 2,
})
@Injectable()
export class AuditRetentionJobHandler implements AdminPluginJobHandler {
  public readonly type = 'platform-audit-retention';
  private readonly logger = new Logger(AuditRetentionJobHandler.name);
  public executedCount = 0;

  constructor(
    private readonly auditService: AuditService,
    @Inject(AUDIT_SCHEDULER_DATABASE_POOL) private readonly schedulerPool: pg.Pool,
  ) {
    if (!schedulerPool) {
      throw new Error('[AuditRetentionJobHandler] 必须注入专用作业连接池 AUDIT_SCHEDULER_DATABASE_POOL');
    }
  }

  async execute(ctx?: AdminPluginJobExecutionContext): Promise<AdminPluginJobExecutionResult> {
    this.executedCount += 1;
    this.logger.log(`[AuditRetentionJobHandler] 开始执行合规审计日志定时保留清理...`);

    try {
      // 全程通过注入的 AUDIT_SCHEDULER_DATABASE_POOL 专用调度角色执行租户枚举与超期纪元清理
      const summary = await this.auditService.cleanupTenantEpochs();
      this.logger.log(`[AuditRetentionJobHandler] 审计日志保留清理完成，共清理超期纪元数: ${summary.totalPurgedEpochs}`);
      return { outcome: 'COMPLETED' };
    } catch (err) {
      this.logger.error(`[AuditRetentionJobHandler] 清理作业异常: ${(err as Error).message}`, (err as Error).stack);
      throw err;
    }
  }

  async afterExecute(ctx?: AdminPluginJobExecutionContext): Promise<void> {
    this.logger.log(`[AuditRetentionJobHandler] 作业执行后置处理完成`);
  }
}
