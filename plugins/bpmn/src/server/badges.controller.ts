import { Controller, Get, Post, Param, Body, Query, Req, UseGuards, Optional } from '@nestjs/common';
import { ApprovalQueryService, DatabaseService, ProcessEngineService, TaskService } from '@stm/bpmn-engine';
import { BusinessException } from '@stm/admin-common';
import { TenantContextService } from '@stm/admin-core';
import { BpmnAuthGuard } from './guards/bpmn-auth.guard.js';
import { FormAttachmentService } from './form-attachment.service.js';

@Controller('bpmn')
@UseGuards(BpmnAuthGuard)
export class BadgesController {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly formAttachmentService: FormAttachmentService,
    @Optional() private readonly processEngine?: ProcessEngineService,
    @Optional() private readonly tenantContextService?: TenantContextService,
    @Optional() private readonly taskService?: TaskService,
    @Optional() private readonly approvalQuery?: ApprovalQueryService,
  ) {}

  private async runWithContext<T>(tenantId: string, fn: (client: any) => Promise<T>): Promise<T> {
    const activeTx = this.databaseService.currentTransaction();
    if (activeTx) {
      // 命中已有活动事务（如拦截器已建立的受控事务），直接复用当前物理连接句柄，杜绝单连接池或满池下连接饥饿与死锁 (Finding P1 #3)
      return fn(activeTx);
    }
    if (this.tenantContextService) {
      return this.tenantContextService.withPluginSecurityContext(tenantId, fn as any);
    }
    const pool = this.databaseService.rawPool;
    if (!pool) throw new Error('Database pool not available');
    return fn(pool);
  }

  @Get('badges')
  async getBadges(@Req() req: any) {
    return this.calculateBadges(req);
  }

  @Get('my-badges')
  async getMyBadges(@Req() req: any) {
    return this.calculateBadges(req);
  }

  @Get('timeline')
  async getTimeline(
    @Req() req: any,
    @Query('businessKey') businessKey?: string,
    @Query('instanceId') instanceId?: string,
  ) {
    const user = req.user;
    const tenantId = user?.tenantId;
    const memberId = user?.membershipId || user?.memberId || user?.userId;
    if (!tenantId || (!businessKey && !instanceId)) {
      return { instanceId: '', items: [] };
    }

    return this.runWithContext(tenantId, async (client) => {
      const instRes = await client.query(
        `SELECT id, proc_def_id, proc_def_key, business_key, business_status, start_time, end_time, duration_ms, start_user_id, delete_reason
         FROM bpm_hi_proc_inst
         WHERE tenant_id = $1 AND (business_key = $2 OR id = $3)
         ORDER BY start_time DESC LIMIT 1`,
        [tenantId, businessKey || '', instanceId || ''],
      );
      if (!instRes.rows.length) {
        return { instanceId: '', items: [] };
      }
      const inst = instRes.rows[0];

      // 权限校验：超管/平台特权/运维权限、或者发起人本人、或者在任务历史/候选人中参与过该流程
      const isPrivileged =
        user.isPlatformOperator ||
        user.isSuperAdmin ||
        user.permissions?.includes('*') ||
        user.permissions?.includes('bpmn:process:monitor');

      if (!isPrivileged && inst.start_user_id !== memberId) {
        const involvedRes = await client.query(
          `SELECT 1 FROM bpm_hi_task_inst WHERE proc_inst_id = $1 AND (assignee = $2 OR owner = $2)
           UNION
           SELECT 1 FROM bpm_hi_identitylink WHERE proc_inst_id = $1 AND user_id = $2
           LIMIT 1`,
          [inst.id, memberId],
        );
        if (!involvedRes.rows.length) {
          throw new BusinessException('FORBIDDEN', '无权查看该流程实例流转历史', 403);
        }
      }

      const taskRes = await client.query(
        `SELECT id, task_def_key, name, assignee, start_time, end_time, duration_ms, delete_reason
         FROM bpm_hi_task_inst
         WHERE proc_inst_id = $1 AND tenant_id = $2
         ORDER BY start_time ASC`,
        [inst.id, tenantId],
      );

      const commentRes = await client.query(
        `SELECT task_id, type, message, user_id, time
         FROM bpm_hi_comment
         WHERE proc_inst_id = $1 AND tenant_id = $2
         ORDER BY time ASC`,
        [inst.id, tenantId],
      ).catch(() => ({ rows: [] }));

      const commentsByTask = new Map<string, any[]>();
      for (const c of commentRes.rows) {
        const list = commentsByTask.get(c.task_id) || [];
        list.push(c);
        commentsByTask.set(c.task_id, list);
      }

      const items = taskRes.rows.map((t: any) => {
        const cList = commentsByTask.get(t.id) || [];
        const comment = cList.map((c: any) => c.message).join('; ') || undefined;
        return {
          id: t.id,
          taskDefKey: t.task_def_key,
          nodeName: t.name,
          assigneeName: t.assignee,
          status: t.end_time ? 'completed' : 'pending',
          action: t.end_time ? (t.delete_reason || '审核完成') : '待处理',
          comment,
          durationMs: t.duration_ms != null ? Number(t.duration_ms) : undefined,
          time: t.end_time || t.start_time,
        };
      });

      const businessStatus =
        inst.business_status ||
        (inst.end_time
          ? inst.delete_reason === 'withdrawn'
            ? 'WITHDRAWN'
            : inst.delete_reason
              ? 'REJECTED'
              : 'APPROVED'
          : 'RUNNING');

      return {
        instanceId: inst.id,
        procDefKey: inst.proc_def_key,
        businessKey: inst.business_key,
        businessStatus,
        status: inst.end_time ? (inst.delete_reason ? 'TERMINATED' : 'COMPLETED') : 'RUNNING',
        startTime: inst.start_time,
        endTime: inst.end_time,
        durationMs: inst.duration_ms != null ? Number(inst.duration_ms) : undefined,
        items,
      };
    });
  }

  @Post('tasks/:id/complete-with-attachments')
  async completeTaskWithAttachments(
    @Req() req: any,
    @Param('id') taskId: string,
    @Body() body: { attachmentIds?: string[]; variables?: Record<string, any> },
  ) {
    const user = req.user;
    const tenantId = user?.tenantId;
    const memberId = user?.membershipId || user?.memberId || user?.userId;

    if (!this.processEngine) {
      throw new BusinessException('ENGINE_NOT_AVAILABLE', '流程引擎核心服务未就绪，禁止执行任务办理', 503);
    }

    return this.formAttachmentService.submitWithAttachments({
      tenantId,
      taskId,
      attachmentIds: body?.attachmentIds,
      action: async (tx: any) => {
        // 1. 同一事务内加排他锁查询任务，避免并发转交或二次办理竞态 (Finding P1 #2)
        const res = await tx.query(
          `SELECT t.id, t.proc_inst_id, t.assignee, t.status
           FROM bpm_ru_task t
           WHERE t.id = $1 AND (t.tenant_id = $2 OR $2 = '')
           FOR UPDATE`,
          [taskId, tenantId],
        );
        if (!res.rows.length) {
          throw new BusinessException('NOT_FOUND', '任务不存在或已被处理', 404);
        }
        const t = res.rows[0];
        if (t.status !== 'CREATED' && t.status !== 'ASSIGNED') {
          throw new BusinessException('INVALID_TASK_STATE', '任务非待办状态，无法办理', 400);
        }

        // 2. 资格校验（未认领任务防越权与受托人校验，Finding P1 #2）
        if (t.assignee === memberId) {
          // 当前直接受托人，准许推进
        } else {
          // 任务已被他人独占，或者处于未认领状态（t.assignee 为空）
          if (t.assignee) {
            throw new BusinessException('FORBIDDEN', '任务已被其他经办人办理或签收，无法办理', 403);
          }
          const candidateCheck = await tx.query(
            `SELECT user_id FROM bpm_ru_identitylink WHERE task_id = $1 AND type = 'candidate'`,
            [taskId],
          );
          const candidateIds = candidateCheck.rows.map((r: any) => r.user_id);
          if (!candidateIds.includes(memberId)) {
            throw new BusinessException('FORBIDDEN', '您不是当前任务的受托人或候选人，无法办理', 403);
          }
          // 若为未认领任务，候选人办理前先行复用引擎 TaskService.claim() 执行权威认领 (Finding P1 #6)
          if (this.taskService) {
            await this.taskService.claim(taskId, memberId, { tenantId });
          } else {
            await tx.query(
              `UPDATE bpm_ru_task SET assignee = $1, status = 'ASSIGNED', claim_time = now() WHERE id = $2`,
              [memberId, taskId],
            );
          }
        }

        const authoritativeInstanceId = t.proc_inst_id;
        if (!authoritativeInstanceId) {
          throw new BusinessException('INVALID_TASK_STATE', '任务缺少权威流程实例关联，禁止提交', 400);
        }

        // 3. 调用引擎核心 completeTask：三参为瞬态变量 transientVariables（严格对齐 Flowable/Dabi 引擎契约）
        await this.processEngine!.completeTask(taskId, body?.variables || {}, {});

        return { success: true, taskId, instanceId: authoritativeInstanceId, variables: body?.variables };
      },
    });
  }

  @Post('process-instances/start-with-attachments')
  async startInstanceWithAttachments(
    @Req() req: any,
    @Body() body: { procDefKey: string; businessKey?: string; attachmentIds?: string[]; variables?: Record<string, any> },
  ) {
    const user = req.user;
    const tenantId = user?.tenantId;
    const memberId = user?.membershipId || user?.memberId || user?.userId;

    if (!this.processEngine) {
      throw new BusinessException('ENGINE_NOT_AVAILABLE', '流程引擎核心服务未就绪，禁止发起流程', 503);
    }

    return this.formAttachmentService.submitWithAttachments({
      tenantId,
      attachmentIds: body?.attachmentIds,
      action: async (_tx) => {
        const pi = await this.processEngine!.startProcess({
          procDefKey: body.procDefKey,
          businessKey: body.businessKey,
          variables: body.variables || {},
          tenantId,
          startUserId: memberId,
        });
        const instanceId = (pi as any)?.id || (pi as any)?.instanceId;
        if (!instanceId) {
          throw new BusinessException('ENGINE_START_FAILED', '流程引擎启动未生成有效实例 ID', 500);
        }
        return { success: true, instanceId, procDefKey: body.procDefKey, businessKey: body.businessKey };
      },
    });
  }

  private async calculateBadges(req: any) {
    const user = req.user;
    const tenantId = user?.tenantId;
    const memberId = user?.membershipId || user?.memberId || user?.userId;

    if (!tenantId || !memberId) {
      return { todoCount: 0, ccCount: 0 };
    }

    try {
      return await this.runWithContext(tenantId, async (client) => {
        let todoCount = 0;
        if (this.approvalQuery) {
          const todo = await this.approvalQuery.myTodoCount();
          todoCount = todo.count;
        } else {
          // 1. 降级兜底查询待办数：直接受托人为当前成员，或尚未被他人认领/认领已过期的候选任务
          const todoRes = await client.query(
            `SELECT COUNT(DISTINCT t.id)::int as count
             FROM bpm_ru_task t
             LEFT JOIN bpm_ru_identitylink l ON l.task_id = t.id AND l.type = 'candidate'
             WHERE (t.tenant_id = $1 OR $1 = '')
               AND t.status IN ('CREATED', 'ASSIGNED')
               AND (
                 t.assignee = $2
                 OR (
                   (t.assignee IS NULL OR (t.handling_mode = 'claim' AND t.claim_expires_at IS NOT NULL AND t.claim_expires_at <= now()))
                   AND l.user_id = $2
                 )
               )`,
            [tenantId, memberId],
          );
          todoCount = todoRes.rows[0]?.count || 0;
        }

        // 2. 查询未读抄送数 (对齐 bpm_cc: cc_to, read_flag, tenant_id)
        const ccRes = await client.query(
          `SELECT COUNT(*)::int as count
           FROM bpm_cc
           WHERE (tenant_id = $1 OR $1 = '')
             AND cc_to = $2
             AND read_flag = false`,
          [tenantId, memberId],
        );
        const ccCount = ccRes.rows[0]?.count || 0;

        return { todoCount, ccCount };
      });
    } catch (err: any) {
      console.warn('[BadgesController] calculateBadges query failed:', err?.message);
      return { todoCount: 0, ccCount: 0 };
    }
  }
}
