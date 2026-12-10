import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AI_LEDGER_STORAGE_PROVIDER_TOKEN,
  AI_TASK_STORAGE_PROVIDER_TOKEN,
  BusinessException,
  ErrorCode,
  TERMINAL_TASK_STATUSES,
  TaskStatus,
  type AiLedgerStorageProvider,
  type AiStorageRequestContext,
  type AiTaskStorageProvider,
  type CancelStage,
  type CancelTaskResponseData,
  type ConfirmedWriteOperation,
} from '@supertoolmarket/ai-agent-core';
import { TaskRegistryService } from '../services/task-registry.service';
import { RunAbortManager } from '../runtime/run-abort-manager';
import { ServerToolRegistry } from '../tools/server-tool.registry';
import { TaskAggregationService } from '../services/task-aggregation.service';
import { RingChunkBufferService } from '../services/ring-chunk-buffer.service';
import { TaskEventBuffer } from '../runtime/task-event-buffer';
import { TaskStateService } from './task-state.service';
import { ActionTicketService } from '../security/action-ticket.service';
import { AiAuditService } from '../audit/ai-audit.service';

/**
 * 两态取消中枢服务
 * 严格遵循与写准入共享任务排他行锁 (FOR UPDATE) 的原子边界：
 * 1. 先中断本地协程并递增在途账本 fencing_token，再触发对账，防 TOCTOU 竞态；
 * 2. 存在任何写记录（含已完成与在途 pending_call）均判定为 in_execution；
 * 3. 仅当写账本为零时判定为 pre_execution（物理零变更）。
 */
@Injectable()
export class TaskCancellationService {
  constructor(
    @Optional()
    @Inject(AI_TASK_STORAGE_PROVIDER_TOKEN)
    private readonly taskStorage: AiTaskStorageProvider | undefined,
    @Optional()
    @Inject(AI_LEDGER_STORAGE_PROVIDER_TOKEN)
    private readonly ledgerStorage: AiLedgerStorageProvider | undefined,
    @Inject(TaskRegistryService)
    private readonly taskRegistry: TaskRegistryService,
    @Inject(RunAbortManager)
    private readonly runAbortManager: RunAbortManager,
    @Inject(ServerToolRegistry)
    private readonly toolRegistry: ServerToolRegistry,
    @Optional()
    @Inject(TaskAggregationService)
    private readonly aggregation?: TaskAggregationService,
    @Optional()
    @Inject(RingChunkBufferService)
    private readonly chunkBuffer?: RingChunkBufferService,
    @Optional()
    @Inject(TaskEventBuffer)
    private readonly eventBuffer?: TaskEventBuffer,
    @Optional()
    @Inject(TaskStateService)
    private readonly taskStateService?: TaskStateService,
    @Optional()
    @Inject(ActionTicketService)
    private readonly actionTicketService?: ActionTicketService,
    @Optional()
    @Inject(AiAuditService)
    private readonly aiAuditService?: AiAuditService,
  ) {}

