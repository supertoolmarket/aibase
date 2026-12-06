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
} from '@stm/admin-common';
import {
  JwtAuthGuard,
  PermissionGuard,
  PlatformOperatorGuard,
  RequirePermissions,
  type RequestContext,
} from '@stm/admin-core';
import { PgSchedulerNestService } from '@stm/pg-scheduler-nestjs';
import { UpdateTaskDefinitionDto } from './dto/task-center.dto.js';

/**
 * 任务中心（平台运维面，仅面向平台管理员与平台运营官）。
 * 平台任务：装配层 @PlatformJob / 插件 jobs 声明，频率/启停在线可调、上次结果可见、可补跑。
 * 流程作业：归属于 BPMN 流程作业域，由 BPMN「流程作业」独立管理。
 * 逻辑由微内核 PlatformSchedulerModule 导出的 PgSchedulerNestService 承担，仅访问平台调度域（admin_sch_*）。
 */
@UseGuards(JwtAuthGuard, PlatformOperatorGuard, PermissionGuard)
@Controller('task-center')
export class TaskCenterController {
  constructor(
    private readonly scheduler: PgSchedulerNestService,
    @Optional() @Inject(AUDIT_SINK_SPI) private readonly auditSink?: AuditSinkSPI,
  ) {}

  /** 统一任务校验助手：校验任务存在性、所属插件启用状态与启停状态 */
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

  /** 平台任务定义列表（含上次结果/下次执行/来源与插件缺失标记）。 */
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

  /** 单任务详情（含下次执行预览与插件缺失标记）。 */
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

  /** 在线调整频率/启停/备注/优先级（不发版即时生效）。 */
  @RequirePermissions('op:task-center:manage')
  @Patch('definitions/:code')
  async updateDefinition(
    @Param('code') code: string,
    @Body() dto: UpdateTaskDefinitionDto,
    @Req() req: { user?: RequestContext; ip?: string },
  ) {
    await this.getTaskDefAndValidate(code);

    let updated;
    try {
      updated = await this.scheduler.updateDefinition(code, dto);
    } catch (err: any) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }
    if (!updated) {
      throw new BusinessException('NOT_FOUND', `任务定义不存在: ${code}`, 404);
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

  /** 恢复默认频率。 */
  @RequirePermissions('op:task-center:manage')
  @Post('definitions/:code/reset')
  async resetDefinition(
    @Param('code') code: string,
    @Req() req: { user?: RequestContext; ip?: string },
  ) {
    await this.getTaskDefAndValidate(code);
    let updated;
    try {
      updated = await this.scheduler.resetDefinition(code);
    } catch (err: any) {
      throw new BusinessException('BAD_REQUEST', (err as Error).message, 400);
    }
    if (!updated) {
      throw new BusinessException('NOT_FOUND', `任务定义不存在: ${code}`, 404);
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

  /** 立即补跑一次。若所属插件未启用或任务处于停用状态，显式阻断。 */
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

  /** 已注册的平台任务 handler 类型清单。 */
  @RequirePermissions('op:task-center:view')
  @Get('handler-types')
  async handlerTypes() {
    return this.scheduler.handlerTypes();
  }

  /** 平台调度域监控面（运行中/死信/就绪数/活跃节点）。 */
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

  /** 死信重入（补跑失败任务）。 */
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
