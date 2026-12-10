import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  TaskStatus,
  type AiLedgerStorageProvider,
  type AiStepLedgerRecord,
  type AiStorageRequestContext,
  type AiTaskStorageProvider,
  type SagaCompensationReport,
  type SagaStepCompensationRecord,
  type TaskRecoveryContext,
  type ToolCompensateHandler,
  type ToolExecutionContext,
} from '@supertoolmarket/ai-agent-core';
import { AiAuditService } from '../audit/ai-audit.service';
import { ServerToolRegistry } from '../tools/server-tool.registry';
import { TaskFallbackService } from './fallback.service';
import { RunAbortManager } from '../runtime/run-abort-manager';

export interface CompensateTaskParams {
  taskId: string;
  sessionId?: string;
  failedStepIndex: number;
  failedToolName?: string;
  errorCode?: number | string;
  errorMessage?: string;
  error?: any;
  recoveryContext?: TaskRecoveryContext;
  record?: any;
  /** 仅供单测注入或退化模式传入前置写步骤 */
  completedStepsOverride?: AiStepLedgerRecord[];
  /** 仅供单测注入自定义补偿处理器 */
  compensateHandlersOverride?: Record<
    string,
    { handler: ToolCompensateHandler; timeoutMs?: number; maxRetries?: number }
  >;
}