  public async cancelTask(
    ctx: AiStorageRequestContext,
    taskId: string,
    reason?: string,
  ): Promise<{
    code: ErrorCode;
    data: CancelTaskResponseData;
    message: string;
  }> {
    const tx = this.taskStorage?.beginTransaction
      ? await this.taskStorage.beginTransaction(ctx)
      : undefined;

    try {
      const task = this.taskStorage
        ? await this.taskStorage.getTaskRunForUpdate(ctx, taskId, tx)
        : null;

      if (!task) {
        if (tx) {
          await tx.rollback();
        }
        const memTaskInfo = this.taskRegistry.getTask(taskId);
        const hasLocalTask = Boolean(memTaskInfo?.record || memTaskInfo?.tombstone);

        // 当启用了数据库 taskStorage 但库内查无此行时（可能是根本不存在的 ID，也可能是跨租户/跨成员任务被 PG RLS 物理过滤）：
        // 仅当本节点内存中确实已有同一任务（合法建流瞬间尚未落库竞态）才允许走预置取消；否则严禁写入垃圾墓碑或劫持属主。
        if (this.taskStorage && !hasLocalTask) {
          throw new BusinessException(ErrorCode.AI_TASK_NOT_FOUND, `Task ${taskId} not found`);
        }

        // 属主核验：本节点已有记录时 strict=true 拦截同机跨用户越权 (403)；仅纯内存未建流态允许登记预置属主
        this.taskRegistry.verifyOwnership(taskId, ctx.tenantId, ctx.memberId, Boolean(this.taskStorage));
        this.actionTicketService?.revokeTaskTickets(taskId, 'TASK_CANCELLED');
        this.taskRegistry.cancelTask(taskId, ctx.tenantId, ctx.memberId);
        this.runAbortManager.abortTask(
          taskId,
          'user_abort',
          Object.assign(
            new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'Task cancelled before persistence'),
            { hardGate: true },
          ),
        );
        this.aggregation?.cancelTask(taskId);
        this.chunkBuffer?.finishTask(taskId);
        this.eventBuffer?.finishTask(taskId);
        this.runAbortManager.dispose(taskId);

        return {
          code: ErrorCode.SUCCESS,
          data: {
            taskId,
            cancelStage: 'pre_execution',
            confirmedOperations: [],
            reconcileRequired: false,
          },
          message: '任务已取消，系统未产生任何物理数据变更',
        };
      }

      // 属主核验：防跨租户/跨成员越权
      if (task.tenantId !== ctx.tenantId || task.userId !== ctx.memberId) {
        throw new BusinessException(
          ErrorCode.AI_PERMISSION_DENIED,
          'Cannot cancel task owned by another user',
        );
      }

      // 终态不可逆：已是终态直接返回，严禁覆盖
      if (TERMINAL_TASK_STATUSES.has(task.status)) {
        if (tx) {
          await tx.rollback();
        }
        return {
          code: ErrorCode.SUCCESS,
          data: {
            taskId,
            cancelStage: task.cancelStage || 'pre_execution',
          },
          message: `Task already terminated in status ${task.status}`,
        };
      }

      // 2. 先触发本地协程中断信号，防止在途请求继续推进（消除先对账后 abort 的 TOCTOU 竞态）
      const abortErr = Object.assign(
        new BusinessException(ErrorCode.AI_CONCURRENT_CONFLICT, 'Task cancelled by user'),
        { hardGate: true },
      );
      this.runAbortManager.abortTask(taskId, 'user_abort', abortErr);

      // 3. 在行锁内原子核查完整写操作账本
      const writeRecords = this.ledgerStorage
        ? await this.ledgerStorage.listWriteOperations(ctx, taskId, tx)
        : [];

      let cancelStage: CancelStage;
      const confirmedOperations: ConfirmedWriteOperation[] = [];
      let hasReconcileRequired = false;

      if (writeRecords.length === 0) {
        cancelStage = 'pre_execution';
      } else {
        cancelStage = 'in_execution';

        for (const record of writeRecords.filter((r) => r.callStatus === 'call_completed')) {
          confirmedOperations.push({
            toolName: record.toolName,
            stepIndex: record.stepIndex,
            result: record.outputResult,
          });
        }

        if (writeRecords.some((r) => r.callStatus === 'reconcile_required')) {
          hasReconcileRequired = true;
        }

        const pendingRecords = writeRecords.filter((r) => r.callStatus === 'pending_call');
        for (const pending of pendingRecords) {
          // 原子递增在途账本 fencing_token，阻断旧在途请求后续无保护回写
          const fencedToken = await this.ledgerStorage!.atomicIncrementFencingToken(
            ctx,
            pending.id,
            tx,
          );
          const leaseStillValid = Boolean(
            pending.leaseExpiresAt && new Date(pending.leaseExpiresAt).getTime() > Date.now(),
          );

          const toolManifest = this.toolRegistry.getTool(pending.toolName);
          if (toolManifest?.reconcile) {
            try {
              const probeResult = await toolManifest.reconcile(
                { tenantId: ctx.tenantId, userId: ctx.memberId, taskId },
                pending.idempotencyKey,
                pending.inputArgs,
              );
              if (probeResult.verdict === 'CONFIRMED_EXECUTED') {
                await this.ledgerStorage!.updateLedgerStatus(
                  ctx,
                  pending.id,
                  'call_completed',
                  {
                    outputResult: probeResult.output,
                    completedAt: new Date().toISOString(),
                    expectedFencingToken: fencedToken,
                  },
                  tx,
                );
                confirmedOperations.push({
                  toolName: pending.toolName,
                  stepIndex: pending.stepIndex,
                  result: probeResult.output,
                });
              } else if (probeResult.verdict === 'CONFIRMED_NOT_EXECUTED' && !leaseStillValid) {
                // 仅当租约已过期（本地无在途并发窗口）且探针确认未执行时，才可安全判为 cancelled
                await this.ledgerStorage!.updateLedgerStatus(
                  ctx,
                  pending.id,
                  'cancelled',
                  {
                    completedAt: new Date().toISOString(),
                    expectedFencingToken: fencedToken,
                  },
                  tx,
                );
              } else {
                // 租约未过期且在途执行未确认退出，或 verdict 为 UNKNOWN/EXECUTING：强制标为 reconcile_required
                await this.ledgerStorage!.updateLedgerStatus(
                  ctx,
                  pending.id,
                  'reconcile_required',
                  {
                    errorInfo: {
                      message: leaseStillValid
                        ? 'In-flight lease active during cancellation'
                        : 'In-flight write status unknown',
                    },
                    expectedFencingToken: fencedToken,
                  },
                  tx,
                );
                hasReconcileRequired = true;
              }
            } catch (reconErr: any) {
              await this.ledgerStorage!.updateLedgerStatus(
                ctx,
                pending.id,
                'reconcile_required',
                {
                  errorInfo: {
                    message: reconErr?.message || 'Reconcile probe failed during cancel',
                  },
                  expectedFencingToken: fencedToken,
                },
                tx,
              );
              hasReconcileRequired = true;
            }
          } else {
            await this.ledgerStorage!.updateLedgerStatus(
              ctx,
              pending.id,
              'reconcile_required',
              {
                expectedFencingToken: fencedToken,
              },
              tx,
            );
            hasReconcileRequired = true;
          }
        }
      }

      // 4. 在同一行锁事务内经 TaskStateService 原子流转任务为 cancelled 终态（校验 7 态流转矩阵；事务提交后再统一做完整内存清理）
      const cancelPatch = {
        cancelRequested: true,
        cancelReason: reason || 'User explicit cancel',
        cancelStage,
        completedAt: new Date().toISOString(),
      };
      if (this.taskStateService) {
        await this.taskStateService.transitionState(
          ctx,
          taskId,
          [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
          TaskStatus.CANCELLED,
          cancelPatch,
          tx,
          { syncRegistry: false },
        );
      } else {
        await this.taskStorage!.transitionState(
          ctx,
          taskId,
          [TaskStatus.RUNNING, TaskStatus.WAITING_INPUT, TaskStatus.WAITING_APPROVAL],
          TaskStatus.CANCELLED,
          cancelPatch,
          tx,
        );
      }

      if (tx) {
        await tx.commit();
      }

      await this.aiAuditService?.recordBestEffort(ctx, {
        tenantId: ctx.tenantId,
        traceId: taskId,
        sessionId: task.sessionId,
        taskRunId: taskId,
        eventType: 'task_cancelled',
        inputSnapshot: { reason: reason || 'User explicit cancel', cancelStage },
        outputSnapshot: { confirmedOperations, reconcileRequired: hasReconcileRequired },
        outcome: 'CANCELLED',
      });

      // 5. 事务提交后补齐完整内存注册表、票据吊销与流缓冲收口清理
      this.actionTicketService?.revokeTaskTickets(taskId, 'TASK_CANCELLED');
      this.taskRegistry.cancelTask(taskId, ctx.tenantId, ctx.memberId);
      this.aggregation?.cancelTask(taskId);
      this.chunkBuffer?.finishTask(taskId);
      this.eventBuffer?.finishTask(taskId);
      this.runAbortManager.dispose(taskId);

      return {
        code: ErrorCode.SUCCESS,
        data: {
          taskId,
          cancelStage,
          confirmedOperations,
          reconcileRequired: hasReconcileRequired,
        },
        message:
          cancelStage === 'pre_execution'
            ? '任务已取消，系统未产生任何物理数据变更'
            : hasReconcileRequired
              ? '任务已终止，部分在途写操作对账确认中，请勿重复操作'
              : '任务已终止，前序已生效步骤已如实记录，后续未执行步骤已安全阻断',
      };
    } catch (err) {
      if (tx) {
        await tx.rollback();
      }
      throw err;
    }
  }
}
