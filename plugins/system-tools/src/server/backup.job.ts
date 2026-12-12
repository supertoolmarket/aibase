import { Injectable } from '@nestjs/common';
import type { IJobHandler, JobExecutionContext } from '@supertoolmarket/pg-scheduler';
import { PlatformJob } from '@supertoolmarket/pg-scheduler-nestjs';
import { BackupService } from './backup.service.js';

@Injectable()
@PlatformJob({
  code: 'system-tools:instance-db-backup',
  cronOrRepeat: 'TZ=Asia/Shanghai 0 3 * * *',
  enabled: false,
  remark: '实例数据库定时备份（默认停用；需先配置 WebDAV 凭据后再启用，默认北京时间每日 03:00）',
  category: 'system-tools',
  priority: 2,
})
export class InstanceBackupJobHandler implements IJobHandler {
  readonly type = 'system-tools:instance-db-backup';

  constructor(private readonly backupService: BackupService) {}

  async execute(ctx: JobExecutionContext): Promise<void> {
    const isManual = Boolean((ctx.job?.handlerCfg as any)?.__manual);
    await this.backupService.runBackup({
      jobId: ctx.job?.id,
      triggerSource: isManual ? 'manual' : 'scheduled',
      signal: ctx.signal,
    });
  }
}
