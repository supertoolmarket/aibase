import { Inject, Injectable, Optional } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { TenantContextService } from '@stm/admin-core';
import {
  BusinessException,
  ErrorCode,
  type ReconcileVerdict,
  type ToolExecutionContext,
} from '@stm/ai-agent-core';
import { runCancellablePgQuery, throwIfToolAborted } from './abort-aware-query.js';
import type { TodoQueryInput, TodoQueryOutput } from './todo-query.tool.js';
import type { TodoOverviewInput, TodoOverviewOutput } from './todo-overview.tool.js';
import type { ApprovalDetailInput, ApprovalDetailOutput } from './approval-detail.tool.js';

export interface BpmnEngineServicesBundle {
  approvalQueries?: any;
  historyService?: any;
  taskService?: any;
  database?: any;
  approverResolver?: any;
  approvalTaskService?: any;
  engineRlsAls?: { run: <T>(store: { tenantId: string }, fn: () => Promise<T>) => Promise<T> };
  engineSchema?: any;
}

function buildTenantScopedIdFilter(
  idColumn: unknown,
  idValue: string,
  tenantColumn: unknown,
  tenantId: string,
): any {
  return and(
    eq(idColumn as Parameters<typeof eq>[0], idValue),
    eq(tenantColumn as Parameters<typeof eq>[0], tenantId),
  );
}

/**
 * BPMN 领域取消感知与安全查询门面 (ApprovalCancellableQueryFacade)
 * 负责以可选方式桥接 @stm/admin-plugin-bpmn 与 @stm/bpmn-engine-nest 服务。
 */
@Injectable()
export class ApprovalCancellableQueryFacade {
  private approvalQueries?: any;
  private historyService?: any;
  private taskService?: any;
  private database?: any;
  private approverResolver?: any;
  private approvalTaskService?: any;
  private engineRlsAls?: BpmnEngineServicesBundle['engineRlsAls'];
  private engineSchema?: any;

  constructor(
    @Optional()
    @Inject(TenantContextService)
    private readonly tenantContextService?: TenantContextService,
  ) {}

  configureServices(bundle: BpmnEngineServicesBundle): void {
    this.approvalQueries = bundle.approvalQueries;
    this.historyService = bundle.historyService;
    this.taskService = bundle.taskService;
    this.database = bundle.database;
    this.approverResolver = bundle.approverResolver;
    this.approvalTaskService = bundle.approvalTaskService;
    this.engineRlsAls = bundle.engineRlsAls;
    this.engineSchema = bundle.engineSchema;
  }