export function isTransientCompensationError(err: any): boolean {
  if (!err) return false;
  if (err?.retryable === true) return true;
  const code = String(err?.code || err?.cause?.code || '').toUpperCase();
  if (['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'EPIPE'].includes(code)) {
    return true;
  }
  const status = Number(err?.status || err?.statusCode || 0);
  if ([408, 429, 502, 503, 504].includes(status)) return true;
  const msg = String(err.message || err).toLowerCase();
  return (
    msg.includes('etimedout') ||
    msg.includes('timeout') ||
    msg.includes('econnreset') ||
    msg.includes('network')
  );
}

export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err: any = new Error(`Saga compensation timeout after ${timeoutMs}ms (${label})`);
          err.code = 'ETIMEDOUT';
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

@Injectable()
export class SagasCoordinator {
  private readonly logger = new Logger(SagasCoordinator.name);

  constructor(
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly toolRegistry?: ServerToolRegistry,
    @Optional()
    @Inject(AI_LEDGER_STORAGE_PROVIDER_TOKEN)
    private readonly ledgerStorage?: AiLedgerStorageProvider,
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    private readonly taskStorage?: AiTaskStorageProvider,
    @Optional()
    @Inject(TaskFallbackService)
    private readonly taskFallbackService?: TaskFallbackService,
    @Optional()
    @Inject(RunAbortManager)
    private readonly runAbortManager?: RunAbortManager,
    @Optional()
    @Inject(AiAuditService)
    private readonly auditService?: AiAuditService,
  ) {}

  async compensateTask(
    ctx: AiStorageRequestContext,
    params: CompensateTaskParams,
  ): Promise<SagaCompensationReport> {
    const { taskId, failedStepIndex, failedToolName, errorMessage, record } = params;

    // 1. 前置物理熔断，阻止步骤 N+1 继续执行
    const abortErr = new Error(errorMessage || `Saga compensation triggered for task ${taskId}`);
    try {
      this.runAbortManager?.abortTask(taskId, 'error', abortErr);
    } catch {}
    try {
      if (record?.abortController && !record.abortController.signal.aborted) {
        record.abortController.abort(abortErr);
      }
    } catch {}

    // 2. 拉取所有已完成（及已补偿防重）写账本并按 stepIndex DESC, createdAt DESC 严格逆序排列
    let rawLedgers: AiStepLedgerRecord[] = [];
    if (Array.isArray(params.completedStepsOverride)) {
      rawLedgers = params.completedStepsOverride;
    } else if (this.ledgerStorage) {
      rawLedgers = await this.ledgerStorage.listWriteOperations(ctx, taskId);
    }

    const candidates = rawLedgers
      .filter((l) => l.callStatus === 'call_completed' || l.callStatus === 'compensated')
      .sort((a, b) => {
        if (b.stepIndex !== a.stepIndex) return b.stepIndex - a.stepIndex;
        const bCall = b.callIndex ?? 0;
        const aCall = a.callIndex ?? 0;
        if (bCall !== aCall) return bCall - aCall;
        const ta = new Date((a as any).createdAt || 0).getTime();
        const tb = new Date((b as any).createdAt || 0).getTime();
        return tb - ta;
      });

    if (candidates.length === 0) {
      return {
        taskId,
        sessionId: params.sessionId,
        outcome: 'NO_WRITES',
        failedStepIndex,
        failedToolName,
        totalCompletedWriteSteps: 0,
        compensatedStepsCount: 0,
        failedOrSkippedStepsCount: 0,
        steps: [],
        completedAt: new Date().toISOString(),
      };
    }

    const steps: SagaStepCompensationRecord[] = [];
    let compensatedStepsCount = 0;
    let failedOrSkippedStepsCount = 0;
    let needsFallback = false;

    const toolExecCtx: ToolExecutionContext = {
      tenantId: ctx.tenantId,
      userId: ctx.memberId,
      sessionId: params.sessionId,
      taskId,
      extra: {
        accountId: ctx.accountId,
        isPlatformOperator: ctx.isPlatformOperator,
      },
    };

    // 3. 严格逆序执行补偿钩子
    for (const ledger of candidates) {
      const startedAt = new Date().toISOString();
      const compKey = `comp:${taskId}:${ledger.stepIndex}:${ledger.id}`;

      if (ledger.callStatus === 'compensated') {
        steps.push({
          ledgerId: ledger.id,
          stepIndex: ledger.stepIndex,
          toolName: ledger.toolName,
          compensationIdempotencyKey: compKey,
          status: 'already_compensated',
          attempts: 0,
          startedAt,
          completedAt: new Date().toISOString(),
        });
        compensatedStepsCount += 1;
        continue;
      }

      const overrideEntry = params.compensateHandlersOverride?.[ledger.toolName];
      const regEntry = overrideEntry
        ? {
            handler: overrideEntry.handler,
            timeoutMs: overrideEntry.timeoutMs ?? 10_000,
            maxRetries: overrideEntry.maxRetries ?? 2,
          }
        : this.toolRegistry?.getCompensateHandler(ledger.toolName);

      if (!regEntry) {
        needsFallback = true;
        failedOrSkippedStepsCount += 1;
        steps.push({
          ledgerId: ledger.id,
          stepIndex: ledger.stepIndex,
          toolName: ledger.toolName,
          compensationIdempotencyKey: compKey,
          status: 'missing_handler',
          attempts: 0,
          errorMessage: `Tool "${ledger.toolName}" has no declarative compensate handler`,
          startedAt,
          completedAt: new Date().toISOString(),
        });
        continue;
      }

      let attempts = 0;
      let lastErr: any = null;
      let compResult: any = undefined;
      let succeeded = false;

      for (let attempt = 0; attempt <= regEntry.maxRetries; attempt++) {
        attempts += 1;
        try {
          compResult = await withTimeout(
            Promise.resolve(
              regEntry.handler(
                {
                  originalArgs: (ledger.inputArgs || {}) as Record<string, any>,
                  originalResult: ledger.outputResult,
                  compensationIdempotencyKey: compKey,
                  ledgerId: ledger.id,
                  stepIndex: ledger.stepIndex,
                  reason: errorMessage || `Step ${failedStepIndex} failed`,
                },
                toolExecCtx,
              ),
            ),
            regEntry.timeoutMs,
            ledger.toolName,
          );
          succeeded = true;
          break;
        } catch (err: any) {
          lastErr = err;
          if (attempt < regEntry.maxRetries && isTransientCompensationError(err)) {
            await new Promise((r) => setTimeout(r, Math.min(200, 30 * Math.pow(2, attempt))));
            continue;
          }
          break;
        }
      }

      const completedAt = new Date().toISOString();
      if (succeeded) {
        compensatedStepsCount += 1;
        if (this.ledgerStorage) {
          await this.ledgerStorage.updateLedgerStatus(ctx, ledger.id, 'compensated', {
            outputResult: {
              ...(ledger.outputResult && typeof ledger.outputResult === 'object'
                ? ledger.outputResult
                : { value: ledger.outputResult }),
              compensationResult: compResult ?? { compensated: true },
            },
          });
        }
        steps.push({
          ledgerId: ledger.id,
          stepIndex: ledger.stepIndex,
          toolName: ledger.toolName,
          compensationIdempotencyKey: compKey,
          status: 'compensated',
          attempts,
          result: compResult,
          startedAt,
          completedAt,
        });
        void this.auditService
          ?.recordBestEffort(ctx, {
            tenantId: ctx.tenantId,
            traceId: `saga_step_${ledger.id}`,
            taskRunId: taskId,
            sessionId: params.sessionId,
            actorMemberId: ctx.memberId,
            actorAccountId: ctx.accountId,
            toolName: ledger.toolName,
            eventType: 'task_lifecycle' as any,
            outcome: 'SUCCESS',
            outputSnapshot: {
              action: 'saga_step_compensated',
              ledgerId: ledger.id,
              stepIndex: ledger.stepIndex,
              compKey,
              attempts,
            },
          })
          .catch(() => {});
      } else {
        needsFallback = true;
        failedOrSkippedStepsCount += 1;
        const errMsg = lastErr?.message || (typeof lastErr === 'string' ? lastErr : 'Compensation failed');
        if (this.ledgerStorage) {
          await this.ledgerStorage.updateLedgerStatus(ctx, ledger.id, 'compensation_failed', {
            errorInfo: { compensationError: errMsg },
          });
        }
        steps.push({
          ledgerId: ledger.id,
          stepIndex: ledger.stepIndex,
          toolName: ledger.toolName,
          compensationIdempotencyKey: compKey,
          status: 'failed',
          attempts,
          errorMessage: errMsg,
          startedAt,
          completedAt,
        });
        void this.auditService
          ?.recordBestEffort(ctx, {
            tenantId: ctx.tenantId,
            traceId: `saga_step_fail_${ledger.id}`,
            taskRunId: taskId,
            sessionId: params.sessionId,
            actorMemberId: ctx.memberId,
            actorAccountId: ctx.accountId,
            toolName: ledger.toolName,
            eventType: 'task_lifecycle' as any,
            outcome: 'FAILED',
            outputSnapshot: {
              action: 'saga_step_failed',
              ledgerId: ledger.id,
              stepIndex: ledger.stepIndex,
              errorMessage: errMsg,
              attempts,
            },
          })
          .catch(() => {});
      }
    }

    const report: SagaCompensationReport = {
      taskId,
      sessionId: params.sessionId,
      outcome: needsFallback ? 'ESCALATED_TO_FALLBACK' : 'COMPENSATED',
      failedStepIndex,
      failedToolName,
      totalCompletedWriteSteps: candidates.length,
      compensatedStepsCount,
      failedOrSkippedStepsCount,
      steps,
      completedAt: new Date().toISOString(),
    };

    // 4. 终态结算与级联降级兜底
    if (needsFallback) {
      if (this.taskFallbackService) {
        const fbRes = await this.taskFallbackService.executeFallbackBlock(ctx, {
          taskId,
          sessionId: params.sessionId,
          failedStepIndex,
          failedToolName,
          errorCode: params.errorCode,
          errorMessage: errorMessage || 'Task failed and escalated to manual intervention',
          error: params.error,
          recoveryContext: {
            ...(params.recoveryContext || {
              lastAssistantMessageId: `asst_${taskId}`,
              model: 'deepseek-chat',
              streamEpoch: 1,
            }),
            customContext: {
              ...(params.recoveryContext?.customContext || {}),
              sagaReport: report,
            },
          },
          record,
        });
        report.fallbackTicketId = fbRes.ticketId;
        report.interventionUrl = fbRes.interventionUrl;
        report.fallbackChunk = fbRes.chunk;
      }
      return report;
    }

    if (this.taskStorage) {
      try {
        await this.taskStorage.transitionState(
          ctx,
          taskId,
          [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
          TaskStatus.FAILED,
          {
            errorCode: typeof params.errorCode === 'number' ? params.errorCode : undefined,
            errorMessage: params.errorMessage || 'Task failed and auto-compensated via Sagas',
            metadata: { sagaCompensation: report },
            completedAt: new Date().toISOString(),
          },
        );
      } catch (err: any) {
        this.logger.debug(
          `[SagasCoordinator] transitionState skipped for ${taskId}: ${err?.message || err}`,
        );
      }
    }

    void this.auditService
      ?.recordBestEffort(ctx, {
        tenantId: ctx.tenantId,
        traceId: `saga_done_${taskId}`,
        taskRunId: taskId,
        sessionId: params.sessionId,
        actorMemberId: ctx.memberId,
        actorAccountId: ctx.accountId,
        eventType: 'task_lifecycle' as any,
        outcome: 'SUCCESS',
        outputSnapshot: {
          action: 'saga_completed',
          outcome: report.outcome,
          compensatedStepsCount: report.compensatedStepsCount,
        },
      })
      .catch(() => {});

    return report;
  }
}
