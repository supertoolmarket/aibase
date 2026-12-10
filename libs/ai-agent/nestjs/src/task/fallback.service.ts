import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AI_FALLBACK_PROVIDER_TOKEN,
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  ErrorCode,
  ExecutionMode,
  TaskStatus,
  newAiInterventionId,
  type AiFallbackProvider,
  type AiLedgerStorageProvider,
  type AiStorageRequestContext,
  type AiTaskStorageProvider,
  type InterventionCompletedStepSnapshot,
  type TaskFailedBlockedChunk,
  type TaskFailureSeverity,
} from '@supertoolmarket/ai-agent-core';
import { RunAbortManager } from '../runtime/run-abort-manager';
import { TaskRegistryService } from '../services/task-registry.service';
import { AiAuditService } from '../audit/ai-audit.service';

export interface ClassifyTaskErrorOptions {
  isWriteOperation?: boolean;
  repairExhausted?: boolean;
  completedWriteStepsCount?: number;
  completedStepsCount?: number;
  executionMode?: ExecutionMode | string;
}

export interface ClassifiedTaskError {
  severity: TaskFailureSeverity;
  shouldTriggerFallback: boolean;
  isPreExecutionGate: boolean;
  reason: string;
  errorCode?: number | string;
  errorMessage: string;
  retryable: boolean;
}

export interface ExecuteFallbackBlockParams {
  taskId: string;
  sessionId?: string;
  failedStepIndex: number;
  failedToolName?: string;
  errorCode?: number | string;
  errorMessage: string;
  error?: any;
  recoveryContext?: Record<string, any>;
  traceId?: string;
  actorAccountId?: string;
  record?: any;
}

export interface ExecuteFallbackBlockResult {
  ticketId: string;
  created: boolean;
  skipped?: boolean;
  completedStepsCount: number;
  interventionUrl: string;
  chunk?: TaskFailedBlockedChunk;
}

const RETRYABLE_ERROR_CODES = new Set<number | string>([
  ErrorCode.AI_RATE_LIMITED,
  ErrorCode.RATE_LIMIT_EXCEEDED,
  ErrorCode.AI_TASK_TIMEOUT,
  ErrorCode.MODEL_GATEWAY_TIMEOUT,
  ErrorCode.MODEL_SERVICE_UNAVAILABLE,
  ErrorCode.AI_PROVIDER_ERROR,
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT',
]);

const PRE_EXECUTION_GATE_CODES = new Set<number | string>([
  ErrorCode.AI_HUMAN_ONLY_ACTION,
  ErrorCode.AI_HUMAN_CONFIRMATION_REQUIRED,
  ErrorCode.AI_PERMISSION_DENIED,
  ErrorCode.UNAUTHORIZED,
  ErrorCode.MODEL_AUTH_FAILED,
]);

/**
 * 多步工作流失败拦截与人工接管回退服务 ([REQ-03-10])
 * - 区分可自愈瞬态错误与不可自愈致命错误；
 * - 当多步工作流已存在前序写操作（或不可逆写工具自身执行失败）时立即触发熔断；
 * - 中断 AbortController 物理阻止步骤 N+1 执行，事务内持久化 FAILED + 幂等工单 + 审计日志，并异步触发站内待办推送信。
 */
@Injectable()
export class TaskFallbackService {
  private readonly logger = new Logger(TaskFallbackService.name);

  constructor(
    @Optional()
    @Inject(AI_FALLBACK_PROVIDER_TOKEN)
    private readonly fallbackProvider?: AiFallbackProvider,
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    private readonly taskStorage?: AiTaskStorageProvider,
    @Optional()
    @Inject(AI_LEDGER_STORAGE_PROVIDER_TOKEN)
    private readonly ledgerStorage?: AiLedgerStorageProvider,
    @Optional()
    @Inject(RunAbortManager)
    private readonly runAbortManager?: RunAbortManager,
    @Optional()
    @Inject(TaskRegistryService)
    private readonly taskRegistry?: TaskRegistryService,
    @Optional()
    @Inject(AiAuditService)
    private readonly aiAuditService?: AiAuditService,
  ) {}

