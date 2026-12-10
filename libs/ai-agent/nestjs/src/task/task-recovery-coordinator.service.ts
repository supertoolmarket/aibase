import { Inject, Injectable, Logger, OnApplicationBootstrap, Optional } from '@nestjs/common';
import {
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  ErrorCode,
  TaskStatus,
  type AiLedgerStorageProvider,
  type AiStorageRequestContext,
  type AiTaskRunSummary,
  type AiTaskStorageProvider,
  type TaskRecoveryContext,
} from '@supertoolmarket/ai-agent-core';
import { TaskRegistryService } from '../services/task-registry.service';
import { TaskAggregationService } from '../services/task-aggregation.service';
import { ServerToolRegistry } from '../tools/server-tool.registry';
import { TaskStateService } from './task-state.service';
import { ActionTicketService } from '../security/action-ticket.service';

export const AI_TASK_RECOVERY_DRIVER_TOKEN = Symbol('AI_TASK_RECOVERY_DRIVER_TOKEN');

export type TaskRecoveryContinuationDriver = (
  task: AiTaskRunSummary,
  nextEpoch: number,
) => Promise<void>;

const DEFAULT_LEASE_TTL_MS = 30_000;

/**
 * 崩溃自愈恢复协调器
 * 在 NestJS 启动生命周期 (onApplicationBootstrap) 自动扫描数据库未决任务：
 * 1. 对租约已过期的 pending_call 写操作账本触发对账并补齐缺失 Checkpoint；
 * 2. 原子递增任务 stream_epoch 通知断网重连客户端触发 snapshot_reset；
 * 3. 将可恢复任务重建到内存 TaskRegistryService，并驱动 running 任务续步或将无现场任务收敛为 failed。
 */
@Injectable()
export class TaskRecoveryCoordinatorService implements OnApplicationBootstrap {
  private readonly logger = new Logger(TaskRecoveryCoordinatorService.name);
  private continuationDriver?: TaskRecoveryContinuationDriver;

  constructor(
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    private readonly taskStorage?: AiTaskStorageProvider,
    @Optional()
    @Inject(AI_LEDGER_STORAGE_PROVIDER_TOKEN)
    private readonly ledgerStorage?: AiLedgerStorageProvider,
    @Optional()
    @Inject(TaskRegistryService)
    private readonly taskRegistry?: TaskRegistryService,
    @Optional()
    @Inject(ServerToolRegistry)
    private readonly toolRegistry?: ServerToolRegistry,
    @Optional()
    @Inject(AI_TASK_RECOVERY_DRIVER_TOKEN)
    continuationDriver?: TaskRecoveryContinuationDriver,
    @Optional()
    @Inject(TaskStateService)
    private readonly taskStateService?: TaskStateService,
    @Optional()
    @Inject(ActionTicketService)
    private readonly actionTicketService?: ActionTicketService,
    @Optional()
    @Inject(TaskAggregationService)
    private readonly aggregation?: TaskAggregationService,
  ) {
    this.continuationDriver = continuationDriver;
  }

  private async transitionTaskToFailed(
    ctx: AiStorageRequestContext,
    task: AiTaskRunSummary,
    errorCode: ErrorCode,
    errorMessage: string,
  ): Promise<void> {
    const patch = {
      errorCode,
      errorMessage,
      completedAt: new Date().toISOString(),
    };
    if (this.taskStateService) {
      await this.taskStateService.transitionState(
        ctx,
        task.id,
        task.status,
        TaskStatus.FAILED,
        patch,
        undefined,
        { syncRegistry: false },
      );
      return;
    }
    await this.taskStorage!.transitionState(ctx, task.id, task.status, TaskStatus.FAILED, patch);
  }

  public setContinuationDriver(driver: TaskRecoveryContinuationDriver): void {
    this.continuationDriver = driver;
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.recoverUnfinishedTasks();
  }

  private getNodeId(): string {
    return process.env.NODE_INSTANCE_ID || 'single_node';
  }

  private hasRecoverableContext(task: AiTaskRunSummary): boolean {
    const rc = task.recoveryContext;
    return Boolean(rc && typeof rc.lastAssistantMessageId === 'string' && rc.lastAssistantMessageId && rc.model);
  }

