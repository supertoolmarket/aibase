import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  BusinessException,
  ErrorCode,
  TaskStatus,
  newAiInterventionId,
  type AiFallbackProvider,
  type AiStorageRequestContext,
  type CreateInterventionTicketInput,
  type InterventionCompletedStepSnapshot,
  type InterventionNotificationPayload,
  type InterventionTicketRecord,
  type InterventionTicketStatus,
  type StorageTransactionContext,
} from '@supertoolmarket/ai-agent-core';
import { sanitizeAiAuditSnapshot } from '../../audit/ai-audit-sanitizer';
import {
  AI_EXTERNAL_NOTIFICATION_CHANNEL_TOKEN,
  type AiExternalNotificationChannel,
} from '@supertoolmarket/ai-agent-core';
import {
  AI_TENANT_DB_EXECUTOR_TOKEN,
  type AiTenantDatabaseExecutor,
  resolveCurrentSecurityContext,
  runWithTenantExecutor,
  createInlineTxContext,
} from './tenant-db-executor';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  aiAgentDrizzleSchema,
  aiInterventionTickets,
  aiStepLedgers,
} from './ai-agent.schema';
import { PostgresAiAuditAdapter } from './postgres-ai-audit.service';
import { resolveActorDisplayNames } from './member-name-resolver';

function toIsoString(val?: Date | string | null): string {
  return val ? new Date(val).toISOString() : new Date().toISOString();
}

function toOptionalIsoString(val?: Date | string | null): string | null {
  return val ? new Date(val).toISOString() : null;
}

function mapTicketRow(row: typeof aiInterventionTickets.$inferSelect): InterventionTicketRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    taskRunId: row.taskRunId,
    sessionId: row.sessionId,
    memberId: row.memberId,
    failedStepIndex: row.failedStepIndex,
    failedToolName: row.failedToolName,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    completedStepsSummary: Array.isArray(row.completedStepsSummary)
      ? (row.completedStepsSummary as InterventionCompletedStepSnapshot[])
      : [],
    completedStepsCount: row.completedStepsCount,
    recoveryContext: (row.recoveryContext as Record<string, any> | null) ?? null,
    status: row.status as InterventionTicketStatus,
    handlerMemberId: row.handlerMemberId,
    resolutionNote: row.resolutionNote,
    handledAt: toOptionalIsoString(row.handledAt),
    createdAt: toIsoString(row.createdAt),
    updatedAt: toIsoString(row.updatedAt),
  };
}

@Injectable()
export class PostgresAiFallbackAdapter implements AiFallbackProvider {
  private readonly logger = new Logger(PostgresAiFallbackAdapter.name);

  constructor(
    @Optional()
    @Inject(AI_TENANT_DB_EXECUTOR_TOKEN)
    private readonly tenantContextService?: AiTenantDatabaseExecutor,
    @Optional()
    @Inject(AI_EXTERNAL_NOTIFICATION_CHANNEL_TOKEN)
    private readonly notificationChannel?: AiExternalNotificationChannel,
    @Optional()
    private readonly aiAuditAdapter?: PostgresAiAuditAdapter,
  ) {}

  private ensureTenantContext(): AiTenantDatabaseExecutor {
    if (!this.tenantContextService) {
      throw new BusinessException(
        ErrorCode.INTERNAL_ERROR,
        'AiTenantDatabaseExecutor is required for AI intervention fallback storage',
      );
    }
    return this.tenantContextService;
  }

  private resolveMessageChannel(): AiExternalNotificationChannel | undefined {
    return this.notificationChannel;
  }