  classifyError(
    err: any,
    options: ClassifyTaskErrorOptions = {},
  ): ClassifiedTaskError {
    const rawCode =
      err?.code ??
      err?.errorCode ??
      err?.cause?.code ??
      err?.details?.code;
    const httpStatus = Number(
      err?.status ?? err?.statusCode ?? err?.response?.status ?? NaN,
    );
    const errorMessage =
      err?.message ||
      err?.errorMessage ||
      (typeof err === 'string' ? err : 'Task execution failed');

    const isPreExecutionGate =
      (rawCode !== undefined && PRE_EXECUTION_GATE_CODES.has(rawCode)) ||
      httpStatus === 401 ||
      httpStatus === 403;

    const isRetryableByCode =
      rawCode !== undefined && RETRYABLE_ERROR_CODES.has(rawCode);
    const isRetryableByStatus =
      httpStatus === 408 ||
      httpStatus === 429 ||
      httpStatus === 502 ||
      httpStatus === 503 ||
      httpStatus === 504;
    const isTransientValidation =
      rawCode === ErrorCode.AI_TOOL_VALIDATION_FAILED &&
      !options.repairExhausted;

    const retryable =
      Boolean(err?.retryable) ||
      isRetryableByCode ||
      isRetryableByStatus ||
      isTransientValidation;

    const severity: TaskFailureSeverity = retryable ? 'RETRYABLE' : 'FATAL';

    const completedWriteStepsCount = options.completedWriteStepsCount ?? 0;
    const completedStepsCount = options.completedStepsCount ?? 0;
    const isWriteOp = Boolean(options.isWriteOperation);
    const repairExhausted = Boolean(options.repairExhausted);

    let shouldTriggerFallback = false;
    let reason = 'transient_or_isolated_error';

    if (completedWriteStepsCount > 0 && (severity === 'FATAL' || repairExhausted)) {
      shouldTriggerFallback = true;
      reason = 'multi_step_write_already_committed';
    } else if (isWriteOp && !isPreExecutionGate && (severity === 'FATAL' || repairExhausted)) {
      shouldTriggerFallback = true;
      reason = 'write_tool_fatal_failure';
    } else if (completedStepsCount > 0 && repairExhausted) {
      shouldTriggerFallback = true;
      reason = 'multi_step_repair_exhausted';
    }

    return {
      severity,
      shouldTriggerFallback,
      isPreExecutionGate,
      reason,
      errorCode: rawCode,
      errorMessage,
      retryable,
    };
  }

