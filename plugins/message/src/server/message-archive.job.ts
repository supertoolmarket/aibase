import { Inject, Injectable, Logger } from '@nestjs/common';
import pg from 'pg';
import { PlatformJob } from '@supertoolmarket/pg-scheduler-nestjs';
import type {
  AdminPluginJobHandler,
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
} from '@supertoolmarket/admin-common';

export const MESSAGE_ARCHIVE_JOB_CODE = 'platform-message-archive';
export const MESSAGE_SCHEDULER_DATABASE_POOL = 'MESSAGE_SCHEDULER_DATABASE_POOL';

@PlatformJob({
  code: MESSAGE_ARCHIVE_JOB_CODE,
  cronOrRepeat: '0 3 * * *', // 每天凌晨 3 点执行
  remark: '消息通知中心超期历史消息原子平移归档任务（每日一次）',
  category: 'platform-maintenance',
  priority: 3,
})
@Injectable()
export class MessageArchiveJobHandler implements AdminPluginJobHandler {
  readonly type = MESSAGE_ARCHIVE_JOB_CODE;
  private readonly logger = new Logger(MessageArchiveJobHandler.name);

  constructor(
    @Inject(MESSAGE_SCHEDULER_DATABASE_POOL) private readonly schedulerPool: pg.Pool,
  ) {
    if (!schedulerPool) {
      throw new Error('[MessageArchiveJobHandler] 必须注入专用调度连接池 MESSAGE_SCHEDULER_DATABASE_POOL');
    }
  }

  async execute(ctx?: AdminPluginJobExecutionContext): Promise<AdminPluginJobExecutionResult> {
    const retentionDays = 90;
    const batchSize = 1000;

    this.logger.log(`开始执行消息归档作业 retentionDays=${retentionDays}, batchSize=${batchSize}`);

    try {
      const res = await this.schedulerPool.query(
        `SELECT * FROM admin_fn_archive_expired_messages($1, $2);`,
        [retentionDays, batchSize],
      );

      const row = res.rows[0];
      const archivedMsgs = Number(row?.archived_messages_count || 0);
      const archivedRcpts = Number(row?.archived_recipients_count || 0);

      this.logger.log(
        `消息归档作业完成：归档消息 ${archivedMsgs} 条，归档收件人映射 ${archivedRcpts} 条`,
      );

      return {
        outcome: 'COMPLETED',
        reason: `成功归档 ${archivedMsgs} 条历史消息，${archivedRcpts} 条收件人映射`,
      };
    } catch (err: any) {
      this.logger.error(`消息归档作业执行失败: ${err?.message}`, err?.stack);
      throw err;
    }
  }
}