  /**
   * 原子事务内将失败任务转为 FAILED、从 admin_ai_step_ledgers 提取已生效写操作、
   * 幂等落库 admin_ai_intervention_tickets，并同事务追加 task_failed_blocked 审计记录。
   */
  async failTaskAndCreateInterventionTicket(
    ctx: AiStorageRequestContext,
    params: {
      taskId: string;
      sessionId?: string;
      failedStepIndex: number;
      failedToolName?: string;
      errorCode?: number | string;
      errorMessage: string;
      recoveryContext?: Record<string, any>;
      traceId?: string;
      actorAccountId?: string;
      fallbackCompletedSteps?: InterventionCompletedStepSnapshot[];
    },
    _tx?: StorageTransactionContext,
  ): Promise<{
    ticket: InterventionTicketRecord | null;
    created: boolean;
    skipped?: boolean;
    completedStepsCount: number;
    interventionUrl: string;
  }> {
    const tcs = this.ensureTenantContext();
    const numericErrorCode =
      typeof params.errorCode === 'number'
        ? params.errorCode
        : params.errorCode && /^\d+$/.test(String(params.errorCode))
          ? Number(params.errorCode)
          : ErrorCode.AI_TOOL_EXECUTION_FAILED;
    const sanitizedRecovery = sanitizeAiAuditSnapshot(params.recoveryContext) as Record<
      string,
      any
    > | null;

    const committed = await runWithTenantExecutor(
      tcs,
      resolveCurrentSecurityContext({
        tenantId: ctx.tenantId,
        userId: ctx.accountId || ctx.memberId || 'system',
      }),
      async (safeClient) => {
      const db = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });

      // 1. 排他锁读取并流转任务态到 FAILED（允许 taskRun 尚未建库时安全降级跳过更新）
      const taskRes = await safeClient.query(
        `SELECT id, session_id, status
         FROM admin_ai_task_runs
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [ctx.tenantId, params.taskId],
      );
      const taskRow = taskRes.rows?.[0];
      if (
        taskRow &&
        (taskRow.status === TaskStatus.CANCELLED ||
          taskRow.status === TaskStatus.COMPLETED ||
          taskRow.status === TaskStatus.REJECTED)
      ) {
        return {
          ticket: null,
          created: false,
          skipped: true,
          completedStepsCount: 0,
          interventionUrl: '',
        };
      }

      if (
        taskRow &&
        (taskRow.status === TaskStatus.RUNNING ||
          taskRow.status === TaskStatus.WAITING_INPUT ||
          taskRow.status === TaskStatus.WAITING_APPROVAL)
      ) {
        await safeClient.query(
          `UPDATE admin_ai_task_runs
           SET status = $3,
               error_code = $4,
               error_message = $5,
               recovery_context = COALESCE($6::jsonb, recovery_context),
               updated_at = clock_timestamp(),
               completed_at = clock_timestamp()
           WHERE tenant_id = $1 AND id = $2`,
          [
            ctx.tenantId,
            params.taskId,
            TaskStatus.FAILED,
            numericErrorCode,
            params.errorMessage,
            sanitizedRecovery ? JSON.stringify(sanitizedRecovery) : null,
          ],
        );
      }

      // 2. 权威读取该任务所有已生效写操作账本记录
      const ledgerRows = await db
        .select()
        .from(aiStepLedgers)
        .where(
          and(
            eq(aiStepLedgers.tenantId, ctx.tenantId),
            eq(aiStepLedgers.taskRunId, params.taskId),
          ),
        );

      const completedFromDb: InterventionCompletedStepSnapshot[] = ledgerRows
        .filter((l) => l.callStatus === 'call_completed' || l.callStatus === 'reconcile_required')
        .sort((a, b) => a.stepIndex - b.stepIndex || a.callIndex - b.callIndex)
        .map((l) => ({
          ledgerId: l.id,
          stepIndex: l.stepIndex,
          callIndex: l.callIndex,
          toolName: l.toolName,
          callStatus: l.callStatus,
          args: sanitizeAiAuditSnapshot(l.inputArgs) as Record<string, any>,
          outputResult: sanitizeAiAuditSnapshot(l.outputResult),
          completedAt: l.completedAt ? toIsoString(l.completedAt) : undefined,
        }));

      const completedSummary =
        completedFromDb.length > 0
          ? completedFromDb
          : (params.fallbackCompletedSteps || []).map((s) => ({
              ...s,
              args: sanitizeAiAuditSnapshot(s.args) as Record<string, any> | undefined,
              outputResult: sanitizeAiAuditSnapshot(s.outputResult),
            }));

      const resolvedSessionId = params.sessionId || taskRow?.session_id || null;
      const ticketRes = await this.insertIdempotentTicket(safeClient, {
        tenantId: ctx.tenantId,
        taskRunId: params.taskId,
        sessionId: resolvedSessionId || undefined,
        memberId: ctx.memberId,
        failedStepIndex: params.failedStepIndex,
        failedToolName: params.failedToolName,
        errorCode: params.errorCode !== undefined ? String(params.errorCode) : String(numericErrorCode),
        errorMessage: params.errorMessage,
        completedStepsSummary: completedSummary,
        completedStepsCount: completedSummary.length,
        recoveryContext: sanitizedRecovery ?? undefined,
      });

      const interventionUrl = `/ai-agent/interventions?id=${ticketRes.ticket.id}`;

      if (ticketRes.created && this.aiAuditAdapter) {
        await this.aiAuditAdapter.appendAuditLog(
          ctx,
          {
            tenantId: ctx.tenantId,
            traceId: params.traceId || params.taskId,
            sessionId: resolvedSessionId ?? undefined,
            taskRunId: params.taskId,
            actorMemberId: ctx.memberId,
            actorAccountId: params.actorAccountId || ctx.accountId,
            eventType: 'task_failed_blocked',
            toolName: params.failedToolName,
            inputSnapshot: {
              failedStepIndex: params.failedStepIndex,
              completedStepsCount: completedSummary.length,
            },
            outputSnapshot: {
              ticketId: ticketRes.ticket.id,
              interventionUrl,
            },
            outcome: 'BLOCKED',
            errorCode: params.errorCode ?? numericErrorCode,
            errorMessage: params.errorMessage,
          },
          createInlineTxContext(safeClient, 'inline_fallback_tx'),
        );
      }

      return {
        ticket: ticketRes.ticket,
        created: ticketRes.created,
        completedStepsCount: ticketRes.ticket.completedStepsCount,
        interventionUrl,
      };
    });

    return committed;
  }

  async createInterventionTicket(
    ctx: AiStorageRequestContext,
    input: CreateInterventionTicketInput,
    tx?: StorageTransactionContext,
  ): Promise<{ ticket: InterventionTicketRecord; created: boolean }> {
    const normalizedInput: CreateInterventionTicketInput = {
      ...input,
      tenantId: input.tenantId || ctx.tenantId,
      memberId: input.memberId || ctx.memberId || 'system',
    };
    if (tx?.rawConnection?.client) {
      return this.insertIdempotentTicket(tx.rawConnection.client, normalizedInput);
    }
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) =>
      this.insertIdempotentTicket(safeClient, normalizedInput),
    );
  }

  private async insertIdempotentTicket(
    safeClient: any,
    input: CreateInterventionTicketInput,
  ): Promise<{ ticket: InterventionTicketRecord; created: boolean }> {
    const id = input.id || newAiInterventionId();
    const insertRes = await safeClient.query(
      `INSERT INTO admin_ai_intervention_tickets (
        id, tenant_id, task_run_id, session_id, member_id,
        failed_step_index, failed_tool_name, error_code, error_message,
        completed_steps_summary, completed_steps_count, recovery_context,
        status, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9,
        $10::jsonb, $11, $12::jsonb,
        'PENDING', clock_timestamp(), clock_timestamp()
      )
      ON CONFLICT (tenant_id, task_run_id) DO NOTHING
      RETURNING *`,
      [
        id,
        input.tenantId,
        input.taskRunId,
        input.sessionId ?? null,
        input.memberId,
        input.failedStepIndex,
        input.failedToolName ?? null,
        input.errorCode !== undefined && input.errorCode !== null ? String(input.errorCode) : null,
        input.errorMessage,
        JSON.stringify(input.completedStepsSummary || []),
        input.completedStepsCount ?? (input.completedStepsSummary || []).length,
        input.recoveryContext ? JSON.stringify(input.recoveryContext) : null,
      ],
    );

    if (insertRes.rows?.[0]) {
      return {
        ticket: this.mapRawTicket(insertRes.rows[0]),
        created: true,
      };
    }

    const existingRes = await safeClient.query(
      `SELECT * FROM admin_ai_intervention_tickets
       WHERE tenant_id = $1 AND task_run_id = $2
       LIMIT 1`,
      [input.tenantId, input.taskRunId],
    );
    return {
      ticket: this.mapRawTicket(existingRes.rows[0]),
      created: false,
    };
  }

  private mapRawTicket(row: any): InterventionTicketRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      taskRunId: row.task_run_id,
      sessionId: row.session_id || null,
      memberId: row.member_id,
      failedStepIndex: Number(row.failed_step_index),
      failedToolName: row.failed_tool_name || null,
      errorCode: row.error_code || null,
      errorMessage: row.error_message,
      completedStepsSummary: Array.isArray(row.completed_steps_summary)
        ? row.completed_steps_summary
        : [],
      completedStepsCount: Number(row.completed_steps_count || 0),
      recoveryContext: row.recovery_context || null,
      status: row.status as InterventionTicketStatus,
      handlerMemberId: row.handler_member_id || null,
      resolutionNote: row.resolution_note || null,
      handledAt: toOptionalIsoString(row.handled_at),
      createdAt: toIsoString(row.created_at),
      updatedAt: toIsoString(row.updated_at),
    };
  }

  /**
   * 事务提交后经可选 MESSAGE_CHANNEL_SPI 推送紧急人工接管站内待办通知
   */
  async notifyInterventionUrgent(
    ctx: AiStorageRequestContext,
    payload: InterventionNotificationPayload,
  ): Promise<void> {
    const channel = this.resolveMessageChannel();
    if (!channel) {
      return;
    }

    try {
      await channel.send({
        tenantId: payload.tenantId || ctx.tenantId,
        recipientIds: payload.memberId ? [payload.memberId] : ctx.accountId ? [ctx.accountId] : [],
        title: `AI 多步任务阻断待人工接管：${payload.failedToolName || payload.taskRunId}`,
        body: `任务 ${payload.taskRunId} 在完成 ${payload.completedStepsCount} 个前置写步骤后于工具 [${payload.failedToolName || '未知'}] 处发生不可恢复阻断（${payload.errorMessage}），请立即进入工单 ${payload.ticketId} 核查前序数据并人工收尾：${payload.interventionUrl}`,
        category: 'ai.intervention.required',
        link: payload.interventionUrl,
        metadata: {
          priority: 'urgent',
          templateCode: 'AI_TASK_INTERVENTION_URGENT',
          ticketId: payload.ticketId,
          taskRunId: payload.taskRunId,
          failedToolName: payload.failedToolName,
          completedStepsCount: payload.completedStepsCount,
        },
      });
    } catch (err: any) {
      this.logger.warn(
        `[PostgresAiFallbackAdapter] Optional message dispatch failed for ticket ${payload.ticketId}: ${err?.message || err}`,
      );
    }
  }

  async listTickets(
    ctx: AiStorageRequestContext,
    filter: { status?: string; page?: number; pageSize?: number } = {},
  ): Promise<{ items: InterventionTicketRecord[]; total: number; page: number; pageSize: number }> {
    const tcs = this.ensureTenantContext();
    const page = Math.max(1, Number(filter.page || 1));
    const pageSize = Math.min(100, Math.max(1, Number(filter.pageSize || 20)));

    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const db = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      const conditions: SQL[] = [eq(aiInterventionTickets.tenantId, ctx.tenantId)];
      if (filter.status) {
        conditions.push(eq(aiInterventionTickets.status, filter.status));
      }
      const whereClause = and(...conditions);

      const [{ count }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(aiInterventionTickets)
        .where(whereClause);

      const rows = await db
        .select()
        .from(aiInterventionTickets)
        .where(whereClause)
        .orderBy(desc(aiInterventionTickets.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const { memberNames } = await resolveActorDisplayNames(
        safeClient,
        ctx.tenantId,
        rows.flatMap((r) => [r.memberId, r.handlerMemberId]),
      );

      return {
        items: rows.map((row) => ({
          ...mapTicketRow(row),
          memberName: memberNames.get(row.memberId) ?? null,
          handlerMemberName: row.handlerMemberId ? (memberNames.get(row.handlerMemberId) || null) : null,
        })),
        total: Number(count || 0),
        page,
        pageSize,
      };
    });
  }

  async getTicket(ctx: AiStorageRequestContext, id: string): Promise<InterventionTicketRecord> {
    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const db = drizzle(safeClient as any, { schema: aiAgentDrizzleSchema });
      const rows = await db
        .select()
        .from(aiInterventionTickets)
        .where(and(eq(aiInterventionTickets.tenantId, ctx.tenantId), eq(aiInterventionTickets.id, id)))
        .limit(1);

      if (!rows[0]) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `AI intervention ticket ${id} not found`);
      }
      const ticket = mapTicketRow(rows[0]);
      const { memberNames } = await resolveActorDisplayNames(
        safeClient,
        ctx.tenantId,
        [ticket.memberId, ticket.handlerMemberId],
      );
      return {
        ...ticket,
        memberName: memberNames.get(ticket.memberId) ?? null,
        handlerMemberName: ticket.handlerMemberId ? (memberNames.get(ticket.handlerMemberId) || null) : null,
      };
    });
  }

  async resolveTicket(
    ctx: AiStorageRequestContext,
    id: string,
    resolutionNote: string,
  ): Promise<InterventionTicketRecord> {
    return this.transitionTicketStatus(ctx, id, 'RESOLVED', resolutionNote, 'intervention_resolved');
  }

  async dismissTicket(
    ctx: AiStorageRequestContext,
    id: string,
    reason: string,
  ): Promise<InterventionTicketRecord> {
    return this.transitionTicketStatus(ctx, id, 'DISMISSED', reason, 'intervention_dismissed');
  }

  private async transitionTicketStatus(
    ctx: AiStorageRequestContext,
    id: string,
    nextStatus: 'RESOLVED' | 'DISMISSED',
    note: string,
    auditEventType: 'intervention_resolved' | 'intervention_dismissed',
  ): Promise<InterventionTicketRecord> {
    if (!note || !note.trim()) {
      throw new BusinessException(
        ErrorCode.AI_TOOL_VALIDATION_FAILED,
        '请填写人工接管处置说明或原因',
      );
    }

    const tcs = this.ensureTenantContext();
    return runWithTenantExecutor(tcs, resolveCurrentSecurityContext({ tenantId: ctx.tenantId }), async (safeClient) => {
      const lockRes = await safeClient.query(
        `SELECT * FROM admin_ai_intervention_tickets WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [ctx.tenantId, id],
      );
      const current = lockRes.rows?.[0];
      if (!current) {
        throw new BusinessException(ErrorCode.NOT_FOUND, `AI intervention ticket ${id} not found`);
      }
      if (current.status !== 'PENDING' && current.status !== 'IN_PROGRESS') {
        throw new BusinessException(
          ErrorCode.AI_CONCURRENT_CONFLICT,
          `工单 ${id} 当前状态为 ${current.status}，已完成处置`,
        );
      }

      const updRes = await safeClient.query(
        `UPDATE admin_ai_intervention_tickets
         SET status = $3,
             handler_member_id = $4,
             resolution_note = $5,
             handled_at = clock_timestamp(),
             updated_at = clock_timestamp()
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [ctx.tenantId, id, nextStatus, ctx.memberId, note.trim()],
      );

      const updated = this.mapRawTicket(updRes.rows[0]);

      if (this.aiAuditAdapter) {
        await this.aiAuditAdapter.appendAuditLog(
          ctx,
          {
            tenantId: ctx.tenantId,
            traceId: id,
            sessionId: updated.sessionId || undefined,
            taskRunId: updated.taskRunId,
            actorMemberId: ctx.memberId,
            actorAccountId: ctx.accountId,
            eventType: auditEventType,
            toolName: updated.failedToolName || undefined,
            inputSnapshot: { ticketId: id, note: note.trim() },
            outputSnapshot: { status: nextStatus, handlerMemberId: ctx.memberId },
            outcome: 'SUCCESS',
          },
          createInlineTxContext(safeClient, 'inline_ticket_tx'),
        );
      }

      return updated;
    });
  }
}