  /**
   * 物理熔断后续推演并将任务置为 FAILED + 幂等生成人工接管工单
   */
  async executeFallbackBlock(
    ctx: AiStorageRequestContext,
    params: ExecuteFallbackBlockParams,
  ): Promise<ExecuteFallbackBlockResult> {
    const { taskId, record } = params;

    // 1. 立即中断内存协程信号与推演控制，物理阻止步骤 N+1 执行
    if (record) {
      record.data = record.data || {};
      record.data.fallbackBlocked = true;
      record.data.stepContinued = true;
      record.data.pendingTools = [];
    }

    const abortErr =
      params.error instanceof Error
        ? params.error
        : new Error(params.errorMessage || 'Task blocked and handed over to manual intervention');

    try {
      this.runAbortManager?.abortTask(taskId, 'error', abortErr);
    } catch {}
    try {
      if (record?.abortController && !record.abortController.signal.aborted) {
        record.abortController.abort(abortErr);
      }
    } catch {}

    // 2. 从步骤账本 / 内存已完成步骤采集证据（供退化模式或无 ledgerStorage 时兜底）
    const fallbackCompletedSteps = await this.collectCompletedSteps(ctx, taskId, record);

    let ticketId: string;
    let created = true;
    let completedStepsCount = fallbackCompletedSteps.length;
    let interventionUrl: string;

    if (this.fallbackProvider) {
      const persisted = await this.fallbackProvider.failTaskAndCreateInterventionTicket(ctx, {
        taskId,
        sessionId: params.sessionId,
        failedStepIndex: params.failedStepIndex,
        failedToolName: params.failedToolName,
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
        recoveryContext: params.recoveryContext,
        traceId: params.traceId || taskId,
        actorAccountId: params.actorAccountId || ctx.accountId,
        fallbackCompletedSteps,
      });

      if (persisted.skipped || !persisted.ticket) {
        return {
          ticketId: '',
          created: false,
          skipped: true,
          completedStepsCount: 0,
          interventionUrl: '',
        };
      }

      ticketId = persisted.ticket.id;
      created = persisted.created;
      completedStepsCount = persisted.completedStepsCount;
      interventionUrl = persisted.interventionUrl || `/ai-agent/interventions?id=${ticketId}`;

      if (created && this.fallbackProvider.notifyInterventionUrgent) {
        void this.fallbackProvider
          .notifyInterventionUrgent(ctx, {
            ticketId,
            taskRunId: taskId,
            tenantId: ctx.tenantId,
            memberId: ctx.memberId,
            failedToolName: params.failedToolName,
            completedStepsCount,
            errorMessage: params.errorMessage,
            interventionUrl,
          })
          .catch((notifyErr: any) => {
            this.logger.warn(
              `[TaskFallbackService] Urgent notification dispatch failed for ticket ${ticketId}: ${notifyErr?.message || notifyErr}`,
            );
          });
      }
    } else {
      ticketId = newAiInterventionId();
      interventionUrl = `/ai-agent/interventions?id=${ticketId}`;

      if (this.taskStorage) {
        try {
          await this.taskStorage.transitionState(
            ctx,
            taskId,
            [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
            TaskStatus.FAILED,
            {
              errorCode: typeof params.errorCode === 'number' ? params.errorCode : ErrorCode.AI_TOOL_EXECUTION_FAILED,
              errorMessage: params.errorMessage,
              recoveryContext: params.recoveryContext as any,
              completedAt: new Date().toISOString(),
            },
          );
        } catch {}
      }

      await this.aiAuditService?.recordBestEffort(ctx, {
        tenantId: ctx.tenantId,
        traceId: params.traceId || taskId,
        sessionId: params.sessionId,
        taskRunId: taskId,
        actorMemberId: ctx.memberId,
        actorAccountId: params.actorAccountId || ctx.accountId,
        eventType: 'task_failed_blocked',
        toolName: params.failedToolName,
        inputSnapshot: {
          failedStepIndex: params.failedStepIndex,
          completedStepsCount,
        },
        outputSnapshot: {
          ticketId,
          interventionUrl,
        },
        outcome: 'BLOCKED',
        errorCode: params.errorCode,
        errorMessage: params.errorMessage,
      });
    }

    this.taskRegistry?.setTaskStatus(taskId, TaskStatus.FAILED);
    if (record) {
      record.status = TaskStatus.FAILED;
      if (record.data) {
        record.data.interventionTicketId = ticketId;
        record.data.interventionUrl = interventionUrl;
      }
    }

    const chunk: TaskFailedBlockedChunk = {
      type: 'task_failed_blocked',
      taskId,
      ticketId,
      ...(params.failedToolName ? { failedToolName: params.failedToolName } : {}),
      completedStepsCount,
      errorMessage: params.errorMessage,
      interventionUrl,
    };

    return {
      ticketId,
      created,
      completedStepsCount,
      interventionUrl,
      chunk,
    };
  }

  async hasCompletedWriteOperations(
    ctx: AiStorageRequestContext,
    taskId: string,
    record?: any,
  ): Promise<number> {
    const steps = await this.collectCompletedSteps(ctx, taskId, record);
    return steps.length;
  }

  private async collectCompletedSteps(
    ctx: AiStorageRequestContext,
    taskId: string,
    record?: any,
  ): Promise<InterventionCompletedStepSnapshot[]> {
    const snapshots: InterventionCompletedStepSnapshot[] = [];
    const seenIds = new Set<string>();

    if (this.ledgerStorage && ctx?.tenantId && ctx?.memberId) {
      try {
        const ledgers = await this.ledgerStorage.listWriteOperations(ctx, taskId);
        for (const l of ledgers) {
          if (l.callStatus === 'call_completed') {
            seenIds.add(l.id);
            snapshots.push({
              ledgerId: l.id,
              stepIndex: l.stepIndex,
              callIndex: l.callIndex,
              toolName: l.toolName,
              callStatus: l.callStatus,
              args: l.inputArgs,
              outputResult: l.outputResult,
              completedAt: l.completedAt,
            });
          }
        }
      } catch (err: any) {
        this.logger.warn(
          `[TaskFallbackService] listWriteOperations failed for ${taskId}: ${err?.message || err}`,
        );
      }
    }

    const stepServerResults: any[] = record?.data?.stepServerResults || [];
    for (let idx = 0; idx < stepServerResults.length; idx++) {
      const r = stepServerResults[idx];
      if (!r || r.isError || r.succeeded === false || !r.isWriteOperation) continue;
      const syntheticId = String(r.toolCallId || `step_${record?.data?.stepCount ?? 1}_${idx}`);
      if (!seenIds.has(syntheticId) && snapshots.length === 0) {
        snapshots.push({
          ledgerId: syntheticId,
          stepIndex: record?.data?.stepCount ?? 1,
          callIndex: idx,
          toolName: r.toolName,
          callStatus: 'call_completed',
          args: r.args,
          outputResult: r.result,
        });
      }
    }

    return snapshots;
  }
}
