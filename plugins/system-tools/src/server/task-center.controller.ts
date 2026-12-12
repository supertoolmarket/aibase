import {
  Body,
  Controller,
  Get,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  AUDIT_SINK_SPI,
  BusinessException,
  type AuditSinkSPI,
} from '@supertoolmarket/admin-common';
import {
  JwtAuthGuard,
  PermissionGuard,
  InstanceOperatorGuard,
  RequirePermissions,
  type RequestContext,
} from '@supertoolmarket/admin-core';
import { PgSchedulerNestService } from '@supertoolmarket/pg-scheduler-nestjs';
import { BackupService } from './backup.service.js';
import { UpdateTaskDefinitionDto } from './dto/task-center.dto.js';

@UseGuards(JwtAuthGuard, InstanceOperatorGuard, PermissionGuard)
@Controller('task-center')
export class TaskCenterController {
  constructor(
    private readonly scheduler: PgSchedulerNestService,
    @Optional() private readonly backupService?: BackupService,
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
  ) {}

  private async getTaskDefAndValidate(code: string, options: { requireEnabled?: boolean } = {}) {
    const def = await this.scheduler.getDefinition(code);
    if (!def) {
      throw new BusinessException('NOT_FOUND', `任务定义不存在: ${code}`, 404);
    }
    const activeHandlerTypes = new Set(await this.scheduler.handlerTypes());
    const isMissing =
      !activeHandlerTypes.has(def.handlerType) ||
      Boolean((def as any).handler_cfg?.plugin_missing || (def as any).handlerCfg?.plugin_missing);
    if (isMissing) {
      throw new BusinessException('CONFLICT', '该任务所属插件当前未启用，无法执行操作', 409);
    }
    if (options.requireEnabled && !def.enabled) {
      throw new BusinessException('BAD_REQUEST', '该任务当前处于停用状态，无法执行操作', 400);
    }
    return { def, activeHandlerTypes };
  }

  @RequirePermissions('op:task-center:view')
  @Get('definitions')
  async listDefinitions() {
    const defs = await this.scheduler.listDefinitions();
    const activeHandlerTypes = new Set(await this.scheduler.handlerTypes());
    return defs.map((def: any) => {
      const isMissing =
        !activeHandlerTypes.has(def.handlerType) ||
        Boolean(def.handler_cfg?.plugin_missing || def.handlerCfg?.plugin_missing);
      return {
        ...def,
        pluginMissing: isMissing,
      };
    });
  }

  @RequirePermissions('op:task-center:view')
  @Get('definitions/:code')
  async getDefinition(@Param('code') code: string) {
    const def = await this.scheduler.getDefinition(code);
    if (!def) {
      throw new BusinessException('NOT_FOUND', `任务定义不存在: ${code}`, 404);
    }
    const activeHandlerTypes = new Set(await this.scheduler.handlerTypes());
    const isMissing =
      !activeHandlerTypes.has(def.handlerType) ||
      Boolean((def as any).handler_cfg?.plugin_missing || (def as any).handlerCfg?.plugin_missing);
    return {
      ...def,
      pluginMissing: isMissing,
    };
  }

  @RequirePermissions('op:task-center:manage')
  @Patch('definitions/:code')
  async updateDefinition(
    @Param('code') code: string,
    @Body() dto: UpdateTaskDefinitionDto,
    @Req() req: { user?: RequestContext; ip?: string },
  ) {
    const { def: prevDef } = await this.getTaskDefAndValidate(code);

    let updated;
    try {
      updated = await this.scheduler.updateDefinition(code, dto);
    } catch (err: any) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }
    if (!updated) {
      throw new BusinessException('NOT_FOUND', `任务定义不存在: ${code}`, 404);
    }

    if (code === 'system-tools:instance-db-backup' && this.backupService) {
      try {
        await this.backupService.syncFromTaskCenter(updated.enabled, updated.cronOrRepeat);
      } catch (err) {
        let rolledBack = false;
        try {
          const restored = await this.scheduler.updateDefinition(code, {
            enabled: prevDef.enabled,
            cronOrRepeat: prevDef.cronOrRepeat,
          });
          rolledBack = Boolean(restored);
        } catch {
          rolledBack = false;
        }
        const note = rolledBack
          ? '任务定义已回滚一致'
          : '任务定义自动回滚失败，请人工核对任务中心与备份设置';
        throw new BusinessException(
          'INTERNAL_SERVER_ERROR',
          `同步备份配置失败 (${note}): ${(err as Error).message}`,
          500,
        );
      }
    }

    void this.auditSink
      ?.logOperation({
        action: 'TASK_CENTER_UPDATE',
        targetType: 'task_def',
        targetId: code,
        status: 'SUCCESS',
        details: { patch: dto },
        ctx: {
          tenantId: req.user?.tenantId,
          actorId: req.user?.accountId,
          actorAccount: req.user?.accountId,
          clientIp: req.ip,
        },
      })
      .catch(() => {});

