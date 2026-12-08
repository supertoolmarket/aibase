import { Injectable, Logger } from '@nestjs/common';
import { PlatformJob } from '@supertoolmarket/pg-scheduler-nestjs';
import type {
  AdminPluginJobHandler,
  AdminPluginJobExecutionContext,
  AdminPluginJobExecutionResult,
} from '@supertoolmarket/admin-common';

@PlatformJob({
  code: 'sample-heartbeat',
  cronOrRepeat: '*/5 * * * *',
  remark: '样板心跳检测',
  category: 'platform-maintenance',
  priority: 2,
})
@Injectable()
export class SampleHeartbeatJobHandler implements AdminPluginJobHandler {
  public readonly type = 'sample-heartbeat';
  private readonly logger = new Logger(SampleHeartbeatJobHandler.name);
  public executionCount = 0;
  public afterExecuteCalled = false;

  async execute(ctx: AdminPluginJobExecutionContext): Promise<AdminPluginJobExecutionResult> {
    this.executionCount += 1;
    this.logger.log(`[SampleHeartbeatJobHandler] Executed sample heartbeat job. Execution count: ${this.executionCount}`);
    return { outcome: 'COMPLETED' };
  }

  async afterExecute(ctx: AdminPluginJobExecutionContext): Promise<void> {
    this.afterExecuteCalled = true;
    this.logger.log(`[SampleHeartbeatJobHandler] afterExecute callback executed successfully.`);
  }
}