  private async reconcileExpiredLedgersForTask(
    ctx: AiStorageRequestContext,
    task: AiTaskRunSummary,
  ): Promise<{ hasReconcileRequired: boolean }> {
    if (!this.ledgerStorage || !this.taskStorage) {
      return { hasReconcileRequired: false };
    }

    const ledgers = await this.ledgerStorage.listWriteOperations(ctx, task.id);
    const now = Date.now();
    const existingCheckpoints = Array.isArray(task.checkpoints) ? [...task.checkpoints] : [];
    let hasReconcileRequired = ledgers.some((r) => r.callStatus === 'reconcile_required');

    for (const ledger of ledgers) {
      if (ledger.callStatus !== 'pending_call') {
        continue;
      }
      const leaseExpired = !ledger.leaseExpiresAt || new Date(ledger.leaseExpiresAt).getTime() <= now;
      if (!leaseExpired) {
        continue;
      }

      const takeover = await this.ledgerStorage.atomicTakeoverLease(
        ctx,
        ledger.id,
        this.getNodeId(),
        DEFAULT_LEASE_TTL_MS,
        ledger.fencingToken,
      );
      if (!takeover.success) {
        continue;
      }

      const manifest = this.toolRegistry?.getTool(ledger.toolName);
      if (!manifest?.reconcile) {
        await this.ledgerStorage.updateLedgerStatus(ctx, ledger.id, 'reconcile_required', {
          errorInfo: { message: 'Missing reconcile probe for expired write ledger during recovery' },
          expectedFencingToken: takeover.newFencingToken,
        });
        hasReconcileRequired = true;
        continue;
      }

      try {
        const probe = await manifest.reconcile(
          { tenantId: ctx.tenantId, userId: ctx.memberId, taskId: task.id },
          ledger.idempotencyKey,
          ledger.inputArgs,
        );

        if (probe.verdict === 'CONFIRMED_EXECUTED') {
          await this.ledgerStorage.updateLedgerStatus(ctx, ledger.id, 'call_completed', {
            outputResult: probe.output,
            completedAt: new Date().toISOString(),
            expectedFencingToken: takeover.newFencingToken,
          });

          const alreadyCheckpointed = existingCheckpoints.some(
            (cp) =>
              cp.stepIndex === ledger.stepIndex &&
              cp.toolName === ledger.toolName &&
              cp.status === 'success',
          );
          if (!alreadyCheckpointed) {
            const newCheckpoint = {
              stepIndex: ledger.stepIndex,
              callIndex: ledger.callIndex,
              toolName: ledger.toolName,
              args: ledger.inputArgs,
              result: probe.output,
              status: 'success' as const,
              timestamp: Date.now(),
            };
            existingCheckpoints.push(newCheckpoint);
            await this.taskStorage.appendCheckpoint(
              ctx,
              task.id,
              newCheckpoint,
              task.recoveryContext,
            );
          }
        } else if (probe.verdict === 'CONFIRMED_NOT_EXECUTED') {
          // 崩溃恢复确认未执行：保留可重试的 pending_call 并立即置租约过期，允许续跑时由 IdempotencyService 接管重执行
          await this.ledgerStorage.updateLedgerStatus(ctx, ledger.id, 'pending_call', {
            leaseExpiresAt: new Date(0).toISOString(),
            expectedFencingToken: takeover.newFencingToken,
          });
        } else {
          // UNKNOWN 或 EXECUTING 均无法直接安全重入，升级为 reconcile_required 并阻断自动续跑
          await this.ledgerStorage.updateLedgerStatus(ctx, ledger.id, 'reconcile_required', {
            errorInfo: probe.error || { message: `Recovery reconcile verdict ${probe.verdict}` },
            expectedFencingToken: takeover.newFencingToken,
          });
          hasReconcileRequired = true;
        }
      } catch (err: any) {
        this.logger.warn(
          `[TaskRecovery] Failed to reconcile ledger ${ledger.id} for task ${task.id}: ${err?.message}`,
        );
        await this.ledgerStorage.updateLedgerStatus(ctx, ledger.id, 'reconcile_required', {
          errorInfo: { message: err?.message || 'Recovery reconcile threw error' },
          expectedFencingToken: takeover.newFencingToken,
        });
        hasReconcileRequired = true;
      }
    }

    return { hasReconcileRequired };
  }