    return updated;
  }

  @RequirePermissions('op:task-center:manage')
  @Post('definitions/:code/reset')
  async resetDefinition(
    @Param('code') code: string,
    @Req() req: { user?: RequestContext; ip?: string },
  ) {
    const { def: prevDef } = await this.getTaskDefAndValidate(code);
    let updated;
    try {
      updated = await this.scheduler.resetDefinition(code);
    } catch (err: any) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }
    if (!updated) {
      throw new BusinessException('NOT_FOUND', `任务定义不存在: ${code}`, 404);
    }

    if (code === 'system-tools:instance-db-backup' && this.backupService) {
      try {
        await this.backupService.syncFromTaskCenter(updated.enabled, updated.cronOrRepeat);
      } catch (err) {
        let rolledBack = false;
        try {
          const restored = await this.scheduler.updateDefinition(code, {
            enabled: prevDef.enabled,
            cronOrRepeat: prevDef.cronOrRepeat,
          });
          rolledBack = Boolean(restored);
        } catch {
          rolledBack = false;
        }
        const note = rolledBack
          ? '任务定义已回滚一致'
          : '任务定义自动回滚失败，请人工核对任务中心与备份设置';
        throw new BusinessException(
          'INTERNAL_SERVER_ERROR',
          `同步备份配置失败 (${note}): ${(err as Error).message}`,
          500,
        );
      }
    }

    void this.auditSink
      ?.logOperation({
        action: 'TASK_CENTER_RESET',
        targetType: 'task_def',
        targetId: code,
        status: 'SUCCESS',
        details: { code },
        ctx: {
          tenantId: req.user?.tenantId,
          actorId: req.user?.accountId,
          actorAccount: req.user?.accountId,
          clientIp: req.ip,
        },
      })
      .catch(() => {});

    return updated;
  }

  @RequirePermissions('op:task-center:manage')
  @Post('definitions/:code/run')
  async runNow(
    @Param('code') code: string,
    @Req() req: { user?: RequestContext; ip?: string },
  ) {
    await this.getTaskDefAndValidate(code, { requireEnabled: true });

    let result;
    try {
      result = await this.scheduler.runNow(code);
    } catch (err: any) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }

    void this.auditSink
      ?.logOperation({
        action: 'TASK_CENTER_RUN_NOW',
        targetType: 'task_def',
        targetId: code,
        status: 'SUCCESS',
        details: { result },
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

  @RequirePermissions('op:task-center:view')
  @Get('handler-types')
  async handlerTypes() {
    return this.scheduler.handlerTypes();
  }

  @RequirePermissions('op:task-center:view')
  @Get('monitor')
  async monitor() {
    const m = this.scheduler.monitor();
    const [running, deadletter, ready, nodes] = await Promise.all([
      m.runningJobs(),
      m.deadletter(),
      m.readyCount(),
      m.nodes(),
    ]);
    const mappedDeadletter = deadletter.map((d: any) => ({
      ...d,
      errorMessage: d.errorMsg || d.errorMessage || null,
      failedAt: d.createdAt || d.failedAt || null,
    }));
    return { running, deadletter: mappedDeadletter, ready, nodes };
  }

  @RequirePermissions('op:task-center:manage')
  @Post('deadletter/:id/reprocess')
  async reprocessDeadletter(
    @Param('id') id: string,
    @Req() req: { user?: RequestContext; ip?: string },
  ) {
    const m = this.scheduler.monitor();
    const deadletters = await m.deadletter();
    const target = deadletters.find((d: any) => d.id === id);
    if (!target) {
      throw new BusinessException('NOT_FOUND', `死信作业不存在: ${id}`, 404);
    }
    const activeHandlerTypes = new Set(await this.scheduler.handlerTypes());
    if (!activeHandlerTypes.has(target.handlerType)) {
      throw new BusinessException(
        'CONFLICT',
        '该死信作业所属处理器未注册或插件未启用，无法重投补跑',
        409,
      );
    }
    const taskCode = (target.handlerCfg as any)?.__taskCode;
    if (taskCode) {
      const def = await this.scheduler.getDefinition(taskCode);
      if (def) {
        const isMissing =
          !activeHandlerTypes.has(def.handlerType) ||
          Boolean((def as any).handler_cfg?.plugin_missing || (def as any).handlerCfg?.plugin_missing);
        if (isMissing) {
          throw new BusinessException(
            'CONFLICT',
            '该死信作业关联的任务所属插件当前未启用，无法重投补跑',
            409,
          );
        }
        if (!def.enabled) {
          throw new BusinessException(
            'BAD_REQUEST',
            '该死信作业关联的任务当前处于停用状态，无法重投补跑',
            400,
          );
        }
      }
    }

    try {
      await this.scheduler.reprocessDeadletter(id);
    } catch (err: any) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }

    void this.auditSink
      ?.logOperation({
        action: 'TASK_CENTER_DEADLETTER_REPROCESS',
        targetType: 'deadletter_job',
        targetId: id,
        status: 'SUCCESS',
        details: { id },
        ctx: {
          tenantId: req.user?.tenantId,
          actorId: req.user?.accountId,
          actorAccount: req.user?.accountId,
          clientIp: req.ip,
        },
      })
      .catch(() => {});

    return { ok: true };
  }
}
