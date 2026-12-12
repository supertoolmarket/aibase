import {
  Body,
  Controller,
  Get,
  Inject,
  Optional,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AUDIT_SINK_SPI, BusinessException, type AuditSinkSPI } from '@supertoolmarket/admin-common';
import {
  InstanceOperatorGuard,
  JwtAuthGuard,
  PermissionGuard,
  RequirePermissions,
  type RequestContext,
} from '@supertoolmarket/admin-core';
import { PgSchedulerNestService } from '@supertoolmarket/pg-scheduler-nestjs';
import { BackupService } from './backup.service.js';
import { SaveBackupConfigDto, TestBackupConnectionDto } from './dto/backup.dto.js';

@UseGuards(JwtAuthGuard, InstanceOperatorGuard, PermissionGuard)
@Controller('system-tools/backup')
export class BackupController {
  constructor(
    private readonly backupService: BackupService,
    @Optional() private readonly scheduler?: PgSchedulerNestService,
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
  ) {}

  @RequirePermissions('op:backup:view')
  @Get('config')
  async getConfig() {
    return this.backupService.getConfig();
  }

  @RequirePermissions('op:backup:manage')
  @Put('config')
  async saveConfig(@Body() dto: SaveBackupConfigDto, @Req() req: { user?: RequestContext; ip?: string }) {
    const actorId = req.user?.accountId || 'unknown';
    const result = await this.backupService.saveConfig(dto, actorId);
    void this.auditSink
      ?.logOperation({
        action: 'INSTANCE_BACKUP_CONFIG_UPDATE',
        targetType: 'backup_config',
        targetId: result.instanceKey,
        status: 'SUCCESS',
        details: {
          enabled: result.enabled,
          dailyTime: result.dailyTime,
          remoteSyncEnabled: result.remoteSyncEnabled,
          webdavUrl: result.webdavUrl,
          remoteDir: result.remoteDir,
          username: result.username,
          retentionDays: result.retentionDays,
          passwordUpdated: Boolean(dto.password?.trim()),
        },
        ctx: {
          tenantId: req.user?.tenantId,
          actorId: req.user?.accountId,
          actorAccount: req.user?.accountId,
          clientIp: req.ip,
        },
      })
      .catch(() => {});
    return result;
  }

  @RequirePermissions('op:backup:manage')
  @Post('test-connection')
  async testConnection(@Body() dto: TestBackupConnectionDto) {
    return this.backupService.testConnection(dto);
  }

  @RequirePermissions('op:backup:view')
  @Get('records')
  async listRecords(@Query('limit') limit?: string) {
    return this.backupService.listRecords(limit ? Number(limit) : 30);
  }

  @RequirePermissions('op:backup:manage')
  @Post('run')
  async runNow(@Req() req: { user?: RequestContext; ip?: string }) {
    try {
      if (this.scheduler) {
        const { jobId } = await this.scheduler.runNow('system-tools:instance-db-backup');
        void this.auditSink
          ?.logOperation({
            action: 'INSTANCE_BACKUP_RUN_MANUAL',
            targetType: 'backup_job',
            targetId: jobId,
            status: 'SUCCESS',
            details: { jobId, taskCode: 'system-tools:instance-db-backup' },
            ctx: {
              tenantId: req.user?.tenantId,
              actorId: req.user?.accountId,
              actorAccount: req.user?.accountId,
              clientIp: req.ip,
            },
          })
          .catch(() => {});
        return { queued: true, jobId };
      }

      const record = await this.backupService.runBackup({ triggerSource: 'manual' });
      return { queued: false, jobId: record.jobId, record };
    } catch (err) {
      throw new BusinessException('INTERNAL_SERVER_ERROR', (err as Error).message, 500);
    }
  }

  @RequirePermissions('op:backup:view')
  @Get('restore-guide')
  getRestoreGuide() {
    return this.backupService.getRestoreGuide();
  }
}
