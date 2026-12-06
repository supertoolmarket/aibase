import { Inject, Injectable, Logger } from '@nestjs/common';
import pg from 'pg';
import { PlatformJob } from '@stm/pg-scheduler-nestjs';
import type {
  AdminPluginJobHandler,
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
} from '@stm/admin-common';
import { API_KEY_CLEANUP_JOB_CODE, API_KEY_SCHEDULER_DATABASE_POOL } from './api-key.constants.js';

@PlatformJob({
  code: 'platform-api-key-cleanup',
  cronOrRepeat: '0 */2 * * *',
  remark: '开放应用与 API Key 超期令牌及限流窗口清理（每2小时）',
  category: 'platform-maintenance',
  priority: 2,
})
@Injectable()
export class ApiKeyCleanupJobHandler implements AdminPluginJobHandler {
  readonly type = API_KEY_CLEANUP_JOB_CODE;
  private readonly logger = new Logger(ApiKeyCleanupJobHandler.name);

  constructor(
    @Inject(API_KEY_SCHEDULER_DATABASE_POOL) private readonly schedulerPool: pg.Pool,
  ) {
    if (!schedulerPool) {
      throw new Error('[ApiKeyCleanupJobHandler] 必须注入专用调度连接池 API_KEY_SCHEDULER_DATABASE_POOL');
    }
  }

  async execute(ctx?: AdminPluginJobExecutionContext): Promise<AdminPluginJobExecutionResult> {
    const retentionHours = 2; // 默认保留 2 小时

    this.logger.log(`开始执行 API Key 超期清理作业 retentionHours=${retentionHours}`);

    try {
      const res = await this.schedulerPool.query(
        `SELECT * FROM admin_fn_cleanup_expired_api_tokens($1);`,
        [retentionHours],
      );

      const row = res.rows[0];
      const deletedTokens = Number(row?.deleted_tokens_count || 0);
      const deletedRateLimits = Number(row?.deleted_rate_limits_count || 0);

      this.logger.log(
        `API Key 超期清理作业完成：清理过期 Token ${deletedTokens} 条，清理过期滑动窗口 ${deletedRateLimits} 条`,
      );

      return {
        outcome: 'COMPLETED',
        reason: `成功清理 ${deletedTokens} 条过期 Token，${deletedRateLimits} 条过期限流窗口`,
      };
    } catch (err: any) {
      this.logger.error(`API Key 超期清理作业执行失败: ${err?.message}`, err?.stack);
      // 抛出错误以供调度器重试，严禁掩盖为 INVALIDATED (Finding 6)
      throw err;
    }
  }
}