  public async recoverUnfinishedTasks(): Promise<{
    scanned: number;
    recovered: number;
    failed: number;
  }> {
    if (!this.taskStorage) {
      return { scanned: 0, recovered: 0, failed: 0 };
    }

    const unfinished = await this.taskStorage.findUnfinishedTaskRuns([
      TaskStatus.RUNNING,
      TaskStatus.WAITING_INPUT,
      TaskStatus.WAITING_APPROVAL,
    ]);

    let recovered = 0;
    let failed = 0;

    for (const task of unfinished) {
      const ctx: AiStorageRequestContext = {
        tenantId: task.tenantId,
        memberId: task.userId,
      };

      try {
        // 1. 过期在途写账本对账与 Checkpoint 补齐
        const { hasReconcileRequired } = await this.reconcileExpiredLedgersForTask(ctx, task);
        if (hasReconcileRequired) {
          await this.transitionTaskToFailed(
            ctx,
            task,
            ErrorCode.AI_TOOL_EXECUTION_FAILED,
            'Task has write operations requiring manual reconciliation; automatic recovery halted',
          );
          failed++;
          continue;
        }

        // 2. 原子递增流代际版本号
        const currEpoch = task.streamEpoch || 1;
        const nextEpoch = this.taskStorage.incrementStreamEpoch
          ? await this.taskStorage.incrementStreamEpoch(ctx, task.id, {
              ...(task.recoveryContext || {
                lastAssistantMessageId: `asst_${task.id}`,
                model: 'deepseek-chat',
              }),
              streamEpoch: currEpoch + 1,
            } as TaskRecoveryContext)
          : currEpoch + 1;

        // 3. 状态收敛与内存注册表重建
        if (
          task.status === TaskStatus.WAITING_INPUT ||
          task.status === TaskStatus.WAITING_APPROVAL
        ) {
          const pendingTools = task.recoveryContext?.pendingTools || [];
          const expectedHitlToolIds = pendingTools
            .filter((pt) => pt?.requiresApproval || pt?.executionMode === 'hitl_confirm')
            .map((pt) => pt.toolCallId);
          const expectedClientToolIds = pendingTools
            .filter((pt: any) => pt?.executor === 'client')
            .map((pt) => pt.toolCallId);

          if (this.taskRegistry) {
            this.taskRegistry.registerOwnership(task.id, task.tenantId, task.userId, task.sessionId);
            const rec = this.taskRegistry.createTask(task.id, task.status);
            rec.data = {
              ...(rec.data || {}),
              initialContext: rec.data?.initialContext || {
                tenantId: task.tenantId,
                user: { membershipId: task.userId },
              },
              streamEpoch: nextEpoch,
              stepCount: task.currentStep || 1,
              modelId: task.recoveryContext?.model,
              locale: task.recoveryContext?.locale,
              systemPrompt: task.recoveryContext?.systemPrompt,
              assistantMessageId: task.recoveryContext!.lastAssistantMessageId,
              messages: task.recoveryContext?.messages || [],
              pendingTools,
              expectedHitlToolIds,
              expectedClientToolIds,
              recoveryContext: task.recoveryContext,
            };
          }
          if (this.aggregation) {
            this.aggregation.initTask(task.id, true);
            if (task.status === TaskStatus.WAITING_INPUT && expectedHitlToolIds.length === 0) {
              this.aggregation.completeServerToolsAndJoin(
                task.id,
                (task.recoveryContext as any)?.stepServerResults || [],
              );
            }
          }
          if (task.status === TaskStatus.WAITING_APPROVAL) {
            this.actionTicketService?.restorePendingTicketsFromRecovery(task);
          }
          recovered++;
        } else if (task.status === TaskStatus.RUNNING) {
          if (!this.hasRecoverableContext(task) || !this.continuationDriver) {
            await this.transitionTaskToFailed(
              ctx,
              task,
              ErrorCode.INTERNAL_ERROR,
              !this.hasRecoverableContext(task)
                ? 'Task execution coroutine lost after restart without recoverable context'
                : 'Task execution halted after restart because no continuation driver is registered',
            );
            failed++;
            continue;
          }

          if (this.taskRegistry) {
            this.taskRegistry.registerOwnership(task.id, task.tenantId, task.userId, task.sessionId);
            const rec = this.taskRegistry.createTask(task.id, TaskStatus.RUNNING);
            rec.data = {
              ...(rec.data || {}),
              initialContext: rec.data?.initialContext || {
                tenantId: task.tenantId,
                user: { membershipId: task.userId },
              },
              streamEpoch: nextEpoch,
              stepCount: task.currentStep || 1,
              modelId: task.recoveryContext?.model,
              locale: task.recoveryContext?.locale,
              systemPrompt: task.recoveryContext?.systemPrompt,
              assistantMessageId: task.recoveryContext!.lastAssistantMessageId,
              messages: task.recoveryContext?.messages || [],
              pendingTools: task.recoveryContext?.pendingTools || [],
              expectedHitlToolIds: (task.recoveryContext?.pendingTools || [])
                .filter((pt) => pt?.requiresApproval || pt?.executionMode === 'hitl_confirm')
                .map((pt) => pt.toolCallId),
              recoveryContext: task.recoveryContext,
            };
          }

          Promise.resolve()
            .then(() => this.continuationDriver!(task, nextEpoch))
            .catch((driveErr: any) => {
              this.logger.error(
                `[TaskRecovery] Continuation driver failed for task ${task.id}: ${driveErr?.message}`,
              );
            });
          recovered++;
        }
      } catch (err: any) {
        this.logger.error(
          `[TaskRecovery] Failed to recover task ${task.id}: ${err?.message}`,
          err?.stack,
        );
        failed++;
      }
    }

    return {
      scanned: unfinished.length,
      recovered,
      failed,
    };
  }
}