  private assertBpmnAvailable(): void {
    if (!this.approvalQueries || !this.historyService || !this.taskService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'BPMN plugin is not enabled or engine services are unavailable',
      );
    }
  }

  async runInCancellableContext<T>(
    ctx: ToolExecutionContext,
    fn: () => Promise<T>,
  ): Promise<T> {
    throwIfToolAborted(ctx.abortSignal);
    const runWithRls = async () => {
      if (
        this.tenantContextService &&
        this.database &&
        typeof this.database.runWithExternalTransaction === 'function'
      ) {
        return this.tenantContextService.withPluginSecurityContext(ctx.tenantId!, async (safeClient) => {
          return this.database.runWithExternalTransaction(safeClient, async () => {
            throwIfToolAborted(ctx.abortSignal);
            return fn();
          });
        });
      }

      const rawPool = this.database?.rawPool;
      if (!rawPool || !this.engineSchema || typeof this.database?.runInTransactionContext !== 'function') {
        return fn();
      }
      return runCancellablePgQuery(
        {
          rawPool,
          cancelPool: this.database?.cancelPool,
          abortSignal: ctx.abortSignal,
        },
        async (client) => {
          const tx = drizzle(client, { schema: this.engineSchema });
          (tx as any)._isTransaction = true;
          (tx as any).transaction = (innerFn: any) => innerFn(tx);
          return this.database.runInTransactionContext(tx, async () => fn());
        },
      );
    };

    if (this.engineRlsAls && ctx.tenantId) {
      return this.engineRlsAls.run({ tenantId: ctx.tenantId }, runWithRls);
    }
    return runWithRls();
  }

  async safeTodoOverview(
    args: TodoOverviewInput,
    ctx: ToolExecutionContext,
  ): Promise<TodoOverviewOutput> {
    this.assertBpmnAvailable();
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const res = await this.approvalQueries.myTodo({
        page: '1',
        pageSize: '1',
        lang: args.lang || ctx.locale,
      });

      const total = res.total || 0;
      const metrics = res.metrics
        ? {
            total: Number(res.metrics.total || 0),
            tasks: Number(res.metrics.tasks || 0),
            resubmit: Number(res.metrics.resubmit || 0),
          }
        : { total, tasks: total, resubmit: 0 };

      const categories = (res.categories || []).map((c: any) => ({
        key: String(c.key || ''),
        name: String(c.name || c.key || '其他'),
        count: Number(c.count || 0),
      }));

      const categorySummary =
        categories.length > 0
          ? categories.map((c: any) => `${c.name}: ${c.count}项`).join('、')
          : '暂无分类';
      const summaryText = `当前共有 ${total} 项待办（其中待审批任务 ${metrics.tasks} 项，退回待修改申请 ${metrics.resubmit} 项）。分类分布情况：${categorySummary}。可使用 todo_query 按分类或类型进行针对性筛选。`;

      return {
        total,
        metrics,
        categories,
        summaryText,
      };
    });
  }

  async safeMyTodo(
    args: TodoQueryInput,
    ctx: ToolExecutionContext,
  ): Promise<TodoQueryOutput> {
    this.assertBpmnAvailable();
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const res = await this.approvalQueries.myTodo({
        page: String(args.page),
        pageSize: String(args.pageSize),
        keyword: args.keyword,
        category: args.category,
        todoKind: args.todoKind,
        lang: args.lang || ctx.locale,
      });

      return {
        total: res.total || 0,
        page: args.page,
        pageSize: args.pageSize,
        metrics: res.metrics
          ? {
              total: Number(res.metrics.total || 0),
              tasks: Number(res.metrics.tasks || 0),
              resubmit: Number(res.metrics.resubmit || 0),
            }
          : undefined,
        categories: res.categories
          ? res.categories.map((c: any) => ({
              key: String(c.key || ''),
              name: String(c.name || c.key || '其他'),
              count: Number(c.count || 0),
            }))
          : undefined,
        items: (res.items || []).map((t: any) => {
          const todoKind: 'task' | 'resubmit' = t.todoKind === 'resubmit' ? 'resubmit' : 'task';
          const processInstanceId = String(
            t.instId || t.procInstId || t.instanceId || (todoKind === 'resubmit' ? t.id : '') || '',
          );
          if (args.compact) {
            return {
              todoKind,
              ...(todoKind === 'task' && t.id ? { taskId: String(t.id) } : {}),
              processInstanceId,
              processTitle: t.instName || t.title || t.procDefName || t.docTitle || '审批申请单',
              starterName: t.applicantName || '系统用户',
              category: t.category || t.categoryCode || undefined,
            };
          }
          return {
            todoKind,
            ...(todoKind === 'task' && t.id ? { taskId: String(t.id) } : {}),
            taskName:
              t.name ||
              t.currentNode ||
              t.taskDefKey ||
              (todoKind === 'resubmit' ? '发起节点（修改）' : '待审批节点'),
            processInstanceId,
            processTitle: t.instName || t.title || t.procDefName || t.docTitle || '审批申请单',
            starterName: t.applicantName || '系统用户',
            category: t.category || t.categoryCode || undefined,
            createTime: t.createTime
              ? new Date(t.createTime).toISOString()
              : new Date().toISOString(),
            priority:
              t.priority !== undefined && t.priority !== null ? String(t.priority) : undefined,
          };
        }),
      };
    });
  }

  async resolveApplicationDetailTarget(
    args: { taskId?: string; processInstanceId?: string },
    tenantId: string,
    abortSignal?: AbortSignal,
  ): Promise<string> {
    throwIfToolAborted(abortSignal);
    const db = (this.database?.dbInTransaction?.() ?? this.database?.db) as any;
    const bpmRuTask = this.engineSchema?.bpmRuTask;
    const bpmHiProcInst = this.engineSchema?.bpmHiProcInst;

    if (!db || !bpmRuTask || !bpmHiProcInst) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'DatabaseService or BPMN schema unavailable for target resolution',
      );
    }

    if (args.taskId) {
      const rows: Array<{ id: string; procInstId: string | null }> = await db
        .select({ id: bpmRuTask.id, procInstId: bpmRuTask.procInstId })
        .from(bpmRuTask)
        .where(
          buildTenantScopedIdFilter(
            bpmRuTask.id,
            args.taskId,
            bpmRuTask.tenantId,
            tenantId,
          ),
        )
        .limit(1);
      const taskRow = rows?.[0];

      if (!taskRow || !taskRow.procInstId) {
        const instRows: Array<{ id: string }> = await db
          .select({ id: bpmHiProcInst.id })
          .from(bpmHiProcInst)
          .where(
            buildTenantScopedIdFilter(
              bpmHiProcInst.id,
              args.taskId,
              bpmHiProcInst.tenantId,
              tenantId,
            ),
          )
          .limit(1);
        if (instRows?.[0]?.id) {
          return instRows[0].id;
        }
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `Task [${args.taskId}] not found in current tenant.`,
        );
      }
      return taskRow.procInstId;
    }

    const rows: Array<{ id: string }> = await db
      .select({ id: bpmHiProcInst.id })
      .from(bpmHiProcInst)
      .where(
        buildTenantScopedIdFilter(
          bpmHiProcInst.id,
          args.processInstanceId!,
          bpmHiProcInst.tenantId,
          tenantId,
        ),
      )
      .limit(1);
    if (!rows?.[0]) {
      throw new BusinessException(
        ErrorCode.NOT_FOUND,
        `Approval instance [${args.processInstanceId}] not found in current tenant.`,
      );
    }
    return args.processInstanceId!;
  }

  async safeApplicationDetail(
    args: ApprovalDetailInput,
    ctx: ToolExecutionContext,
  ): Promise<ApprovalDetailOutput> {
    this.assertBpmnAvailable();
    const actorId = this.resolveActorMemberId(ctx);
    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      const targetInstId = await this.resolveApplicationDetailTarget(
        args,
        ctx.tenantId!,
        ctx.abortSignal,
      );

      throwIfToolAborted(ctx.abortSignal);
      const detail = await this.approvalQueries.applicationDetail(targetInstId);
      if (!detail || !detail.instance) {
        throw new BusinessException(
          ErrorCode.NOT_FOUND,
          `Approval instance [${targetInstId}] not found.`,
        );
      }

      const inst = detail.instance as any;
      throwIfToolAborted(ctx.abortSignal);

      const isApplicant = inst.startUserId === actorId;
      const isHistoricApprover = (detail.comments || []).some(
        (c: any) => c.approverId === actorId || c.userId === actorId,
      );

      let isCurrentParticipant = false;
      if (!isApplicant && !isHistoricApprover && actorId) {
        const activeTasks = await this.taskService.findTasks({
          procInstId: targetInstId,
          tenantId: ctx.tenantId,
          includeCandidates: true,
        });
        for (const t of activeTasks || []) {
          if (t.assignee === actorId) {
            isCurrentParticipant = true;
            break;
          }
          if (Array.isArray(t.candidates) && t.candidates.includes(actorId)) {
            isCurrentParticipant = true;
            break;
          }
          if (
            Array.isArray(t.candidateGroups) &&
            this.approverResolver &&
            typeof this.approverResolver.resolveGroupMembers === 'function'
          ) {
            for (const groupId of t.candidateGroups) {
              const members = await this.approverResolver.resolveGroupMembers(groupId, ctx.tenantId!);
              if (Array.isArray(members) && members.includes(actorId)) {
                isCurrentParticipant = true;
                break;
              }
            }
          }
          if (isCurrentParticipant) break;
        }
      }

      if (!isApplicant && !isHistoricApprover && !isCurrentParticipant) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          'You do not have permission to view this approval instance.',
        );
      }

      throwIfToolAborted(ctx.abortSignal);
      const varRows = await this.historyService.getHistoricVariableInstances(
        targetInstId,
        ctx.tenantId,
      );
      const formData: Record<string, any> = {};
      for (const v of varRows || []) {
        if (v.name && !v.name.startsWith('_')) {
          formData[v.name] = (v as any).value ?? v.textValue ?? v.longValue ?? v.doubleValue;
        }
      }

      throwIfToolAborted(ctx.abortSignal);
      let starterName: string | undefined;
      if (
        inst.startUserId &&
        this.approverResolver &&
        typeof this.approverResolver.resolveUserNames === 'function'
      ) {
        try {
          const names = await this.approverResolver.resolveUserNames([inst.startUserId], ctx.tenantId);
          starterName = names?.[inst.startUserId];
        } catch {
          starterName = undefined;
        }
      }

      return {
        processInstanceId: String(inst.id || targetInstId),
        processDefinitionKey: inst.procDefKey || undefined,
        title: inst.name || '审批工单详情',
        starter: {
          userId: inst.startUserId || 'unknown',
          userName: starterName || inst.startUserId || '申请人',
        },
        status: inst.businessStatus || inst.status || 'RUNNING',
        formData,
        timeline: (detail.comments || []).map((c: any) => ({
          activityName: c.nodeName || '审批节点',
          assigneeName: c.approverName || c.userName || '审批人',
          action: c.action || '审批',
          comment: c.comment || c.message || '',
          finishTime: c.createdAt ? new Date(c.createdAt).toISOString() : undefined,
        })),
      };
    });
  }

  private resolveActorMemberId(ctx: ToolExecutionContext): string | undefined {
    return (
      (ctx.extra?.rawContext?.user?.membershipId as string | undefined) ||
      ctx.userId
    );
  }

  async safeTransferTask(
    args: { taskId: string; targetUserId: string; reason?: string },
    ctx: ToolExecutionContext,
  ): Promise<{
    success: boolean;
    taskId: string;
    targetUserId: string;
    reason?: string;
    idempotencyKey?: string;
  }> {
    throwIfToolAborted(ctx.abortSignal);
    if (process.env.BPMN_READONLY_MODE === 'true') {
      throw new BusinessException(
        ErrorCode.AI_TOOL_EXECUTION_FAILED,
        'BPMN 处于只读验证模式，禁止转交审批任务',
      );
    }
    const actorId = this.resolveActorMemberId(ctx);
    if (!ctx.tenantId || !actorId) {
      throw new BusinessException(
        ErrorCode.AI_PERMISSION_DENIED,
        'Execution context requires tenantId and member identity',
      );
    }
    if (!this.approvalTaskService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'ApprovalTaskService is not available in BPMN plugin context',
      );
    }

    return this.runInCancellableContext(ctx, async () => {
      throwIfToolAborted(ctx.abortSignal);
      let resolvedAssignee = args.targetUserId;
      if (
        this.approverResolver &&
        typeof this.approverResolver.resolveUserId === 'function'
      ) {
        const validMemberId = await this.approverResolver.resolveUserId(
          args.targetUserId,
          ctx.tenantId,
        );
        if (!validMemberId) {
          throw new BusinessException(
            ErrorCode.AI_PERMISSION_DENIED,
            `Target user [${args.targetUserId}] is not a valid member in current tenant`,
          );
        }
        resolvedAssignee = validMemberId;
      }
      if (resolvedAssignee === actorId) {
        throw new BusinessException(
          ErrorCode.AI_TOOL_VALIDATION_FAILED,
          'Cannot transfer approval task to yourself',
        );
      }

      const result = await this.approvalTaskService.act(args.taskId, {
        action: 'transfer',
        assignee: resolvedAssignee,
        comment: args.reason,
        requestKey: ctx.idempotencyKey,
      });
      return {
        success: Boolean((result as any)?.ok ?? true),
        taskId: args.taskId,
        targetUserId: resolvedAssignee,
        reason: args.reason,
        idempotencyKey: ctx.idempotencyKey,
      };
    });
  }

  async reconcileTransferTask(
    ctx: ToolExecutionContext,
    idempotencyKey: string,
    args: Record<string, any>,
  ): Promise<{
    verdict: ReconcileVerdict;
    output?: any;
    error?: any;
  }> {
    try {
      const actorId = this.resolveActorMemberId(ctx);
      const bpmApprovalCommand = this.engineSchema?.bpmApprovalCommand;
      if (!ctx.tenantId || !actorId || !this.database || !bpmApprovalCommand) {
        return {
          verdict: 'UNKNOWN',
          error: 'DatabaseService or tenant context unavailable for reconciliation',
        };
      }

      return await this.runInCancellableContext(
        { ...ctx, userId: actorId },
        async () => {
          const db = (this.database.dbInTransaction?.() ?? this.database.db) as any;
          if (!db || typeof db.select !== 'function') {
            return {
              verdict: 'UNKNOWN',
              error: 'Database handle unavailable for reconciliation',
            };
          }
          const keyFilter = buildTenantScopedIdFilter(
            bpmApprovalCommand.requestKey,
            idempotencyKey,
            bpmApprovalCommand.tenantId,
            ctx.tenantId!,
          );
          const actorFilter = eq(
            bpmApprovalCommand.actorId as unknown as Parameters<typeof eq>[0],
            actorId,
          );
          const rows = await db
            .select()
            .from(bpmApprovalCommand)
            .where(and(keyFilter, actorFilter))
            .limit(1);

          const row = rows?.[0];
          if (row && row.result != null) {
            let parsedResult: Record<string, any> = {};
            try {
              parsedResult = JSON.parse(row.result);
            } catch {
              parsedResult = {};
            }
            return {
              verdict: 'CONFIRMED_EXECUTED',
              output: {
                success: Boolean(parsedResult.ok ?? true),
                taskId: args.taskId,
                targetUserId: args.targetUserId,
                reason: args.reason,
                idempotencyKey,
              },
            };
          }
          return { verdict: 'CONFIRMED_NOT_EXECUTED' };
        },
      );
    } catch (err: any) {
      return {
        verdict: 'UNKNOWN',
        error: err?.message || String(err),
      };
    }
  }
}
